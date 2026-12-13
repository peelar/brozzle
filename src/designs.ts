import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type ConversationId, defineTool } from "@earendil-works/pi-durable";
import type { Design, DesignVersion } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { upload } from "./bambuddy.ts";
import { callMcp, mcpTools, text, type Output, type Tool } from "./mcp.ts";

// designs/<id>/design.json and designs/<id>/v<number>/{version.json, model.sc, model.stl, <view>.png}
export const DESIGNS = resolve(DATA_DIR, "designs");
/** What the person attached, where the CAD program can open it. */
export const UPLOADS = resolve(DATA_DIR, "uploads");
/** The open designs, saved after every change, since the CAD program keeps them in memory only. */
const DRAFTS = resolve(DATA_DIR, "draft");
const draftOf = (conversation: ConversationId) => join(DRAFTS, `${conversation}.sc`);
const VIEWS = ["iso", "front", "right", "top", "back", "bottom"];

const changed = new Set<() => void>();
export function onDesignsChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

async function connect(): Promise<Client> {
	for (const folder of [DESIGNS, UPLOADS, DRAFTS]) await mkdir(folder, { recursive: true });
	const client = new Client({ name: "print-agent", version: "1.0.0" });
	// The transport passes on only harmless variables such as PATH, so no key reaches the CAD program.
	await client.connect(
		new StdioClientTransport({
			command: process.env.SOLIDCRAFT ?? "solidcraft-cli",
			args: ["mcp", "--headless", ...[DESIGNS, UPLOADS, DRAFTS].flatMap((path) => ["--allow-path", path])],
		}),
	);
	return client;
}

/** One CAD program per designer: it has a single design open, and several chats can have something designed at once. */
const programs = new Map<ConversationId, Promise<Client>>();

function cad(conversation: ConversationId): Promise<Client> {
	const running = programs.get(conversation);
	if (running) return running;
	const forget = () => void (programs.get(conversation) === starting && programs.delete(conversation));
	const starting: Promise<Client> = (async () => {
		const client = await connect();
		client.onclose = forget;
		if (existsSync(draftOf(conversation))) await run(client, "open", { path: draftOf(conversation) });
		return client;
	})();
	programs.set(conversation, starting);
	starting.catch(forget);
	return starting;
}

/** Ends the designer's CAD program. The draft stays, for a designer that goes on after a restart. */
export async function closeCad(conversation: ConversationId): Promise<void> {
	const client = await programs.get(conversation)?.catch(() => undefined);
	await client?.close();
}

/** Drops the drafts of designers that are done. */
export async function dropDrafts(working: ReadonlySet<ConversationId>): Promise<void> {
	const kept = new Set([...working].map(draftOf));
	for (const name of await readdir(DRAFTS).catch(() => [])) if (!kept.has(join(DRAFTS, name))) await rm(join(DRAFTS, name), { force: true });
}

const keepDraft = (client: Client, conversation: ConversationId) => run(client, "save", { path: draftOf(conversation), overwrite: true });

async function run(client: Client, name: string, args: unknown): Promise<Output> {
	const result = await callMcp(client, name, args);
	if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.output)}`);
	return result;
}

const CAD_TOOLS = ["find_commands", "call_command", "batch", "inspect_design", "measure", "body_topology", "screenshot", "skill_reference"];
const CHANGING = new Set(["call_command", "batch"]);

export async function designTools(): Promise<Tool[]> {
	const client = await connect();
	const tools = await mcpTools(client, CAD_TOOLS, async (name, args, signal, conversation) => {
		const client = await cad(conversation);
		const result = await callMcp(client, name, args, signal);
		if (CHANGING.has(name)) await keepDraft(client, conversation);
		return result;
	});
	await client.close();
	return [...tools, listDesignsTool, newDesign, openDesign, saveVersion];
}

async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, "utf8")) as T;
}

type DesignFile = Pick<Design, "name" | "kind">;
type VersionFile = Pick<DesignVersion, "number" | "note" | "createdAt" | "size" | "libraryFileId">;

async function versionNumbers(id: string): Promise<number[]> {
	const names = await readdir(join(DESIGNS, id)).catch(() => []);
	return names.flatMap((name) => (/^v\d+$/.test(name) ? [Number(name.slice(1))] : [])).sort((a, b) => b - a);
}

export async function listDesigns(): Promise<Design[]> {
	const designs: Design[] = [];
	for (const id of await readdir(DESIGNS).catch(() => [])) {
		const versions = await Promise.all(
			(await versionNumbers(id)).map(async (number) => {
				const url = `api/designs/${id}/v${number}`;
				const version = await readJson<VersionFile>(join(DESIGNS, id, `v${number}`, "version.json"));
				return { ...version, pictures: VIEWS.map((view) => `${url}/${view}.png`), stl: `${url}/model.stl`, source: `${url}/model.sc` };
			}),
		);
		if (versions.length) designs.push({ id, ...(await readJson<DesignFile>(join(DESIGNS, id, "design.json"))), versions });
	}
	return designs.sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt));
}

/** The design a library file or print came from, by the name `saveVersion` gave it. */
export function designOf(filename: string | null | undefined, designs: Design[]): { id: string; version: number } | null {
	const [, id, version] = /^(.+)-v(\d+)(?:\.|$)/.exec(filename ?? "") ?? [];
	return designs.some((design) => design.id === id) ? { id: id!, version: Number(version) } : null;
}

const newDesign = defineTool({
	name: "new_design",
	description: "Start from an empty design. The open one is discarded; save_version keeps it.",
	parameters: obj({ name: str() }),
	execute: async ({ name }, { conversationId }) => {
		const client = await cad(conversationId);
		const result = await run(client, "new_design", { name });
		await keepDraft(client, conversationId);
		return result;
	},
});

export const listDesignsTool = defineTool({
	name: "list_designs",
	description: "List the saved designs with their versions. Each version has a library file id for slicing.",
	parameters: obj({}),
	replay: "safe",
	execute: async () =>
		text(
			(await listDesigns()).map(({ id, name, kind, versions }) => ({
				design_id: id,
				name,
				kind,
				versions: versions.map(({ number, note, size, libraryFileId }) => ({ number, note, size_mm: size, library_file_id: libraryFileId })),
			})),
		),
});

const openDesign = defineTool({
	name: "open_design",
	description:
		"Open a saved design to change it, with its editable history. An attached STEP, STL or 3MF file opens as a new design without history; STL and 3MF give mesh bodies. The design open now is discarded; save_version keeps it.",
	parameters: obj({ attachment: opt(str({ description: "Path of an attached file, instead of design_id" })), design_id: opt(str()), version: opt(int({ description: "Default: the newest" })) }),
	execute: async ({ attachment, design_id: id, version }, { conversationId }) => {
		if (attachment) return openFile(attachment, conversationId);
		const found = (await listDesigns()).find((design) => design.id === id)?.versions.find(({ number }) => version === undefined || number === version);
		if (!found) throw new Error("There is no such design or version. list_designs names them.");
		return openFile(join(DESIGNS, id!, `v${found.number}`, "model.sc"), conversationId);
	},
});

async function openFile(path: string, conversation: ConversationId): Promise<Output> {
	const client = await cad(conversation);
	await run(client, "open", { path });
	// Saved elsewhere at once, so that later changes never touch the file.
	await keepDraft(client, conversation);
	return callMcp(client, "inspect_design", {});
}

const slug = (name: string) => name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("ł", "l").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

let saving: Promise<unknown> = Promise.resolve();
/** One after the other, so that two designers never take the same version number. */
function inTurn<T>(save: () => Promise<T>): Promise<T> {
	const saved = saving.then(save);
	saving = saved.catch(() => undefined);
	return saved;
}

type Measured = { bodies: { name: string; closed: boolean; bbox: { min: number[]; max: number[] } }[] };

const saveVersion = defineTool({
	name: "save_version",
	description:
		"Keep the open design as a version the user can browse: saves it, takes screenshots from six sides, and puts its STL into the print library. Do this whenever there is something worth showing or printing. Returns the library file id for slicing.",
	parameters: obj({
		design_id: opt(str({ description: "Existing design to add a version to. Omit for a new design." })),
		name: str({ description: "Short name of the design, in the user's language" }),
		kind: oneOf(["one-off", "product"]),
		note: str({ description: "What this version is or what changed, in one short sentence" }),
	}),
	execute: ({ design_id, name, kind, note }, { conversationId }) => inTurn(async () => {
		const client = await cad(conversationId);
		const { output } = await run(client, "measure", {});
		const measured = output.find((part) => part.type === "text");
		const { bodies } = JSON.parse(measured!.text) as Measured;
		if (!bodies.length) throw new Error("The open design has no bodies");
		const open = bodies.filter(({ closed }) => !closed).map((body) => body.name);
		if (open.length) throw new Error(`These bodies are not closed solids and cannot be printed: ${open.join(", ")}`);
		const size = [0, 1, 2].map((axis) =>
			Number((Math.max(...bodies.map(({ bbox }) => bbox.max[axis]!)) - Math.min(...bodies.map(({ bbox }) => bbox.min[axis]!))).toFixed(1)),
		) as DesignVersion["size"];

		if (design_id && !(await versionNumbers(design_id)).length) throw new Error(`There is no design ${design_id}`);
		const taken = new Set(await readdir(DESIGNS));
		const base = slug(name) || "design";
		let id = design_id ?? base;
		for (let n = 2; !design_id && taken.has(id); n++) id = `${base}-${n}`;
		const number = ((await versionNumbers(id))[0] ?? 0) + 1;

		// Written aside first, so that a crash leaves no half version.
		const folder = join(DESIGNS, `.${randomUUID()}`);
		await mkdir(folder);
		try {
			await run(client, "save", { path: join(folder, "model.sc") });
			await run(client, "export", { path: join(folder, "model.stl") });
			for (const view of VIEWS) {
				await run(client, "screenshot", { view, source: "model", grid: false, width: 1200, height: 900, path: join(folder, `${view}.png`) });
			}
			const stl = await readFile(join(folder, "model.stl"));
			const { id: libraryFileId } = await upload(new File([stl], `${id}-v${number}.stl`));
			const version: VersionFile = { number, note, createdAt: new Date().toISOString(), size, libraryFileId };
			await writeFile(join(folder, "version.json"), JSON.stringify(version));
			await mkdir(join(DESIGNS, id), { recursive: true });
			await writeFile(join(DESIGNS, id, "design.json"), JSON.stringify({ name, kind } satisfies DesignFile));
			await rename(folder, join(DESIGNS, id, `v${number}`));
		} finally {
			await rm(folder, { recursive: true, force: true });
			await keepDraft(client, conversationId);
		}
		for (const listener of changed) listener();
		const saved = join(DESIGNS, id, `v${number}`);
		const { libraryFileId } = await readJson<VersionFile>(join(saved, "version.json"));
		return {
			output: [
				{ type: "text" as const, text: JSON.stringify({ design_id: id, version: number, library_file_id: libraryFileId, size_mm: size }) },
				{ type: "image" as const, data: await readFile(join(saved, "iso.png"), "base64"), mimeType: "image/png" },
			],
		};
	}),
});
