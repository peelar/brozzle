import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryCredentialStore, type Credential } from "@earendil-works/pi-ai";

export const DATA_DIR = process.env.DATA_DIR ?? "./data";
const FILE = join(DATA_DIR, "auth.json");

/** Sign in with ChatGPT: OpenAI's API on a ChatGPT plan, with Brozzle registered as its own app. */
export const CHATGPT = "openai";
/** The sign-in before it, through Codex's app. A studio that has one keeps using it and is asked to sign in again. */
export const CODEX = "openai-codex";

type Stored = { credentials: Record<string, Credential> };

function load(): Stored {
	try {
		return JSON.parse(readFileSync(FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { credentials: {} };
	}
}

/** Writes a file only the studio's user can read, whole or not at all. */
export function writeSecret(file: string, value: unknown): void {
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
	renameSync(`${file}.tmp`, file);
}

const save = (stored: Stored) => writeSecret(FILE, stored);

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

export function chatgptProvider() {
	const { credentials } = load();
	return !credentials[CHATGPT] && credentials[CODEX] ? CODEX : CHATGPT;
}

/** OpenAI tells the installs of an app apart by this. It stays the same over sign-ins. */
export function deviceId(): string {
	const path = join(DATA_DIR, "device-id");
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const id = randomUUID();
		mkdirSync(DATA_DIR, { recursive: true });
		writeFileSync(path, id, { mode: 0o600, flag: "wx" });
		return id;
	}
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
	save({ credentials: { ...load().credentials, [API]: credential } });
	return credential;
}
