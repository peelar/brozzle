import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import { DATA_DIR, identity, printerOwner } from "./auth.ts";
import { connectFromBrowser } from "./printers.ts";

const lifetime = 30 * 24 * 60 * 60;
const file = join(DATA_DIR, "printer-sessions.json");
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
type Session = { browser: string; owner: string; expires: number };

// Only a digest of the random HttpOnly cookie is used on the server. A new
// browser can see the shared agent's status, but never another browser's code.
export function studioBrowsers(origin: string) {
	const secure = new URL(origin).protocol === "https:";
	const key = secure ? "__Host-brozzle" : "brozzle-local";
	const read = (request: IncomingMessage) => {
		const token = request.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(key + "="))?.slice(key.length + 1);
		return token && /^[\w-]{43}$/.test(token) ? digest(token) : "";
	};
	return {
		read,
		open(request: IncomingMessage, response: ServerResponse) {
			const known = read(request);
			if (known) return known;
			const token = randomBytes(32).toString("base64url");
			response.setHeader("Set-Cookie", `${key}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${lifetime}${secure ? "; Secure" : ""}`);
			return digest(token);
		},
	};
}

function sessions(): Session[] {
	try {
		return JSON.parse(readFileSync(file, "utf8")).filter((entry: Session) => entry.expires > Date.now());
	} catch {
		return [];
	}
}

export function signedInHere(browser: string) {
	return !!browser && sessions().some(entry => entry.browser === browser && entry.owner === printerOwner());
}

export function rememberBrowser(browser: string, credential: Credential) {
	const owner = identity(credential);
	const active = sessions().filter(entry => entry.browser !== browser);
	if (owner && owner === printerOwner()) active.push({ browser, owner, expires: Date.now() + lifetime * 1000 });
	writeFileSync(file + ".tmp", JSON.stringify(active.slice(-32)), { mode: 0o600 });
	renameSync(file + ".tmp", file);
}

export function printerSetup(refresh: () => Promise<unknown>, connect = connectFromBrowser) {
	const active = new Set<string>();
	const tries = new Map<string, number[]>();
	return async (browser: string, body: () => Promise<unknown>) => {
		const refused = { error: "Sign in with the studio owner’s account on this browser to connect a printer." };
		if (!signedInHere(browser)) return refused;
		if (active.has(browser)) return { error: "A printer check is already running." };
		const now = Date.now();
		for (const [id, times] of tries) if (times.at(-1)! <= now - 60_000) tries.delete(id);
		const recent = (tries.get(browser) ?? []).filter(time => time > now - 60_000);
		if (recent.length >= 5) return { error: "Too many attempts. Try again in a minute." };
		tries.set(browser, [...recent, now]);
		active.add(browser);
		try {
			const input = await body();
			if (!signedInHere(browser)) return refused;
			const result = await connect(input);
			if ("name" in result) void refresh().catch(() => {});
			return result;
		} catch {
			// Parser and transport errors may include the access code.
			return { error: "Couldn’t complete setup. Check the connection and try again." };
		} finally {
			active.delete(browser);
		}
	};
}
