// The designs that are open, the designer's tools for them, and what the page shows of them.
//
// Each designer has a CAD program of its own, so several chats can have something designed at once. A chat keeps the
// design of its last designer open. The person may change it by hand, and the next designer there goes on from it.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { type ConversationId, defineTool } from "@earendil-works/pi-durable";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Draft, DraftRequest, SavedVersion } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { command, inspect, openCad, run } from "./cad.ts";
import { createQueue, DESIGNS, listDesigns, listDesignsTool, oneAtATime, readJson, versionNumbers, writeVersion } from "./designs.ts";
import { growth } from "./growth.ts";
import { callMcp, mcpTools, type Output, type Tool } from "./mcp.ts";
import { Refused } from "./portable.ts";

export const UPLOADS = resolve(DATA_DIR, "uploads");
/** `<designer>.sc` is saved after every change, since the CAD program keeps the design in memory only. */
const FOLDER = resolve(DATA_DIR, "draft");
const fileOf = (designer: ConversationId) => join(FOLDER, `${designer}.sc`);
const notesFileOf = (designer: ConversationId) => join(FOLDER, `${designer}.json`);
/** A CAD program nobody uses is closed after this. The design stays open, without its undo steps. */
const IDLE = 10 * 60_000;

/** What the design file doesn't say. `news` is what the person changed that the agent hasn't heard of. */
type Notes = { chat: string; news: string[]; draft: Draft };
type Session = {
	designer: ConversationId;
	notes: Notes;
	/** The designer works, so the person may not change the design. */
	isWorking: boolean;
	program?: Promise<Client>;
	idle?: NodeJS.Timeout;
	/** The steps of the design's history. */
	features?: readonly unknown[] | undefined;
	/** Done once every change so far was announced, in order. */
	told: Promise<void>;
	/** The shapes on the way to the newest revisions, see `Draft.steps`. */
	grown: Map<number, Buffer[]>;
};

const untold = () => ({ told: Promise.resolve(), grown: new Map<number, Buffer[]>() });

/** By chat. */
const sessions = new Map<string, Session>();
const queues = new Map<string, ReturnType<typeof createQueue>>();
function inTurn<T>(chat: string, work: () => Promise<T>): Promise<T> {
	if (!queues.has(chat)) queues.set(chat, createQueue());
	return queues.get(chat)!(work);
}

type Listener = (chat: string, draft: Draft) => void;
const listeners = new Set<Listener>();
export function onDraftChanged(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
/** Tells of a change after those before it. `grow` finds the shapes on the way there first. */
const announce = (session: Session, grow?: () => Promise<Buffer[]>) => {
	const { chat, draft } = session.notes;
	session.told = session.told.then(async () => {
		const shapes = (await grow?.()) ?? [];
		if (shapes.length) {
			session.grown.set(draft.revision, shapes);
			// A page may still be showing the changes before this one.
			for (const old of [...session.grown.keys()].slice(0, -3)) session.grown.delete(old);
		}
		// Going through the steps took so long that the design changed again. Its files are gone, and the next one is about to be told.
		else if (session.notes.draft.revision !== draft.revision) return;
		for (const listener of listeners) listener(chat, shapes.length ? { ...draft, steps: shapes.length } : draft);
	});
};
export const getDraft = (chat: string): Draft | null => sessions.get(chat)?.notes.draft ?? null;

const withoutSteps = (draft: Draft): Draft => ({ ...draft, undo: 0, redo: 0 });

/** Call it in turn. */
async function keepNotes(session: Session, change: Partial<Notes>): Promise<void> {
	session.notes = { ...session.notes, ...change };
	const path = notesFileOf(session.designer);
	await writeFile(`${path}.tmp`, JSON.stringify(session.notes));
	await rename(`${path}.tmp`, path);
}

async function remove(designer: ConversationId): Promise<void> {
	for (const path of [fileOf(designer), notesFileOf(designer)]) await rm(path, { force: true });
}

export async function loadDrafts(): Promise<void> {
	const names = await readdir(FOLDER).catch(() => []);
	const known = new Set<ConversationId>();
	for (const name of names) {
		const [, id] = /^(\d+)\.json$/.exec(name) ?? [];
		if (!id) continue;
		const designer = Number(id) as ConversationId;
		const notes = await readJson<Notes>(join(FOLDER, name));
		known.add(designer);
		// Ids ascend, so the highest one is the last designer.
		if (designer < (sessions.get(notes.chat)?.designer ?? 0)) continue;
		sessions.set(notes.chat, { designer, notes: { ...notes, draft: withoutSteps(notes.draft) }, isWorking: false, ...untold() });
	}
	// Before per-chat notes, a designer could leave just a .sc file for crash recovery.
	for (const { designer } of sessions.values()) known.delete(designer);
	for (const designer of known) await remove(designer);
}

/** Gives a designer the design that is open in its chat. One that goes on after a restart finds its own. */
export const openDraft = (chat: string, designer: ConversationId) =>
	inTurn(chat, async () => {
		const before = sessions.get(chat);
		if (before?.designer === designer) {
			before.isWorking = true;
			return;
		}
		await mkdir(FOLDER, { recursive: true });
		if (before) {
			await closeProgram(before);
			if (existsSync(fileOf(before.designer))) await copyFile(fileOf(before.designer), fileOf(designer));
		}
		// The revision starts at the time, so that a number isn't used again after a restart.
		const empty: Notes = { chat, news: [], draft: { revision: Date.now(), name: "", base: null, bodies: 0, parameters: [], undo: 0, redo: 0, problems: [] } };
		const notes = before ? { ...before.notes, draft: withoutSteps(before.notes.draft) } : empty;
		const session: Session = { designer, notes, isWorking: true, ...untold() };
		await keepNotes(session, {});
		sessions.set(chat, session);
		if (before) await remove(before.designer);
	});

/** The designer is done. Its design stays open for the person. */
export function restDraft(designer: ConversationId): void {
	const session = [...sessions.values()].find((session) => session.designer === designer);
	if (!session) return;
	session.isWorking = false;
	closeWhenIdle(session);
}

function closeWhenIdle(session: Session): void {
	clearTimeout(session.idle);
	if (session.isWorking) return;
	session.idle = setTimeout(() => void inTurn(session.notes.chat, async () => session.isWorking || closeProgram(session)), IDLE).unref();
}

async function closeProgram(session: Session): Promise<void> {
	clearTimeout(session.idle);
	await (await session.program?.catch(() => undefined))?.close();
}

async function startProgram(onClose?: () => void): Promise<Client> {
	for (const folder of [DESIGNS, UPLOADS, FOLDER]) await mkdir(folder, { recursive: true });
	return openCad([DESIGNS, UPLOADS, FOLDER], onClose);
}

function cad(session: Session): Promise<Client> {
	clearTimeout(session.idle);
	if (session.program) return session.program;
	const forget = () => {
		if (session.program !== starting) return;
		delete session.program;
		session.notes = { ...session.notes, draft: withoutSteps(session.notes.draft) };
		announce(session);
	};
	const starting: Promise<Client> = (async () => {
		const client = await startProgram(forget);
		try {
			if (existsSync(fileOf(session.designer))) await run(client, "open", { path: fileOf(session.designer) });
			return client;
		} catch (error) {
			await client.close();
			throw error;
		}
	})();
	session.program = starting;
	starting.catch(forget);
	return starting;
}

/** Call it after every change, in turn. `isBuilding` when the change may have added steps to the design. */
async function keep(session: Session, client: Client, base: Draft["base"] = session.notes.draft.base, isBuilding = false): Promise<void> {
	await run(client, "save", { path: fileOf(session.designer), overwrite: true });
	const revision = Math.max(Date.now(), session.notes.draft.revision + 1);
	const before = session.features;
	const { features, ...shape } = await inspect(client);
	session.features = features;
	await keepNotes(session, { draft: { revision, base, ...shape } });
	// Only steps added at the end show how it grew. An earlier one that changed gives a new shape at once.
	const hasGrown = isBuilding && listeners.size > 0 && before && features && features.length > before.length + 1 && before.every((id, i) => id === features[i]);
	announce(session, hasGrown ? await growth(FOLDER, fileOf(session.designer), before.length, features.length).catch(() => undefined) : undefined);
}

export const draftStep = (chat: string, revision: number, step: number): Buffer | undefined => sessions.get(chat)?.grown.get(revision)?.[step - 1];

/** The design open in a chat as a file, or nothing when it has changed since. */
export async function draftFile(chat: string, revision: number, name: string): Promise<Buffer | undefined> {
	const session = sessions.get(chat);
	const isCurrent = () => session !== undefined && sessions.get(chat) === session && session.notes.draft.revision === revision;
	if (!session || !isCurrent() || session.notes.draft.bodies === 0) return undefined;
	const path = join(FOLDER, `${randomUUID()}-${name}`);
	try {
		if (name === "preview.png") await run(await cad(session), "screenshot", { view: "iso", source: "model", grid: false, width: 640, height: 480, path });
		else await run(await cad(session), "export", { path });
		return isCurrent() ? await readFile(path) : undefined;
	} finally {
		closeWhenIdle(session);
		await rm(path, { force: true });
	}
}

/** A change the person made on the page. The agent hears of it with the next message in that chat. */
export const changeDraft = (request: DraftRequest): Promise<void> =>
	inTurn(request.chat, async () => {
		const session = sessions.get(request.chat);
		if (!session || session.isWorking || request.revision !== session.notes.draft.revision) throw new Refused("The design has changed since. Look again.");
		try {
			const client = await cad(session);
			let said: string[];
			if ("step" in request) {
				await command(client, request.step === "undo" ? "edit.undo" : "edit.redo", {});
				said = [`pressed ${request.step}`];
			} else {
				await command(client, "parameters.change", { changes: request.parameters });
				said = Object.entries(request.parameters).map(([name, expression]) => `set ${name} to ${expression}`);
			}
			await keep(session, client);
			await keepNotes(session, { news: [...session.notes.news, ...said].slice(-50) });
			await session.told;
		} finally {
			closeWhenIdle(session);
		}
	});

export async function takeNews(chat: string): Promise<string | undefined> {
	if (!sessions.get(chat)?.notes.news.length) return undefined;
	return inTurn(chat, async () => {
		const session = sessions.get(chat)!;
		const { news } = session.notes;
		await keepNotes(session, { news: [] });
		return news.length
			? `[Since your last answer the user changed the open design by hand: ${news.join("; ")}. It is still open with these changes.]`
			: undefined;
	});
}

const CAD_TOOLS = ["find_commands", "call_command", "batch", "inspect_design", "measure", "body_topology", "screenshot", "skill_reference"];
const CHANGING = new Set(["call_command", "batch"]);

/** The design a designer has open. Throws once another designer took over in its chat. */
function sessionOf(designer: ConversationId): Session {
	const session = [...sessions.values()].find((session) => session.designer === designer);
	if (!session) throw new Error("This design is no longer open");
	return session;
}

const change = <T>(designer: ConversationId, work: (client: Client, session: Session) => Promise<T>): Promise<T> =>
	inTurn(sessionOf(designer).notes.chat, async () => {
		// The turn may come after another designer took over.
		const session = sessionOf(designer);
		return work(await cad(session), session);
	});

/** Without SolidCraft the studio still runs, without modelling. `brozzle status` says it is missing. */
export async function designTools(): Promise<Tool[]> {
	const client = await startProgram().catch((error: Error) => {
		console.error(`SolidCraft didn't start (${error.message}), so the designer can't model. Install solidcraft-cli 0.63.0, or set SOLIDCRAFT.`);
	});
	if (!client) return [listDesignsTool];
	const tools = await mcpTools(client, CAD_TOOLS, async (name, args, signal, designer) => {
		if (!CHANGING.has(name)) return callMcp(await cad(sessionOf(designer)), name, args, signal);
		return change(designer, async (client, session) => {
			session.features ??= (await inspect(client)).features;
			const result = await callMcp(client, name, args, signal);
			await keep(session, client, undefined, true);
			return result;
		});
	});
	await client.close();
	return [...tools, listDesignsTool, newDesign, openDesign, saveVersion];
}

const newDesign = defineTool({
	name: "new_design",
	description: "Start from an empty design. The open one is discarded; save_version keeps it.",
	parameters: obj({ name: str() }),
	execute: ({ name }, { conversationId }) =>
		change(conversationId, async (client, session) => {
			const result = await run(client, "new_design", { name });
			await keep(session, client, null);
			return result;
		}),
});

const openDesign = defineTool({
	name: "open_design",
	description:
		"Open a saved design to change it, with its editable history. An attached STEP, STL or 3MF file opens as a new design without history; STL and 3MF give mesh bodies. The design open now is discarded; save_version keeps it.",
	parameters: obj({
		attachment: opt(str({ description: "Path of an attached file, instead of design_id" })),
		design_id: opt(str()),
		version: opt(int({ description: "Default: the newest" })),
	}),
	execute: async ({ attachment, design_id: id, version }, { conversationId }) => {
		if (attachment) return openFile(conversationId, attachment, null);
		const found = (await listDesigns()).find((design) => design.id === id)?.versions.find(({ number }) => version === undefined || number === version);
		if (!found) throw new Error("There is no such design or version. list_designs names them.");
		return openFile(conversationId, join(DESIGNS, id!, `v${found.number}`, "model.sc"), { id: id!, version: found.number });
	},
});

const openFile = (designer: ConversationId, path: string, base: Draft["base"]): Promise<Output> =>
	change(designer, async (client, session) => {
		await run(client, "open", { path });
		// Saved elsewhere at once, so that later changes never touch the file.
		await keep(session, client, base);
		return callMcp(client, "inspect_design", {});
	});

export type SaveDetails = SavedVersion & { size: number[] };

const length = num({ minimum: 0.001, maximum: 100000 });
const targets = obj(
	{
		x: opt(length),
		y: opt(length),
		z: opt(length),
		holes: opt(
			arr(
				obj({
					body: str({ minLength: 1, maxLength: 100 }),
					x: num(),
					y: num(),
					diameter: length,
				}),
				{ maxItems: 32 },
			),
		),
		tolerance: opt(num({ minimum: 0, maximum: 1 })),
	},
	{
		description:
			"Required overall X/Y/Z extents and vertical circular holes by body name, XY centre and diameter. All in mm, CAD tolerance defaults to 0.05. Omit targets to inherit, pass {} to clear. Use requirements, never copy measured results.",
	},
);

const saveVersion = defineTool({
	name: "save_version",
	description:
		"Keep the open design as a version the user can browse: saves it, takes screenshots from six sides, and puts its STL into the print library. Do this whenever there is something worth showing or printing. Returns the library file id for slicing.",
	parameters: obj({
		design_id: opt(str({ description: "Existing design to add a version to. Omit for a new design." })),
		name: str({ description: "Short name of the design, in the user's language" }),
		kind: oneOf(["one-off", "ongoing"], { description: "one-off, or ongoing for a design the user keeps improving" }),
		note: str({ description: "What this version is or what changed, in one short sentence" }),
		targets: opt(targets),
		despite_newer: opt(bool({ description: "Save although someone saved a newer version than the one you opened" })),
	}),
	execute: ({ design_id, name, kind, note, targets, despite_newer }, tool) =>
		change(tool.conversationId, async (client, session) => {
			const { base } = session.notes.draft;
			const saved = await oneAtATime(async () => {
				const newest = design_id ? (await versionNumbers(design_id))[0] : undefined;
				if (base && base.id === design_id && newest !== undefined && newest > base.version && !despite_newer) {
					throw new Refused(
						`v${newest} was saved after you opened v${base.version}, by the user or in another chat. Your design lacks its changes. Open v${newest} and make yours there, or save with despite_newer if yours should replace them.`,
					);
				}
				return writeVersion(client, {
					design: design_id ?? null,
					name,
					kind,
					note,
					targets,
					author: "agentName" in tool && typeof tool.agentName === "string" ? tool.agentName : "Brozzle",
				});
			}).finally(() => run(client, "save", { path: fileOf(session.designer), overwrite: true }));
			const { design, version, size, libraryFileId } = saved;
			await keep(session, client, { id: design, version });
			return {
				output: [
					{
						type: "text" as const,
						text: JSON.stringify({ design_id: design, version, library_file_id: libraryFileId, size_mm: size, verification: saved.verification }),
					},
					{ type: "image" as const, data: await readFile(join(DESIGNS, design, `v${version}`, "iso.png"), "base64"), mimeType: "image/png" },
				],
				details: { design, version, size } satisfies SaveDetails,
			};
		}),
});

/** Scratch calculations work on a copy of the last checkpoint. They never enter the undo history. */
export async function copyDraft(designer: ConversationId, target: string) {
	const file = fileOf(designer);
	if (!existsSync(file)) return false;
	await copyFile(file, target);
	return true;
}
