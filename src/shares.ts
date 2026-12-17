import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "./accounts.ts";
import { directory } from "./gateway.ts";
import { makeShare, MAX_SOURCE } from "./portable.ts";
import { unzip, zipEntries } from "./zip.ts";

export async function shares(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	owner: string | undefined,
	json: (res: ServerResponse, data: unknown, status?: number) => void,
) {
	if (url.pathname === "/links") {
		if (!owner) return json(res, { error: "Sign in first." }, 401);
		if (req.method === "GET")
			return json(res, db.prepare("SELECT id, design, title, version, expires FROM shares WHERE workspace=? ORDER BY created DESC").all(owner));
		if (Number(req.headers["content-length"] ?? Infinity) > 2048) return json(res, {}, 413);
		let raw = "";
		for await (const part of req) raw += part;
		const { revoke, design, version, days } = JSON.parse(raw);
		if (revoke) {
			db.prepare("DELETE FROM shares WHERE workspace=? AND id=?").run(owner, String(revoke));
			return json(res, {});
		}
		if (typeof design !== "string" || !/^[a-z0-9-]+$/.test(design) || !Number.isSafeInteger(version) || version < 1) return json(res, {}, 400);
		if (days !== undefined && ![0, 1, 30, 90].includes(days)) return json(res, { error: "Invalid expiry" }, 400);
		const folder = join(directory(owner), "designs", design);
		const { name } = JSON.parse(await readFile(join(folder, "design.json"), "utf8"));
		await source(join(folder, "v" + version));
		const id = randomBytes(24).toString("base64url");
		db.prepare("INSERT INTO shares VALUES (?,?,?,?,?,?,?)").run(
			id,
			owner,
			design,
			version,
			name,
			days ? Date.now() + Number(days) * 86400000 : null,
			Date.now(),
		);
		return json(res, { id });
	}
	const [, id, file] = /^\/shared\/([\w-]+)(?:\/(iso.png|model.stl|source.json))?$/.exec(url.pathname) ?? [];
	const row = id && db.prepare("SELECT * FROM shares WHERE id=? AND (expires IS NULL OR expires>?)").get(id, Date.now());
	if (!row || req.method !== "GET") return json(res, { error: "This link is unavailable." }, 404);
	const folder = join(directory(String(row.workspace)), "designs", String(row.design), "v" + row.version);
	if (file === "iso.png" || file === "model.stl") {
		const data = await readFile(join(folder, file));
		res.writeHead(200, { "content-type": file === "iso.png" ? "image/png" : "model/stl" }).end(data);
		return;
	}
	const share = makeShare(String(row.title), "one-off", "", await source(folder));
	if (file) return json(res, share);
	const { size } = JSON.parse(await readFile(join(folder, "version.json"), "utf8"));
	json(res, { name: row.title, version: row.version, size, parameters: share.design.params ?? [] });
}

async function source(folder: string) {
	const document = zipEntries(await readFile(join(folder, "model.sc"))).find((e) => e.name === "document.json");
	if (!document) throw new Error("Missing model");
	return JSON.parse(unzip(document, MAX_SOURCE).toString());
}
