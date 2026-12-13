// The design the agent has open, its tools, and what the page shows of it.
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { defineTool } from "@earendil-works/pi-durable";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Draft, DraftRequest } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { command, inspect, openCad, run } from "./cad.ts";
import { DESIGNS, listDesigns, oneAtATime, readJson, versionNumbers, writeVersion } from "./designs.ts";
import { callMcp, mcpTools, text, type Output, type Tool } from "./mcp.ts";
import { Refused } from "./portable.ts";

/** What the person attached, where the CAD program can open it. */
export const UPLOADS = resolve(DATA_DIR, "uploads");
const FOLDER = resolve(DATA_DIR, "draft");
/** Saved after every change, since the CAD program keeps the design in memory only. */
const FILE = join(FOLDER, "draft.sc");
/** What the design file doesn't say: where it came from, and what the person changed that the agent hasn't heard of. */
const NOTES = join(FOLDER, "draft.json");
type Notes = { base: Draft["base"]; news: string[] };

const changed = new Set<() => void>();
export function onDraftChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

let notes: Notes = { base: null, news: [] };
/** Starts at the time, so that a number isn't used again after a restart. */
let draft: Draft = { revision: Date.now(), name: "", base: null, bodies: 0, parameters: [], undo: 0, redo: 0, problems: [] };
export const getDraft = () => draft;

async function keepNotes(next: Partial<Notes>): Promise<void> {
	notes = { ...notes, ...next };
	await writeFile(`${NOTES}.tmp`, JSON.stringify(notes));
	await rename(`${NOTES}.tmp`, NOTES);
}

let connecting: Promise<Client> | undefined;

function cad(): Promise<Client> {
	connecting ??= (async () => {
		for (const folder of [DESIGNS, UPLOADS, FOLDER]) await mkdir(folder, { recursive: true });
		const client = await openCad([DESIGNS, UPLOADS, FOLDER], () => (connecting = undefined));
		if (existsSync(FILE)) await run(client, "open", { path: FILE });
		if (existsSync(NOTES)) notes = await readJson(NOTES);
		await publish(client);
		return client;
	})().catch((error) => {
		connecting = undefined;
		throw error;
	});
	return connecting;
}

async function publish(client: Client): Promise<void> {
	draft = { revision: Math.max(Date.now(), draft.revision + 1), base: notes.base, ...(await inspect(client)) };
	for (const listener of changed) listener();
}

/** Call after every change. */
async function keep(client: Client, base: Draft["base"] = notes.base): Promise<void> {
	await run(client, "save", { path: FILE, overwrite: true });
	if (base !== notes.base) await keepNotes({ base });
	await publish(client);
}

/** The open design as a file, or nothing when it has changed since. */
export async function draftFile(revision: number, name: string): Promise<Buffer | undefined> {
	if (revision !== draft.revision || draft.bodies === 0) return undefined;
	const path = join(FOLDER, `${revision}-${name}`);
	await run(await cad(), "export", { path });
	try {
		return revision === draft.revision ? await readFile(path) : undefined;
	} finally {
		await rm(path, { force: true });
	}
}

/** A change the person made on the page. The agent hears of it with the next message. */
export async function changeDraft(request: DraftRequest): Promise<void> {
	const client = await cad();
	if (request.revision !== draft.revision) throw new Refused("The design has changed since. Look again.");
	if ("step" in request) {
		await command(client, request.step === "undo" ? "edit.undo" : "edit.redo", {});
		await keep(client);
		await keepNotes({ news: [...notes.news, `pressed ${request.step}`] });
		return;
	}
	await command(client, "parameters.change", { changes: request.parameters });
	await keep(client);
	const said = Object.entries(request.parameters).map(([name, expression]) => `set ${name} to ${expression}`);
	await keepNotes({ news: [...notes.news, ...said].slice(-50) });
}

/** What the agent should hear, once. */
export async function takeNews(): Promise<string | undefined> {
	if (!notes.news.length) return undefined;
	const { news } = notes;
	await keepNotes({ news: [] });
	return `[Since your last answer the user changed the open design by hand: ${news.join("; ")}. Inspect it before you change it.]`;
}

const CAD_TOOLS = ["find_commands", "call_command", "batch", "inspect_design", "measure", "body_topology", "screenshot", "skill_reference"];
const CHANGING = new Set(["call_command", "batch"]);

export async function designTools(): Promise<Tool[]> {
	const tools = await mcpTools(await cad(), CAD_TOOLS, async (name, args, signal) => {
		const client = await cad();
		const result = await callMcp(client, name, args, signal);
		if (CHANGING.has(name)) await keep(client);
		return result;
	});
	return [...tools, newDesign, openDesign, saveVersion];
}

const newDesign = defineTool({
	name: "new_design",
	description: "Start from an empty design. The open one is discarded; save_version keeps it.",
	parameters: obj({ name: str() }),
	execute: async ({ name }) => {
		const client = await cad();
		const result = await run(client, "new_design", { name });
		await keep(client, null);
		return result;
	},
});

const openDesign = defineTool({
	name: "open_design",
	description:
		"List the saved designs, or open one to change it, with its editable history. An attached STEP, STL or 3MF file opens as a new design without history; STL and 3MF give mesh bodies. The design open now is discarded; save_version keeps it.",
	parameters: obj({ attachment: opt(str({ description: "Path of an attached file, instead of design_id" })), design_id: opt(str({ description: "Omit to list the designs" })), version: opt(int({ description: "Default: the newest" })) }),
	execute: async ({ attachment, design_id: id, version }) => {
		if (attachment) return openFile(attachment, null);
		const designs = await listDesigns();
		const found = designs.find((design) => design.id === id)?.versions.find(({ number }) => version === undefined || number === version);
		if (!found) {
			const list = designs.map(({ id, name, kind, versions }) => ({ id, name, kind, versions: versions.map(({ number, note, size, libraryFileId }) => ({ number, note, size, libraryFileId })) }));
			return text(id ? { error: "There is no such design or version", designs: list } : { designs: list }, id !== undefined);
		}
		return openFile(join(DESIGNS, id!, `v${found.number}`, "model.sc"), { id: id!, version: found.number });
	},
});

async function openFile(path: string, base: Draft["base"]): Promise<Output> {
	const client = await cad();
	await run(client, "open", { path });
	// Saved elsewhere at once, so that later changes never touch the file.
	await keep(client, base);
	return callMcp(client, "inspect_design", {});
}

const saveVersion = defineTool({
	name: "save_version",
	description:
		"Keep the open design as a version the user can browse: saves it, takes screenshots from six sides, and puts its STL into the print library. Do this whenever there is something worth showing or printing. Returns the library file id for slicing.",
	parameters: obj({
		design_id: opt(str({ description: "Existing design to add a version to. Omit for a new design." })),
		name: str({ description: "Short name of the design, in the user's language" }),
		kind: oneOf(["one-off", "product"]),
		note: str({ description: "What this version is or what changed, in one short sentence" }),
		despite_newer: opt(bool({ description: "Save although someone saved a newer version than the one you opened" })),
	}),
	execute: async ({ design_id, name, kind, note, despite_newer }) => {
		const client = await cad();
		const saved = await oneAtATime(async () => {
			const newest = design_id ? (await versionNumbers(design_id))[0] : undefined;
			if (notes.base?.id === design_id && newest !== undefined && newest > notes.base!.version && !despite_newer) {
				throw new Refused(`The user saved v${newest} after you opened v${notes.base!.version}. Your design lacks their changes. Open v${newest} and make yours there, or save with despite_newer if yours should replace them.`);
			}
			return writeVersion(client, { design: design_id ?? null, name, kind, note });
		}).finally(() => run(client, "save", { path: FILE, overwrite: true }));
		const { design, version, size, libraryFileId } = saved;
		await keep(client, { id: design, version });
		return {
			output: [
				{ type: "text" as const, text: JSON.stringify({ design_id: design, version, library_file_id: libraryFileId, size_mm: size }) },
				{ type: "image" as const, data: await readFile(join(DESIGNS, design, `v${version}`, "iso.png"), "base64"), mimeType: "image/png" },
			],
		};
	},
});
