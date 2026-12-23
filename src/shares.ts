import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { db, ownerWorkspace } from "./accounts.ts";
import type { Project } from "./api.ts";
import { ask, directory } from "./gateway.ts";
import { makeShare, MAX_UPLOAD, withImports } from "./portable.ts";
import { zipReader } from "./zip.ts";

type Row = { id: string; workspace: string; design: string; version: number; title: string; kind: "version" | "design" | "project" };

const projectOf = async (row: Row, origin: string) =>
	(await ask<Project[]>(row.workspace, origin, "/api/projects")).find((project) => project.id === row.design);
const designName = async (owner: string, design: string): Promise<string> =>
	JSON.parse(await readFile(join(directory(owner), "designs", design, "design.json"), "utf8")).name;
const versionOf = async (owner: string, design: string, version: number) =>
	JSON.parse(await readFile(join(directory(owner), "designs", design, "v" + version, "version.json"), "utf8"));

/** Plates lie far apart in the design, so its size over all of them says nothing. */
const extentOf = ({ size, plates }: { size: number[]; plates?: unknown[] }) => ({ size, ...(plates && { plates: plates.length }) });

/**
 * A link shows one version, as links made before whole designs could be shared did, a whole design with every version it gets, or a project.
 * Version notes, chats, and what a project's parts cost or whether they're owned stay private.
 */
export async function shares(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	owner: string | undefined,
	json: (res: ServerResponse, data: unknown, status?: number) => void,
	origin: string,
) {
	if (url.pathname === "/links") {
		if (!owner) return json(res, { error: "Sign in first." }, 401);
		if (req.method === "GET")
			return json(res, db.prepare("SELECT id, kind, design, title, version, expires FROM shares WHERE workspace=? ORDER BY created DESC").all(owner));
		if (Number(req.headers["content-length"] ?? Infinity) > 2048) return json(res, {}, 413);
		let raw = "";
		for await (const part of req) raw += part;
		const { revoke, design, project, version, days } = JSON.parse(raw);
		if (revoke) {
			db.prepare("DELETE FROM shares WHERE workspace=? AND id=?").run(owner, String(revoke));
			return json(res, {});
		}
		if (days !== undefined && ![0, 1, 30, 90].includes(days)) return json(res, { error: "Invalid expiry" }, 400);
		let row: [string, string, number, string];
		if (project !== undefined) {
			if (typeof project !== "string" || !/^[\w-]{1,36}$/.test(project)) return json(res, {}, 400);
			const found = (await ask<Project[]>(owner, origin, "/api/projects")).find(({ id }) => id === project);
			if (!found) return json(res, { error: "This project is no longer available." }, 404);
			row = ["project", project, 0, found.name];
		} else {
			if (typeof design !== "string" || !/^[a-z0-9-]+$/.test(design)) return json(res, {}, 400);
			if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) return json(res, {}, 400);
			const name = await designName(owner, design);
			if (version !== undefined) await source(join(directory(owner), "designs", design, "v" + version));
			row = version === undefined ? ["design", design, 0, name] : ["version", design, version, name];
		}
		const id = randomBytes(24).toString("base64url");
		const [kind, target, number, title] = row;
		db.prepare("INSERT INTO shares (id, workspace, design, version, title, expires, created, kind) VALUES (?,?,?,?,?,?,?,?)").run(
			id,
			owner,
			target,
			number,
			title,
			days ? Date.now() + Number(days) * 86400000 : null,
			Date.now(),
			kind,
		);
		return json(res, { id });
	}
	const [, id, chosen, number, file] = /^\/shared\/([\w-]+)(?:\/([a-z0-9-]+)\/(\d+))?(?:\/(iso\.png|model\.stl|source\.json))?$/.exec(url.pathname) ?? [];
	const row =
		id &&
		(db.prepare("SELECT * FROM shares WHERE id=? AND workspace=? AND (expires IS NULL OR expires>?)").get(id, ownerWorkspace() ?? "", Date.now()) as
			Row | undefined);
	const missing = () => json(res, { error: "This link is unavailable." }, 404);
	if (!row || req.method !== "GET") return missing();
	try {
		const owner = String(row.workspace);
		if (!chosen && row.kind !== "version") {
			if (file) return missing();
			if (row.kind === "design") {
				const numbers = (await readdir(join(directory(owner), "designs", row.design)))
					.flatMap((name) => (/^v\d+$/.test(name) ? [Number(name.slice(1))] : []))
					.sort((a, b) => b - a);
				const versions = await Promise.all(numbers.map(async (n) => ({ number: n, ...extentOf(await versionOf(owner, row.design, n)) })));
				return json(res, { kind: "design", design: row.design, name: await designName(owner, row.design), versions });
			}
			const project = await projectOf(row, origin);
			if (!project) return missing();
			const designs = await Promise.all(
				project.designs.map(async ({ design, version }) => ({
					design,
					version,
					name: await designName(owner, design),
					...extentOf(await versionOf(owner, design, version)),
				})),
			);
			const parts = project.parts.map(({ name, variant, quantity, url }) => ({ name, variant, quantity, url: url.startsWith("https://") ? url : "" }));
			return json(res, { kind: "project", name: project.name, designs, parts });
		}
		let [design, version] = [String(row.design), Number(row.version)];
		if (chosen) {
			if (row.kind === "version") return missing();
			[design, version] = [chosen, Number(number)];
			if (row.kind === "design" && design !== row.design) return missing();
			if (row.kind === "project" && !(await projectOf(row, origin))?.designs.some((pin) => pin.design === design && pin.version === version)) return missing();
		}
		const folder = join(directory(owner), "designs", design, "v" + version);
		if (file === "iso.png" || file === "model.stl") {
			const data = await readFile(join(folder, file));
			res.writeHead(200, { "content-type": file === "iso.png" ? "image/png" : "model/stl" }).end(data);
			return;
		}
		const name = row.kind === "version" ? String(row.title) : await designName(owner, design);
		const saved = await versionOf(owner, design, version);
		const share = makeShare(name, "one-off", "", await source(folder, !!file), saved.plates);
		if (file) return json(res, share);
		json(res, { kind: "version", name, version, ...extentOf(saved), parameters: share.design.params ?? [] });
	} catch {
		missing();
	}
}

/** Only a file needs `whole`: what a design imported can be large. */
async function source(folder: string, whole = false): Promise<unknown> {
	const read = zipReader(await readFile(join(folder, "model.sc")), MAX_UPLOAD);
	const design: unknown = JSON.parse(read("document.json").toString());
	return whole ? withImports(design, read) : design;
}
