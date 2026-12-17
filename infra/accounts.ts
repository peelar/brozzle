import type { DurableObjectState, SqlStorage } from "@cloudflare/workers-types";

const schema = `CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,
  account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attempt_expiry ON attempts(expires);
`;
const lifetime = 30 * 86400;
const encoder = new TextEncoder();
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const hash = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))));

async function verifier(password: string, salt: string) {
	let value = encoder.encode(password);
	// The Workers runtime limits individual PBKDF2 calls to 100,000 iterations.
	for (let i = 0; i < 6; i++) {
		const key = await crypto.subtle.importKey("raw", value, "PBKDF2", false, ["deriveBits"]);
		value = new Uint8Array(await crypto.subtle.deriveBits({
			name: "PBKDF2", salt: encoder.encode(salt + ":" + i), iterations: 100000, hash: "SHA-256",
		}, key, 256));
	}
	return hex(value);
}

function reply(data: object, status = 200, cookie?: string) {
	const headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
	if (cookie !== undefined) headers.set("Set-Cookie", `__Host-brozzle-cloud=${cookie}; Max-Age=${cookie ? lifetime : 0}; Path=/; HttpOnly; Secure; SameSite=Lax`);
	return Response.json(data, { status, headers });
}

export const tokenOf = (request: Request) => request.headers.get("Cookie")?.match(/(?:^|;\s*)__Host-brozzle-cloud=([a-f0-9]{64})(?:;|$)/)?.[1];

export class Accounts {
	sql: SqlStorage;
	constructor(state: DurableObjectState) {
		this.sql = state.storage.sql;
		this.sql.exec(schema);
	}
	async fetch(request: Request) {
		const { pathname, origin } = new URL(request.url);
		const now = Math.floor(Date.now() / 1000);
		const sql = this.sql;
		const token = tokenOf(request);
		const digest = token ? await hash(token) : "";
		if (pathname === "/account/session" && request.method === "GET") {
			const user = digest && sql.exec("SELECT id,name FROM sessions JOIN accounts ON accounts.id=sessions.account WHERE hash=? AND expires>?", digest, now).toArray()[0];
			return reply({ user: user || null });
		}
		if (request.method !== "POST" || request.headers.get("Origin") !== origin) return reply({}, 403);
		if (pathname === "/account/logout") {
			if (digest) sql.exec("DELETE FROM sessions WHERE hash=?", digest);
			return reply({}, 200, "");
		}
		if (pathname !== "/account/login" && pathname !== "/account/register") return reply({}, 404);
		if (Number(request.headers.get("Content-Length") ?? Infinity) > 2048 || request.headers.get("Content-Type") !== "application/json")
			return reply({ error: "Invalid request." }, 400);
		const body = await request.json() as { username?: unknown; password?: unknown } | null;
		const name = typeof body?.username === "string" ? body.username.trim() : "";
		const password = body?.password;
		if (!/^[a-zA-Z0-9_-]{3,30}$/.test(name)) return reply({ error: "Use 3–30 letters, numbers, underscores or hyphens." }, 400);
		if (typeof password !== "string" || password.length < 12 || password.length > 128)
			return reply({ error: "Use a password of 12–128 characters." }, 400);
		const address = await hash(request.headers.get("CF-Connecting-IP") ?? "local");
		sql.exec("DELETE FROM attempts WHERE expires<=?", now);
		sql.exec("DELETE FROM sessions WHERE expires<=?", now);
		for (const key of ["ip:" + address, "user:" + name.toLowerCase()]) {
			const { hits } = sql.exec("INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET hits=hits+1 RETURNING hits", key, now + 300).one();
			if (Number(hits) > (key.startsWith("ip:") ? 30 : 10)) return reply({ error: "Too many attempts. Try again in five minutes." }, 429);
		}
		const signup = pathname === "/account/register";
		const known = sql.exec<{ id: string; name: string; salt: string; verifier: string }>("SELECT * FROM accounts WHERE name=?", name).toArray()[0];
		const salt = known?.salt ?? random();
		const check = await verifier(password, salt);
		const secret = random();
		const session = await hash(secret);
		let id = known?.id;
		if (signup) {
			id = random();
			if (!sql.exec("INSERT OR IGNORE INTO accounts VALUES (?,?,?,?)", id, name, salt, check).rowsWritten)
				return reply({ error: "That username is taken." }, 409);
		} else if (!known || known.verifier !== check) {
			return reply({ error: "Check your username and password." }, 401);
		}
		if (digest) sql.exec("DELETE FROM sessions WHERE hash=?", digest);
		sql.exec("INSERT INTO sessions VALUES (?,?,?)", session, String(id), now + lifetime);
		return reply({ name: known?.name ?? name }, 200, secret);
	}
}
