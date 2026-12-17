// The connector has no studio session. Its key can collect explicitly sent meshes and acknowledge delivery only.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { db, digest } from "./accounts.ts";
import { directory } from "./gateway.ts";

db.exec(`
	CREATE TABLE IF NOT EXISTS connectors (
		workspace TEXT PRIMARY KEY, keyHash TEXT UNIQUE NOT NULL, name TEXT NOT NULL, seen INTEGER
	);
	CREATE TABLE IF NOT EXISTS transfers (
		id TEXT PRIMARY KEY, workspace TEXT NOT NULL, request TEXT NOT NULL, design TEXT NOT NULL,
		version INTEGER NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
		status TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(workspace, request)
	);
	CREATE INDEX IF NOT EXISTS transfers_pending ON transfers(workspace, status, created);
`);

type Reply = (res: ServerResponse, data: unknown, status?: number) => void;
const checksum = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const file = (owner: string, design: string, version: number) => join(directory(owner), "designs", design, "v" + version, "model.stl");
const pending = "pending";
const getDevice = (owner: string) => db.prepare("SELECT name, seen, keyHash FROM connectors WHERE workspace=?").get(owner);

async function body(req: IncomingMessage) {
	if (Number(req.headers["content-length"] ?? Infinity) > 1024) throw new Error("Too large");
	let raw = "";
	for await (const part of req) raw += part;
	return JSON.parse(raw);
}

// Session-only actions. A replacement connector never inherits its predecessor's transfers.
export async function manageConnector(req: IncomingMessage, res: ServerResponse, owner: string, json: Reply) {
	if (req.method === "GET") {
		const device = getDevice(owner);
		if (!device) return json(res, { device: null, jobs: [] });
		const query = new URLSearchParams(req.url?.split("?")[1]);
		const jobs = db.prepare(`SELECT id, name, design, version, status, created FROM transfers
			WHERE workspace=? AND (? IS NULL OR (design=? AND version=?)) ORDER BY created DESC, rowid DESC LIMIT 5`)
			.all(owner, query.get("design"), query.get("design"), query.get("version"));
		return json(res, { device: { id: digest(String(device.keyHash)), name: device.name, seen: device.seen, online: Number(device.seen) > Date.now() - 60000 }, jobs });
	}
	const { action, name, design, version, request, id, target } = await body(req);
	const device = getDevice(owner);
	if (action === "pair" && !device && typeof name === "string" && name.trim() && name.length <= 60) {
		const token = randomBytes(32).toString("base64url");
		if (db.prepare("INSERT OR IGNORE INTO connectors VALUES (?,?,?,NULL)").run(owner, digest(token), name.trim()).changes)
			return json(res, { token });
	}
	if (!device) return json(res, { error: "Set up a connector in Settings → Printer first." }, 409);
	if (target !== digest(String(device.keyHash))) return json(res, { error: "The connector changed. Reload first." }, 409);
	if (action === "revoke") {
		db.exec("BEGIN IMMEDIATE");
		try {
			db.prepare("DELETE FROM transfers WHERE workspace=?").run(owner);
			db.prepare("DELETE FROM connectors WHERE workspace=?").run(owner);
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		return json(res, {});
	}
	if (action === "cancel" && typeof id === "string") {
		const changed = db.prepare("UPDATE transfers SET status='cancelled' WHERE workspace=? AND id=? AND status='pending'").run(owner, id);
		return changed.changes ? json(res, {}) : json(res, { error: "Pickup has started or finished." }, 409);
	}
	if (action !== "send" || typeof design !== "string" || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(design) ||
		!Number.isSafeInteger(version) || version < 1 || typeof request !== "string" || !/^[a-f0-9-]{32,36}$/.test(request))
		return json(res, { error: "Choose a saved studio version." }, 400);
	const path = file(owner, design, version);
	const info = await stat(path).catch(() => null);
	if (!info?.isFile()) return json(res, { error: "This version is unavailable." }, 404);
	if (info.size > 64 * 1024 * 1024) return json(res, { error: "Choose an STL up to 64 MB." }, 413);
	const data = await readFile(path);
	const title = JSON.parse(await readFile(join(directory(owner), "designs", design, "design.json"), "utf8")).name;
	if (getDevice(owner)?.keyHash !== device.keyHash) return json(res, { error: "The connector changed. Reload first." }, 409);
	const previous = db.prepare("SELECT id, design, version FROM transfers WHERE workspace=? AND request=?").get(owner, request);
	if (previous) return previous.design === design && previous.version === version ? json(res, { id: previous.id }) : json(res, { error: "Request already used." }, 409);
	const duplicate = db.prepare("SELECT id FROM transfers WHERE workspace=? AND design=? AND version=? AND status IN ('pending','collecting')").get(owner, design, version);
	if (duplicate) return json(res, { id: duplicate.id });
	const job = randomUUID();
	db.prepare("INSERT INTO transfers VALUES (?,?,?,?,?,?,?,?,?,?)").run(job, owner, request, design, version, title, checksum(data), data.byteLength, pending, Date.now());
	return json(res, { id: job });
}

export async function collect(req: IncomingMessage, res: ServerResponse, path: string, json: Reply) {
	const raw = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
	const key = raw && digest(raw);
	const row = key && db.prepare("SELECT workspace FROM connectors WHERE keyHash=?").get(key);
	if (!row || req.headers.origin || req.headers.cookie) return json(res, { error: "Connector key required." }, 401);
	const owner = String(row.workspace);
	if (path === "/connector/next" && req.method === "GET") {
		db.prepare("UPDATE connectors SET seen=? WHERE workspace=? AND (seen IS NULL OR seen<?)").run(Date.now(), owner, Date.now() - 10000);
		const job = db.prepare("SELECT id, name, version, bytes, sha256 FROM transfers WHERE workspace=? AND status IN ('pending','collecting') ORDER BY created, rowid LIMIT 1").get(owner);
		return json(res, { job: job ?? null });
	}
	const match = /^\/connector\/jobs\/([a-f0-9-]{36})(\.stl)?$/.exec(path);
	if (!match || Boolean(match[2]) !== (req.method === "GET")) return json(res, {}, 404);
	const id = match[1];
	const current = () => db.prepare("SELECT * FROM transfers WHERE workspace=? AND id=?").get(owner, id);
	const job = current();
	if (!job) return json(res, {}, 404);
	if (req.method === "GET") {
		if (job.status !== pending) return json(res, {}, 410);
		const data = await readFile(file(owner, String(job.design), Number(job.version)));
		// Once bytes leave the studio a cancellation cannot reliably recall them.
		if (checksum(data) !== job.sha256 || !db.prepare("UPDATE transfers SET status='collecting' WHERE workspace=? AND id=? AND status='pending'").run(owner, id).changes)
			return json(res, {}, 409);
		res.writeHead(200, { "content-type": "model/stl", "content-length": data.length }).end(data);
		return;
	}
	const { status, sha256 } = await body(req);
	if (!["saved", "sliced", "uploaded", "failed"].includes(status) || sha256 !== job.sha256) return json(res, {}, 400);
	const updated = db.prepare("UPDATE transfers SET status=? WHERE workspace=? AND id=? AND (status='collecting' OR (status='pending' AND ?='failed'))").run(status, owner, id, status);
	return json(res, {}, updated.changes || current()?.status === status ? 200 : 409);
}
