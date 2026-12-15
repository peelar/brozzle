import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryCredentialStore, type Credential } from "@earendil-works/pi-ai";

export const DATA_DIR = process.env.DATA_DIR ?? "./data";
const FILE = join(DATA_DIR, "auth.json");

/** The provider that runs on a ChatGPT plan. Its device-code sign-in works from any browser, such as a phone. */
export const CHATGPT = "openai-codex";

type Stored = { credentials: Record<string, Credential> };

function load(): Stored {
	try {
		return JSON.parse(readFileSync(FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { credentials: {} };
	}
}

function save(stored: Stored): void {
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(`${FILE}.tmp`, JSON.stringify(stored), { mode: 0o600 });
	renameSync(`${FILE}.tmp`, FILE);
}

/** Keeps the ChatGPT sign-in on disk. The refresh token rotates, so every change is written before it is used. */
export class FileCredentialStore extends InMemoryCredentialStore {
	override async read(providerId: string): Promise<Credential | undefined> {
		return load().credentials[providerId];
	}

	override async list() {
		return Object.entries(load().credentials).map(([providerId, { type }]) => ({ providerId, type }));
	}

	override async modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: Parameters<InMemoryCredentialStore["modify"]>[2],
	): Promise<Credential | undefined> {
		// The base class runs changes to one provider one at a time.
		return super.modify(
			providerId,
			async () => {
				const stored = load();
				const next = await fn(stored.credentials[providerId]);
				if (providerId === CHATGPT && next) rememberOwner(stored.credentials[providerId] ?? next);
				if (next !== undefined) save({ credentials: { ...load().credentials, [providerId]: next } });
				return next;
			},
			options,
		);
	}

	override async delete(providerId: string): Promise<void> {
		const stored = load();
		delete stored.credentials[providerId];
		save(stored);
	}
}

// A workspace can have many members. Only compare individual identities from
// credentials obtained by the server directly from the sign-in provider.
export function identity(credential?: Credential): string | undefined {
	if (credential?.type === "api_key" && credential.key) return "token:" + createHash("sha256").update(credential.key).digest("hex");
	if (credential?.type !== "oauth") return;
	try {
		const claims = JSON.parse(Buffer.from(credential.access.split(".")[1], "base64url").toString());
		const auth = claims["https://api.openai.com/auth"];
		const id = auth?.chatgpt_user_id || auth?.user_id || claims.sub;
		if (typeof id === "string" && id) return createHash("sha256").update(id).digest("hex");
	} catch {
		// An unknown credential format must never authorize setup.
	}
}

const OWNER = join(DATA_DIR, "printer-owner");
export function printerOwner(): string | undefined {
	try {
		return readFileSync(OWNER, "utf8").trim();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

/** Enrol the existing installation before accepting requests, or the first account on a fresh install. */
export function rememberOwner(credential: Credential | undefined = savedToken() ?? load().credentials[CHATGPT]) {
	if (!credential || printerOwner() !== undefined) return;
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(OWNER, identity(credential) ?? "unknown", { flag: "wx", mode: 0o600 });
}

// Scope the stored credential to its destination, including across server restarts.
export const apiBase = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
export const API = "studio-api-" + createHash("sha256").update(apiBase).digest("hex");
export function savedToken() {
	const credential = load().credentials[API];
	return credential?.type === "api_key" ? credential : undefined;
}

export function storeToken(key: string) {
	const credential = { type: "api_key", key } as const;
	const owner = printerOwner();
	if (owner?.startsWith("token:") && owner !== identity(credential)) {
		// Only an existing owner session can rotate a token. Expire the old sessions too.
		writeFileSync(OWNER + ".tmp", identity(credential)!, { mode: 0o600 });
		renameSync(OWNER + ".tmp", OWNER);
	} else rememberOwner(credential);
	save({ credentials: { ...load().credentials, [API]: credential } });
	return credential;
}
