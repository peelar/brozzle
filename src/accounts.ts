import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emailOTP } from "better-auth/plugins/email-otp";
import { sendCode } from "./mail.ts";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { apiKey } from "@better-auth/api-key";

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
	CREATE TABLE IF NOT EXISTS invitations (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, design TEXT NOT NULL,
		version INTEGER NOT NULL, title TEXT NOT NULL, expires INTEGER, created INTEGER NOT NULL);
`);

export function invite() {
	const code = randomBytes(24).toString("base64url");
	db.prepare("INSERT INTO invitations VALUES (?, ?)").run(digest(code), Date.now() + 86400000);
	return code;
}

export function workspaceFor(owner: string) {
	db.prepare("INSERT OR IGNORE INTO workspaces VALUES (?, ?)").run(randomUUID(), owner);
	return String(db.prepare("SELECT id FROM workspaces WHERE owner = ?").get(owner)!.id);
}

export async function accounts(origin: string, recovery?: (token: string) => void) {
	const auth = betterAuth({
		baseURL: origin,
		secret,
		database: db,
		trustedOrigins: [origin],
		advanced: { cookiePrefix: "brozzle-" + digest(secret).slice(0, 12), defaultCookieAttributes: { sameSite: "lax", httpOnly: true } },
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 12,
			revokeSessionsOnPasswordReset: true,
			sendResetPassword: async ({ token, user }) => {
				if (recovery) recovery(token);
				else if (user.emailVerified) await sendCode(origin, user.email, "recover", token);
			},
		},
		session: { expiresIn: 30 * 86400, disableSessionRefresh: true },
		plugins: [
			emailOTP({
				otpLength: 8, expiresIn: 600, storeOTP: "hashed", disableSignUp: true,
				sendVerificationOTP: async ({ email, otp, type }) => {
					if (type !== "email-verification") throw new Error("Unsupported email request");
					await sendCode(origin, email, "verify", otp);
				},
			}),
			apiKey({ defaultPrefix: "brz_", rateLimit: { enabled: true, timeWindow: 60000, maxRequests: 180 } }),
		],
	});
	await (await getMigrations(auth.options)).runMigrations();
	return auth.api;
}
