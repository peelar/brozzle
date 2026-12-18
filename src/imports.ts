// An MCP client brings design files in itself: small ones inside the call, larger ones with a single-use upload URL.
// Each import is checked and saved the way the studio's Open page saves a file, through SolidCraft and writeVersion.
import { randomUUID } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { finished, pipeline } from "node:stream/promises";
import { DATA_DIR } from "./auth.ts";
import { run } from "./cad.ts";
import type { Credit, Design } from "./api.ts";
import { listDesigns, oneAtATime, openSource, readJson, versionFile, withCad, writeVersion } from "./designs.ts";
import { callMcp } from "./mcp.ts";
import { cleanText, designKind, type DesignKind, MAX_SOURCE, MAX_UPLOAD, portable, readShare, Refused } from "./portable.ts";
import { unzip, zipEntries } from "./zip.ts";

/** What fits in one MCP request, as base64 under the gateway's 1 MB limit. */
const MAX_INLINE = 512 * 1024;
const UPLOAD_MS = 15 * 60_000;
const IMPORTS = resolve(DATA_DIR, "imports");
// Uploads last one process. What an earlier one received is no use to anybody.
rmSync(IMPORTS, { recursive: true, force: true });

type Slot = { agent: string; expires: number; state: "waiting" | "receiving" | "received" };
const slots = new Map<string, Slot>();
const pathOf = (id: string) => join(IMPORTS, id);
function forget(id: string) {
	slots.delete(id);
	void rm(pathOf(id), { force: true });
}

export function createUpload(agent: string, origin: string) {
	const now = Date.now();
	for (const [id, slot] of slots) if (slot.expires <= now) forget(id);
	if ([...slots.values()].filter((slot) => slot.agent === agent).length >= 20) throw new Refused("Import or wait out your 20 open uploads first.");
	const id = randomUUID();
	slots.set(id, { agent, expires: now + UPLOAD_MS, state: "waiting" });
	setTimeout(() => slots.get(id) && forget(id), UPLOAD_MS).unref();
	return { upload_id: id, url: origin + "/mcp/uploads/" + id, expires_at: new Date(now + UPLOAD_MS).toISOString(), max_bytes: MAX_UPLOAD };
}

/** The PUT of one file to its upload URL, by the key that asked for it. The gateway checked the key. */
export async function receiveUpload(req: IncomingMessage, res: ServerResponse, agent: string, id: string) {
	const answer = (status: number, body: object) => void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
	// A proxy between here and the client reports a refusal sent before the file arrived as its own error.
	const refuse = async (status: number, error: string) => {
		req.resume();
		await finished(req).catch(() => {});
		answer(status, { error });
	};
	const slot = slots.get(id);
	if (req.method !== "PUT") return answer(405, { error: "PUT the file." });
	if (!slot || slot.agent !== agent || slot.expires <= Date.now())
		return refuse(404, "This upload URL expired, was imported, or belongs to another key. Ask upload_url for a new one.");
	if (slot.state !== "waiting") return refuse(409, "This upload URL was used. Ask upload_url for a new one.");
	if (Number(req.headers["content-length"]) > MAX_UPLOAD) return answer(413, { error: "Send a file up to 64 MB." });
	slot.state = "receiving";
	mkdirSync(IMPORTS, { recursive: true });
	let size = 0;
	try {
		await pipeline(
			req,
			async function* (chunks: AsyncIterable<Buffer>) {
				for await (const chunk of chunks) {
					size += chunk.length;
					if (size > MAX_UPLOAD) throw new Refused("Send a file up to 64 MB.");
					yield chunk;
				}
			},
			createWriteStream(pathOf(id)),
		);
	} catch (error) {
		forget(id);
		return answer(error instanceof Refused ? 413 : 400, {
			error: error instanceof Refused ? error.message : "The upload broke off. Ask upload_url for a new one.",
		});
	}
	if (!size) {
		forget(id);
		return answer(400, { error: "The file was empty. Ask upload_url for a new one." });
	}
	slot.state = "received";
	answer(200, { upload_id: id, bytes: size });
}

type Format = "step" | "stl" | "3mf" | "sc" | "json";
const FORMATS = "a .step, .stp, .stl, .3mf, .sc or .json (such as .brozzle.json) file";

/** The format by its extension, checked against what the file starts with, so a mislabelled file fails here and not in SolidCraft. */
function formatOf(name: string, bytes: Buffer): Format {
	const extension = /\.(step|stp|stl|3mf|sc|json)$/i.exec(name)?.[1]?.toLowerCase();
	if (!extension) throw new Refused(`${name}: import ${FORMATS}.`);
	const start = bytes.toString("utf8", 0, 512).replace(/^\uFEFF?\s*/, "");
	const zip = bytes.length > 22 && bytes.readUInt32LE(0) === 0x04034b50;
	const entries = () => {
		try {
			return zipEntries(bytes).map((entry) => entry.name);
		} catch {
			return [];
		}
	};
	const binaryStl = bytes.length >= 84 && bytes.length === 84 + bytes.readUInt32LE(80) * 50;
	const ok = {
		step: () => start.startsWith("ISO-10303-21"),
		stp: () => start.startsWith("ISO-10303-21"),
		stl: () => binaryStl || /^solid\b/i.test(start),
		"3mf": () => zip && entries().some((entry) => /^3D\/.+\.model$/i.test(entry)),
		sc: () => zip && entries().includes("document.json"),
		json: () => start.startsWith("{"),
	}[extension]!;
	const expected = {
		step: "a STEP file, which starts with ISO-10303-21",
		stp: "a STEP file, which starts with ISO-10303-21",
		stl: "a binary or text STL",
		"3mf": "a 3MF archive with a 3D model in it",
		sc: "a SolidCraft archive with document.json in it",
		json: "SolidCraft or Brozzle design JSON",
	}[extension]!;
	if (!ok()) throw new Refused(`${name} isn't ${expected}. Check that the file is complete and sent as raw bytes.`);
	return extension === "stp" ? "step" : (extension as Format);
}

export type ImportInput = {
	file_name: string;
	request_id: string;
	upload_id?: string;
	content_base64?: string;
	design?: string;
	name?: string;
	note?: string;
	kind?: string;
};

type Imported = { design_id: string; version: number; name: string; size_mm?: number[] };

/** The version an earlier import with this request saved, so that a retry answers it instead of saving the file again. */
async function earlier(designs: Design[], request: string): Promise<Imported | undefined> {
	for (const { id, name, versions } of designs) {
		for (const { number } of versions) if ((await versionFile(id, number)).request === request) return { design_id: id, version: number, name };
	}
}

/** Saves the file as a new design, or as the next version of `design`. A retry with the same request id answers the first import. */
export function importDesign(agent: { id: string; name: string }, input: ImportInput): Promise<Imported> {
	const fileName = cleanText(input.file_name.split(/[\\/]/).at(-1), 200);
	if ("upload_id" in input === "content_base64" in input) throw new Refused("Pass either upload_id or content_base64.");
	const request = "import:" + input.request_id;
	return oneAtATime(async () => {
		const designs = await listDesigns();
		const known = await earlier(designs, request);
		if (known) return known;
		let bytes: Buffer;
		if (input.upload_id !== undefined) {
			const slot = slots.get(input.upload_id);
			if (!slot || slot.agent !== agent.id || slot.expires <= Date.now())
				throw new Refused("That upload expired, was imported already, or belongs to another key. Ask upload_url for a new one.");
			if (slot.state !== "received") throw new Refused("Nothing was uploaded to that URL yet. PUT the file there first.");
			bytes = await readFile(pathOf(input.upload_id));
		} else {
			bytes = Buffer.from(input.content_base64!, "base64");
			if (bytes.toString("base64") !== input.content_base64) throw new Refused("content_base64 isn't standard base64 with padding.");
			if (bytes.length > MAX_INLINE) throw new Refused("Files over 512 KB go through upload_url.");
		}
		const saved = await save(designs, bytes, { ...input, file_name: fileName, request, author: agent.name });
		if (input.upload_id !== undefined) forget(input.upload_id);
		return saved;
	});
}

/** Saves a downloaded model as a new design, once for each request: a second import of it answers the design the first one saved. */
export const importFile = (bytes: Buffer, details: Details): Promise<Imported> =>
	oneAtATime(async () => {
		const designs = await listDesigns();
		return (await earlier(designs, details.request)) ?? save(designs, bytes, details);
	});

type Details = Pick<ImportInput, "file_name" | "design" | "name" | "note" | "kind"> & { request: string; author: string; credit?: Credit };

/** Call it inside `oneAtATime`. */
async function save(designs: Design[], bytes: Buffer, input: Details): Promise<Imported> {
	const { file_name: fileName, request } = input;
	const format = formatOf(fileName, bytes);
	const target = input.design === undefined ? undefined : designs.find((design) => design.id === input.design);
	if (input.design !== undefined && !target) throw new Refused(`There is no design ${input.design}. designs.list() names them.`);

	let source: object | undefined;
	let share: { name: string; kind: DesignKind; note: string } | undefined;
	if (format === "json" || format === "sc") {
		if (bytes.length > MAX_SOURCE) throw new Refused("A design file can be up to 16 MB.");
		let text = bytes.toString("utf8");
		if (format === "sc") {
			try {
				text = unzip(
					zipEntries(bytes).find((entry) => entry.name === "document.json")!,
					MAX_SOURCE,
				).toString("utf8");
			} catch {
				throw new Refused(`${fileName} is damaged or its design is larger than 16 MB.`);
			}
		}
		const read = readShare(text);
		source = read.design;
		// A bare SolidCraft design has no Brozzle name, so it is named after its file as in the studio.
		if (format === "json" && text.includes('"brozzle"')) share = read;
	}
	const title = fileName.replace(/(?:\.brozzle)?\.\w+$/, "") || "Imported design";
	const name = cleanText(input.name, 80) || target?.name || share?.name || title;
	const kind = input.kind !== undefined ? designKind(input.kind) : (target?.kind ?? share?.kind ?? "one-off");
	const note = cleanText(input.note, 200) || share?.note || `From ${fileName}.`;

	const saved = await withCad(async (client, folder) => {
		if (!source) {
			// As the Open page does: SolidCraft imports the file, and only the portable design of it is kept.
			// SolidCraft names the body after the file, and a refusal names the body.
			const file = join(folder, (title.replace(/[^\w-]+/g, "-").slice(0, 60) || "model") + "." + format);
			await writeFile(file, bytes);
			const opened = await callMcp(client, "open", { path: file });
			if (opened.isError) {
				const reason = opened.output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ");
				throw new Refused(`SolidCraft couldn't open ${fileName}: ${cleanText(reason, 300) || "no reason given"}`);
			}
			const exported = join(folder, "import.json");
			await run(client, "export", { path: exported });
			source = portable(await readJson(exported));
		}
		await openSource(client, folder, source);
		return writeVersion(client, { design: target?.id ?? null, name, kind, note, request, author: input.author, ...(input.credit && { credit: input.credit }) });
	});
	return { design_id: saved.design, version: saved.version, name, size_mm: saved.size };
}
