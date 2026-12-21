import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { apiKey } from "@better-auth/api-key";
import { z } from "zod";

process.umask(0o077);
export const root = resolve(process.env.DATA_DIR ?? "data");
mkdirSync(root, { recursive: true, mode: 0o700 });
const secretPath = join(root, "session-secret");
try {
	writeFileSync(secretPath, randomBytes(48).toString("base64url"), { mode: 0o600, flag: "wx" });
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
}
const secret = readFileSync(secretPath, "utf8");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const db = new DatabaseSync(join(root, "accounts.sqlite"), { timeout: 5000 });
db.exec(`
	PRAGMA journal_mode = WAL;
	CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL);
	CREATE TABLE IF NOT EXISTS login_codes (digest TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, design TEXT NOT NULL,
		version INTEGER NOT NULL, title TEXT NOT NULL, expires INTEGER, created INTEGER NOT NULL);
`);
// A link shows one version, a whole design or a project. Links from before kinds were all of one version.
if (!db.prepare("SELECT 1 FROM pragma_table_info('shares') WHERE name='kind'").get())
	db.exec("ALTER TABLE shares ADD COLUMN kind TEXT NOT NULL DEFAULT 'version'");

export function workspaceFor(owner: string) {
	db.prepare("INSERT OR IGNORE INTO workspaces VALUES (?, ?)").run(randomUUID(), owner);
	return String(db.prepare("SELECT id FROM workspaces WHERE owner = ?").get(owner)!.id);
}

/** Long enough to walk over to the other device. */
const CODE_VALID_MS = 10 * 60000;
/** How long a device stays signed in without being used, in seconds. Each day it is used starts the time again, as in t3code. */
const STAYS_FOR = 30 * 86400;

export function loginCode(owner: string) {
	const code = randomBytes(24).toString("base64url");
	db.prepare("DELETE FROM login_codes WHERE expires <= ?").run(Date.now());
	db.prepare("INSERT INTO login_codes VALUES (?, ?, ?)").run(digest(code), owner, Date.now() + CODE_VALID_MS);
	return code;
}

export function redeem(code: string) {
	const row = db.prepare("DELETE FROM login_codes WHERE digest = ? AND expires > ? RETURNING owner").get(digest(code), Date.now());
	return row && String(row.owner);
}

/** Codes that weren't used yet stop working. A device that is signed out may have made one to come back with. */
export const dropCodes = (owner: string) => void db.prepare("DELETE FROM login_codes WHERE owner = ?").run(owner);

/** These have no path, and Better Auth's own routes aren't served. */
const loginCodes = {
	id: "login-codes",
	endpoints: {
		addOwner: createAuthEndpoint.serverOnly(
			{ method: "POST" },
			async ({ context }) =>
				(await context.internalAdapter.createUser({ name: "Owner", email: "owner@brozzle.invalid", emailVerified: false }, { method: "admin" })).id,
		),
		openSession: createAuthEndpoint.serverOnly({ method: "POST", body: z.object({ owner: z.string() }) }, async (ctx) => {
			const { internalAdapter } = ctx.context;
			const user = await internalAdapter.findUserById(ctx.body.owner);
			if (!user) throw new Error("Unknown Brozzle account");
			const session = await internalAdapter.createSession(user.id, false, undefined, true);
			await setSessionCookie(ctx, { session, user });
		}),
	},
} satisfies BetterAuthPlugin;

/**
 * The studio's one owner, as in t3code: every pairing signs a device in as them. In a studio that had email accounts it is the
 * first one, whoever set the studio up, so their workspace and signed-in devices carry on.
 */
export const firstUser = () => db.prepare("SELECT id FROM user ORDER BY createdAt LIMIT 1").get()?.id as string | undefined;
/** The owner's workspace, or none before the first pairing. Other accounts' workspaces are left as they were. */
export const ownerWorkspace = () => {
	const id = firstUser();
	return id === undefined ? undefined : workspaceFor(id);
};
/** The owner, made on the first pairing when there is none. */
let adding: Promise<string> | undefined;
export const owner = async (api: Awaited<ReturnType<typeof accounts>>) => firstUser() ?? (adding ??= api.addOwner().finally(() => (adding = undefined)));

export async function accounts(origin: string) {
	const auth = betterAuth({
		baseURL: origin,
		secret,
		database: db,
		trustedOrigins: [origin],
		advanced: { cookiePrefix: "brozzle-" + digest(secret).slice(0, 12), defaultCookieAttributes: { sameSite: "lax", httpOnly: true } },
		// Listing and signing out devices follow the rolling expiry, regardless of when the owner paired this device.
		session: { expiresIn: STAYS_FOR, updateAge: 86400, freshAge: 0 },
		plugins: [loginCodes, apiKey({ defaultPrefix: "brz_", rateLimit: { enabled: true, timeWindow: 60000, maxRequests: 180 } })],
	});
	await (await getMigrations(auth.options)).runMigrations();
	return auth.api;
}
