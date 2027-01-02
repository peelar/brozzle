// The designs that are open, the agent's tools for them, and what the page shows of them.
//
// Each chat has a CAD program of its own, so several can have something designed at once. A chat keeps its design open.
// The person may change it by hand, and the agent goes on from it. The owner of a design is the conversation that
// models it: the chat itself, or for one from before the agent modelled itself, a separate designer's.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { arr, bool, int, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { type ConversationId, defineTool } from "@earendil-works/pi-durable";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DesignTargets, Verification, Draft, DraftRequest, GoRequest, PlateArea, SavedVersion } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { command, inspect, measureBodies, openCad, run } from "./cad.ts";
import { COLORS_KEY, describeColors, hasBands, paintOf, type StoredBand } from "./colors.ts";
import {
	bodiesIn,
	bringTogether,
	colorsOf,
	createQueue,
	currentVersion,
	DESIGNS,
	findVersion,
	heightOf,
	listDesigns,
	listDesignsTool,
	moveDesign,
	oneAtATime,
	openPainted,
	platesIn,
	readJson,
	versionFile,
	versionNumbers,
	stageVersion,
	withCad,
	writeVersion,
} from "./designs.ts";
import { fitParameter } from "./fit-geometry.ts";
import { backFrom, forwardFrom, currentOf } from "./history.ts";
import { growth } from "./growth.ts";
import { callMcp, mcpTools, type Output, text, type Tool } from "./mcp.ts";
import { areasOf, together } from "./plates.ts";
import { Refused } from "./portable.ts";
import { adoptDesign, checkPlacements, ProjectsDoc } from "./projects.ts";
import { checkOwn, homeOf, keepSaved, racerIn } from "./races.ts";
import { mechanicalFields } from "./mechanics.ts";
import { toolpathFields } from "./toolpaths.ts";
import { motionFields } from "./motion.ts";
import { combineRequirements, unmet } from "./requirements.ts";
import { reviewDraft, type Objection } from "./visual-review.ts";
import { impact } from "./impact.ts";

export const UPLOADS = resolve(DATA_DIR, "uploads");
/** `<owner>.sc` is saved after every change, since the CAD program keeps the design in memory only. */
const FOLDER = resolve(DATA_DIR, "draft");
const fileOf = (owner: ConversationId) => join(FOLDER, `${owner}.sc`);
const notesFileOf = (owner: ConversationId) => join(FOLDER, `${owner}.json`);
/** A CAD program nobody uses is closed after this. The design stays open, without its undo steps. */
const IDLE = 10 * 60_000;

/** What the design file doesn't say. `news` is what the person changed that the agent hasn't heard of. */
type Notes = {
	pending?: { design?: string; targets?: DesignTargets; reason?: string; attempts: number; objection?: Objection };
	chat: string;
	news: string[];
	draft: Draft;
	/** Of the file or version it was opened from. */ plates?: PlateArea[];
};
type Session = {
	owner: ConversationId;
	notes: Notes;
	/** The agent works on it, so the person may not change it. */
	isWorking: boolean;
	program?: Promise<Client>;
	idle?: NodeJS.Timeout;
	/** How many steps could be undone when the design was opened or saved. Unknown once its program was closed. */
	clean?: number | undefined;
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
/** Set by the studio: chats whose open design stays as it is when the person goes to another version, such as while the agent works. */
export const following = { isHeld: async (_chat: string): Promise<boolean> => false };

export const getDraft = (chat: string): Draft | null => sessions.get(chat)?.notes.draft ?? null;

const withoutSteps = (draft: Draft): Draft => ({ ...draft, undo: 0, redo: 0 });

/** Call it in turn. */
async function keepNotes(session: Session, change: Partial<Notes>): Promise<void> {
	session.notes = { ...session.notes, ...change };
	const path = notesFileOf(session.owner);
	await writeFile(`${path}.tmp`, JSON.stringify(session.notes));
	await rename(`${path}.tmp`, path);
}

async function remove(owner: ConversationId): Promise<void> {
	for (const path of [fileOf(owner), notesFileOf(owner)]) await rm(path, { force: true });
}

export async function loadDrafts(chats: ReadonlySet<string>): Promise<void> {
	const names = await readdir(FOLDER).catch(() => []);
	const known = new Set<ConversationId>();
	for (const name of names) {
		const [, id] = /^(\d+)\.json$/.exec(name) ?? [];
		if (!id) continue;
		const owner = Number(id) as ConversationId;
		const notes = await readJson<Notes>(join(FOLDER, name));
		known.add(owner);
		// Deletion can be interrupted between the chat commit and removing its draft.
		if (!chats.has(notes.chat)) continue;
		// Ids ascend, so the highest one was the last.
		if (owner < (sessions.get(notes.chat)?.owner ?? 0)) continue;
		sessions.set(notes.chat, { owner, notes: { ...notes, draft: withoutSteps(notes.draft) }, isWorking: false, ...untold() });
	}
	// Before per-chat notes, a designer could leave just a .sc file for crash recovery.
	for (const { owner } of sessions.values()) known.delete(owner);
	for (const owner of known) await remove(owner);
}

/** A deleted chat leaves its saved versions in the library. Only its working copy goes. */
export async function discardDraft(chat: string): Promise<void> {
	if (!sessions.has(chat)) return;
	await inTurn(chat, async () => {
		const session = sessions.get(chat);
		if (!session) return;
		sessions.delete(chat);
		await closeProgram(session);
		await remove(session.owner);
	});
}

/** Gives `owner` the design that is open in its chat. */
export const openDraft = (chat: string, owner: ConversationId) =>
	inTurn(chat, async () => {
		const before = sessions.get(chat);
		if (before?.owner === owner) {
			before.isWorking = true;
			return;
		}
		await mkdir(FOLDER, { recursive: true });
		if (before) {
			await closeProgram(before);
			if (existsSync(fileOf(before.owner))) await copyFile(fileOf(before.owner), fileOf(owner));
		}
		// The revision starts at the time, so that a number isn't used again after a restart.
		const empty: Notes = { chat, news: [], draft: { revision: Date.now(), name: "", base: null, bodies: 0, parameters: [], undo: 0, redo: 0, problems: [] } };
		const notes = before ? { ...before.notes, draft: withoutSteps(before.notes.draft) } : empty;
		const session: Session = { owner, notes, isWorking: true, ...untold() };
		await keepNotes(session, {});
		sessions.set(chat, session);
		if (before) await remove(before.owner);
	});

/** The agent is done for now. The design stays open for the person. */
export function restDraft(owner: ConversationId): void {
	const session = [...sessions.values()].find((session) => session.owner === owner);
	if (!session) return;
	session.isWorking = false;
	closeWhenIdle(session);
}

/** Nobody goes on with this design in its own chat, so its CAD program closes at once. */
export async function closeDraft(owner: ConversationId): Promise<void> {
	const session = [...sessions.values()].find((session) => session.owner === owner);
	if (session) await inTurn(session.notes.chat, () => closeProgram(session));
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
		delete session.clean;
		session.notes = { ...session.notes, draft: withoutSteps(session.notes.draft) };
		announce(session);
	};
	const starting: Promise<Client> = (async () => {
		const client = await startProgram(forget);
		try {
			if (existsSync(fileOf(session.owner))) await run(client, "open", { path: fileOf(session.owner) });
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

/** The bodies of the open design as its `model.stl` has them. The page shows it whole when they can't be told apart. */
async function partsOf(client: Client) {
	const path = join(FOLDER, `${randomUUID()}.stl`);
	try {
		await run(client, "export", { path });
		return await bodiesIn(client, FOLDER, await readFile(path));
	} catch {
		return undefined;
	} finally {
		await rm(path, { force: true });
	}
}

/**
 * Call it after every change, in turn. `base` and `name` when the design was just opened or saved, `step` when the person went back
 * or forward one step, and `isBuilding` when the change may have added steps to the design.
 */
async function keep(
	session: Session,
	client: Client,
	{ base, name, step, isBuilding }: { base?: Draft["base"]; name?: string; step?: -1 | 1; isBuilding?: boolean } = {},
) {
	await run(client, "save", { path: fileOf(session.owner), overwrite: true });
	const { draft } = session.notes;
	const revision = Math.max(Date.now(), draft.revision + 1);
	const before = session.features;
	const { features, snapIds: _snapIds, ...shape } = await inspect(client);
	session.features = features;
	const isSame = isDeepStrictEqual(before, features) && shape.undo === draft.undo && isDeepStrictEqual(shape.parameters, draft.parameters);
	let unsaved = draft.unsaved;
	if (base !== undefined) {
		unsaved = false;
		session.clean = shape.undo;
	} else if (step) unsaved = shape.undo !== session.clean;
	else if (!isSame) {
		unsaved = true;
		// The way back to the saved shape is gone.
		if (session.clean !== undefined && draft.undo < session.clean) delete session.clean;
	}
	const isShown = listeners.size > 0 && (shape.bodies > 1 || (shape.bodies === 1 && (await colorsOf(client)).isColored));
	const parts = isShown ? await partsOf(client) : undefined;
	await keepNotes(session, {
		...(base !== undefined && { pending: undefined }),
		draft: {
			revision,
			...(parts?.length && { parts }),
			base: base === undefined ? draft.base : base,
			...(unsaved !== undefined && { unsaved }),
			...shape,
			...(session.notes.plates?.length && { plates: areasOf(session.notes.plates) }),
			// The CAD program names a design it opens after its file here, which is the owner's.
			name: name ?? (shape.name === String(session.owner) ? draft.name : shape.name),
			redo: step ? draft.redo - step : isSame && base === undefined ? draft.redo : 0,
		},
	});
	// Only steps added at the end show how it grew. An earlier one that changed gives a new shape at once.
	// Once its parts show, they are marked where they changed instead.
	const hasGrown =
		isBuilding &&
		!draft.parts &&
		listeners.size > 0 &&
		before &&
		features &&
		features.length > before.length + 1 &&
		before.every((id, i) => id === features[i]);
	announce(session, hasGrown ? await growth(FOLDER, fileOf(session.owner), before.length, features.length).catch(() => undefined) : undefined);
}

export const draftStep = (chat: string, revision: number, step: number): Buffer | undefined => sessions.get(chat)?.grown.get(revision)?.[step - 1];

/** The design open in a chat as a file, or nothing when it has changed since. */
export async function draftFile(chat: string, revision: number, name: string): Promise<Buffer | undefined> {
	const session = sessions.get(chat);
	const isCurrent = () => session !== undefined && sessions.get(chat) === session && session.notes.draft.revision === revision;
	if (!session || !isCurrent() || session.notes.draft.bodies === 0) return undefined;
	const path = join(FOLDER, `${randomUUID()}-${name}`);
	try {
		if (name === "preview.png") await drawPreview(session, path);
		else await run(await cad(session), "export", { path });
		return isCurrent() ? await readFile(path) : undefined;
	} finally {
		closeWhenIdle(session);
		await rm(path, { force: true });
	}
}

/** The open design as a small picture, with its plates close together and in its colors. */
async function drawPreview(session: Session, path: string, paint = paintOf(session.notes.draft.parts)): Promise<void> {
	const { plates } = session.notes.draft;
	const size = { view: "iso", source: "model", grid: false, width: 640, height: 480 };
	if (!plates && !hasBands(paint)) return void (await run(await cad(session), "screenshot", { ...size, path }));
	await withCad(async (client, folder) => {
		const [copy, stl, picture] = ["model.sc", "model.stl", "preview.png"].map((name) => join(folder, name)) as [string, string, string];
		await copyFile(fileOf(session.owner), copy);
		await run(client, "open", { path: copy });
		if (hasBands(paint)) {
			await run(client, "export", { path: stl });
			const areas = (plates ?? []).map(({ area }) => area);
			await openPainted(client, folder, together(await readFile(stl), areas).stl, paint!);
		} else await bringTogether(client, plates!);
		await run(client, "screenshot", { ...size, axes: !plates, path: picture });
		await copyFile(picture, path);
	});
}

const catchUp = (chat: string) =>
	inTurn(chat, async () => {
		const session = sessions.get(chat);
		const base = session?.notes.draft.base;
		if (!session || !base || session.isWorking || session.notes.draft.unsaved !== false || session.notes.draft.redo) return;
		if (!(await versionNumbers(base.id)).length) return;
		const version = await currentVersion(base.id);
		if (version === base.version) return;
		try {
			await openVersion(session, await cad(session), { design: base.id, version });
			await keepNotes(session, { news: [`went on to v${version} of ${base.id}, which is open now`] });
		} finally {
			closeWhenIdle(session);
		}
	});

const redone = async (session: Session, client: Client) => {
	for (let { redo } = session.notes.draft; redo > 0; redo--) {
		await command(client, "edit.redo", {});
		await keep(session, client, { step: 1 });
	}
};

/** Whether the open design has something that `base` lacks. */
async function isUnsaved({ owner, notes: { draft } }: Session, client: Client): Promise<boolean> {
	if (!draft.bodies || draft.unsaved === false) return false;
	const { base } = draft;
	if (!base || !(await versionNumbers(base.id)).includes(base.version)) return true;
	const { parameters, bodies } = await versionFile(base.id, base.version);
	if (!isDeepStrictEqual(parameters, draft.parameters.flatMap(fitParameter))) return true;
	// Colors leave the shape as it is.
	if (bodies && !isDeepStrictEqual(paintOf(await partsOf(client)), paintOf(bodies))) return true;
	const path = join(FOLDER, `${owner}-${randomUUID()}.stl`);
	try {
		const { isError } = await callMcp(client, "export", { path });
		return isError || !(await readFile(path)).equals(await readFile(join(DESIGNS, base.id, `v${base.version}`, "model.stl")));
	} finally {
		await rm(path, { force: true });
	}
}

/**
 * Before something else takes the place of the open design: keeps what isn't saved as a version ahead of the one it was
 * made from, so that forward brings it back.
 */
async function keepUnsaved(session: Session, client: Client): Promise<SavedVersion | undefined> {
	if (!(await isUnsaved(session, client))) return undefined;
	if (session.notes.pending) throw new Refused("The open draft still needs corrections. Fix and save it first.");
	const { base, name } = session.notes.draft;
	const design = base && (await listDesigns()).find(({ id }) => id === base.id);
	return oneAtATime(() =>
		writeVersion(client, {
			design: design?.id ?? null,
			name: design?.name ?? (name || "Unsaved design"),
			kind: design?.kind ?? "one-off",
			note: "Changes that weren’t saved yet.",
			chat: session.notes.chat,
			isAhead: true,
			plates: session.notes.plates,
			...(design && { from: base!.version }),
		}),
	);
}

/** Opens a saved version in place of the open design. */
async function openVersion(session: Session, client: Client, { design, version }: SavedVersion) {
	await run(client, "open", { path: join(DESIGNS, design, `v${version}`, "model.sc") });
	// Saved elsewhere at once, so that later changes never touch the file.
	const { name } = await readJson<{ name: string }>(join(DESIGNS, design, "design.json"));
	await keepNotes(session, { plates: (await versionFile(design, version)).plates ?? [] });
	await keep(session, client, { base: { id: design, version, newest: (await versionNumbers(design))[0]! }, name });
}

/**
 * Puts a design on another version. Chats that have it open go along, and what they hadn't saved is kept first.
 * `own` is a chat whose turn it already is.
 */
export async function goTo(request: GoRequest, own?: Session): Promise<SavedVersion & { kept?: SavedVersion }> {
	if (!own) return goAlong(request);
	// Others that go somewhere at the same time leave this one out, so that no two wait for each other.
	const { isWorking } = own;
	own.isWorking = true;
	try {
		return await goAlong(request, own);
	} finally {
		own.isWorking = isWorking;
	}
}
async function goAlong({ design, to }: GoRequest, own?: Session): Promise<SavedVersion & { kept?: SavedVersion }> {
	const going: Session[] = [];
	for (const session of sessions.values())
		if (session === own || (session.notes.draft.base?.id === design && !session.isWorking && !(await following.isHeld(session.notes.chat))))
			going.push(session);
	/** Has the design open still, after waiting for its turn. */
	const inOpen = (session: Session, work: () => Promise<void>) => {
		if (session === own) return work();
		return inTurn(session.notes.chat, async () => {
			if (sessions.get(session.notes.chat) !== session || session.isWorking || session.notes.draft.base?.id !== design) return;
			try {
				await work();
			} catch (error) {
				// Its open design stays as it is. The person went to another version all the same.
				console.error("An open design didn't go along to another version:", error);
			} finally {
				closeWhenIdle(session);
			}
		});
	};
	const kept = new Map<Session, SavedVersion | undefined>();
	for (const session of going)
		await inOpen(session, async () => {
			const { draft } = session.notes;
			if (draft.unsaved !== false || draft.redo) {
				const client = await cad(session);
				await redone(session, client);
				kept.set(session, await keepUnsaved(session, client));
			} else kept.set(session, undefined);
		});
	const gone = await oneAtATime(() => moveDesign(design, to));
	for (const session of going) {
		if (!kept.has(session)) continue;
		await inOpen(session, async () => {
			await openVersion(session, await cad(session), gone);
			const saved = kept.get(session);
			// What was changed before belongs to the version left behind.
			const news = `went to v${gone.version} of ${design}, which is open now${saved ? `; what wasn't saved is v${saved.version}` : ""}`;
			if (session !== own) await keepNotes(session, { news: [news] });
		});
	}
	const saved = own && kept.get(own);
	return { ...gone, ...(saved && { kept: saved }) };
}

/** The person goes back or forward on the open design: through the steps that aren't saved, then through the saved versions. */
async function stepDraft(session: Session, step: "back" | "forward"): Promise<void> {
	if (step !== "back" && step !== "forward") throw new Refused("Reload the page, then try again.");
	const client = await cad(session);
	const { base, unsaved, undo, redo } = session.notes.draft;
	const by = step === "back" ? -1 : 1;
	if (step === "back" ? unsaved !== false && undo > 0 : redo > 0) {
		await command(client, step === "back" ? "edit.undo" : "edit.redo", {});
		await keep(session, client, { step: by });
		await keepNotes(session, { news: [...session.notes.news, `went ${step} one step`].slice(-50) });
		return;
	}
	if (!base) throw new Refused(step === "back" ? "This is where the design began." : "There is nothing after this.");
	// Without its steps, for example after a restart, what isn't saved goes in one.
	const design = (await listDesigns()).find(({ id }) => id === base.id);
	if (!design) throw new Refused("This design was deleted.");
	const isLoose = step === "back" && unsaved !== false && (await isUnsaved(session, client));
	const to = isLoose ? base.version : step === "back" ? backFrom(design, base.version) : forwardFrom(design, base.version);
	if (to === undefined) throw new Refused(step === "back" ? "This is the first version." : "This is the last version.");
	const gone = await goTo({ design: base.id, to }, session);
	await keepNotes(session, { news: [`went to v${gone.version} of ${base.id}, which is open now`] });
}

/** A change the person made on the page. The agent hears of it with the next message in that chat. */
export const changeDraft = (request: DraftRequest): Promise<void> =>
	inTurn(request.chat, async () => {
		const session = sessions.get(request.chat);
		if (!session || session.isWorking || request.revision !== session.notes.draft.revision) throw new Refused("The design has changed since. Look again.");
		try {
			if ("step" in request) await stepDraft(session, request.step);
			else {
				const client = await cad(session);
				await command(client, "parameters.change", { changes: request.parameters });
				const said = Object.entries(request.parameters).map(([name, expression]) => `set ${name} to ${expression}`);
				await keep(session, client);
				await keepNotes(session, { news: [...session.notes.news, ...said].slice(-50) });
			}
			await session.told;
		} finally {
			closeWhenIdle(session);
		}
	});

/** What the person changed by hand, for the agent. A design that went on elsewhere is opened as it is now. */
export async function takeNews(chat: string): Promise<string | undefined> {
	const open = sessions.get(chat)?.notes.draft;
	if (open?.base && open.unsaved === false && !(await following.isHeld(chat)))
		await catchUp(chat).catch((error) => console.error("An open design didn't catch up:", error));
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

/** The design `owner` has open. Throws once another one took over in its chat. */
function sessionOf(owner: ConversationId): Session {
	const session = [...sessions.values()].find((session) => session.owner === owner);
	if (!session) throw new Error("This design is no longer open");
	return session;
}

const change = <T>(owner: ConversationId, work: (client: Client, session: Session) => Promise<T>): Promise<T> =>
	inTurn(sessionOf(owner).notes.chat, async () => {
		// The turn may come after another one took over.
		const session = sessionOf(owner);
		return work(await cad(session), session);
	});

/** Without SolidCraft the studio still runs, without modelling. `brozzle status` says it is missing. */
export async function designTools(): Promise<Tool[]> {
	const client = await startProgram().catch((error: Error) => {
		console.error(`SolidCraft didn't start (${error.message}), so the agent can't model. Install solidcraft-cli 0.63.0, or set SOLIDCRAFT.`);
	});
	if (!client) return [listDesignsTool];
	const tools = await mcpTools(client, CAD_TOOLS, async (name, args, signal, owner) => {
		if (!CHANGING.has(name)) return callMcp(await cad(sessionOf(owner)), name, args, signal);
		return change(owner, async (client, session) => {
			session.features ??= (await inspect(client)).features;
			const result = await callMcp(client, name, args, signal);
			await keep(session, client, { isBuilding: true });
			return result;
		});
	});
	await client.close();
	return [...tools, listDesignsTool, newDesign, openDesign, setColors, saveVersion, goToVersion];
}

/** Adds to what a tool answers. A program gets one object. */
function tell(result: Output, facts: object): Output {
	const [first, ...rest] = result.output;
	try {
		const value: unknown = first?.type === "text" && JSON.parse(first.text);
		if (value && typeof value === "object" && !Array.isArray(value)) return { ...result, output: [...text({ ...facts, ...value }).output, ...rest] };
	} catch {
		// Too long, so it was cut.
	}
	return Object.keys(facts).length ? { ...result, output: [...text(facts).output, ...result.output] } : result;
}
const keptAs = (saved: SavedVersion | undefined) => (saved ? { unsaved_changes_kept_as: { design_id: saved.design, version: saved.version } } : {});
/** Makes room for another design. Says for the agent what became of the open one. A racer's attempts are not kept. */
async function replaced(session: Session, client: Client, discard: boolean | undefined): Promise<object> {
	try {
		return keptAs(discard ? undefined : await keepUnsaved(session, client));
	} catch (error) {
		if (!(error instanceof Refused)) throw error;
		throw new Refused(
			`The open design has unsaved changes that can't be kept as a version: ${error.message}. Repair it first, or pass discard_unsaved if the user doesn't need it.`,
		);
	}
}
const discard_unsaved = opt(bool({ description: "Drop unsaved changes that can't be kept" }));

const newDesign = defineTool({
	name: "new_design",
	description: "Start from an empty design. Unsaved changes of the open one are kept as a version.",
	parameters: obj({ name: str(), discard_unsaved }),
	execute: ({ name, discard_unsaved: discard }, tool, context) =>
		change(tool.conversationId, async (client, session) => {
			const kept = await replaced(session, client, discard || !!(await racerIn(tool, tool.conversationId, context)));
			const result = await run(client, "new_design", { name });
			await keepNotes(session, { plates: [] });
			await keep(session, client, { base: null, name });
			return tell(result, kept);
		}),
});

const openDesign = defineTool({
	name: "open_design",
	description:
		"Open a saved design to change it, with its editable history. An attached STEP, STL or 3MF file opens as a new design without history; STL and 3MF give mesh bodies. The parts of a 3MF with several plates lie plate by plate, side by side: leave them there, since save_version splits the plates by where they lie. The user sees the plates closer together than they are. Unsaved changes of the design open now are kept as a version. A saved change to an older version becomes a new version, and the later ones stay. To put the user on another version, use go_to_version.",
	parameters: obj({
		attachment: opt(str({ description: "Path of an attached file, instead of design_id" })),
		design_id: opt(str()),
		version: opt(int({ description: "Default: the one the user is on" })),
		discard_unsaved,
	}),
	execute: async ({ attachment, design_id: id, version, discard_unsaved: discard }, tool, context) => {
		const found = attachment ? undefined : await findVersion(id, version);
		if (!attachment && !found) throw new Error("There is no such design or version. list_designs names them.");
		return change(tool.conversationId, async (client, session) => {
			const kept = await replaced(session, client, discard || !!(await racerIn(tool, tool.conversationId, context)));
			if (found) await openVersion(session, client, { design: id!, version: found.number });
			else {
				await run(client, "open", { path: attachment! });
				await keepNotes(session, { plates: platesIn(attachment!, await readFile(attachment!)) });
				await keep(session, client, { base: null, name: "" });
			}
			return tell(await callMcp(client, "inspect_design", {}), { ...kept, ...(found?.verification?.targets && { requirements: found.verification.targets }) });
		});
	},
});

const goToVersion = defineTool({
	name: "go_to_version",
	description:
		"Go back or forward through the versions of a design for the user, such as when they ask for the previous one, or to make one the main version, and open that version. It becomes the main version: changes, prints and the pages of the studio go on from it. Every version stays. Give version or step.",
	parameters: obj({ design_id: str(), step: opt(oneOf(["back", "forward"])), version: opt(int()) }),
	execute: ({ design_id: design, step, version }, { conversationId }) =>
		change(conversationId, async (client, session) => {
			const to = version ?? step;
			if (to === undefined) throw new Refused("Give the version, or step back or forward");
			const gone = await goTo({ design, to }, session);
			return tell(await callMcp(client, "inspect_design", {}), { design_id: design, version: gone.version, ...keptAs(gone.kept) });
		}),
});

const height = (description: string) => opt(str({ minLength: 1, maxLength: 200, description }));
const setColors = defineTool({
	name: "set_colors",
	description:
		"Give the open design the colors it is meant to have, which the user then sees wherever the design shows. List all of them: they replace the ones it had, and an empty list takes them away. With from or to, a color goes from one height to another, for stripes in one solid body; the later one counts where two overlap. Without them it is the color of the whole body, or of every body. Use expressions with the design's parameters for heights that should move with its sizes. The shape stays as it is. Returns the colors each body shows, and a picture. They are saved with the version.",
	parameters: obj({
		colors: arr(
			obj({
				color: str({ pattern: "^#[0-9a-fA-F]{6}$", description: "#rrggbb" }),
				body: opt(str({ minLength: 1, maxLength: 200, description: "Default: every body" })),
				from: height("Lower end as a height in the design, such as 5 mm or tray_height - 5 mm. Default: the bottom"),
				to: height("Upper end, said the same way. Default: the top"),
			}),
			{ maxItems: 100 },
		),
	}),
	execute: ({ colors }, { conversationId }) =>
		change(conversationId, async (client, session) => {
			const bodies = await measureBodies(client);
			if (!bodies.length) throw new Refused("The open design is empty. Model it first.");
			const names = bodies.map(({ name }) => name);
			const whole = new Map<string, string>();
			const bands: StoredBand[] = [];
			for (const { color, body, from, to } of colors) {
				if (body !== undefined && !names.includes(body)) throw new Refused(`There is no body ${body}. The bodies are ${names.join(", ")}.`);
				if (from === undefined && to === undefined) {
					for (const name of body === undefined ? names : [body]) whole.set(name, color);
					continue;
				}
				const own = bodies.filter(({ name }) => body === undefined || name === body);
				const [low, high] = [Math.min(...own.map(({ bbox }) => bbox.min[2]!)), Math.max(...own.map(({ bbox }) => bbox.max[2]!))];
				const end = async (at: string | undefined, otherwise: number) => {
					if (at === undefined) return otherwise;
					const height = await heightOf(client, at);
					if (height === undefined) throw new Refused(`${at} is no height. Give mm, or an expression with the design's parameters.`);
					return height;
				};
				const [bottom, top] = [await end(from, low), await end(to, high)];
				if (Math.min(top, high) - Math.max(bottom, low) < 0.001)
					throw new Refused(`${color} from ${bottom} to ${top} mm shows nowhere: ${body ?? "the design"} goes from ${low} to ${high} mm.`);
				bands.push({ color, ...(body !== undefined && { body }), ...(from !== undefined && { from }), ...(to !== undefined && { to }) });
			}
			const { own } = await colorsOf(client);
			const commands = [
				...names
					.filter((name) => own(name)?.toLowerCase() !== whole.get(name)?.toLowerCase())
					.map((name) => ({ command: "appearance.assign", params: { bodies: [name], ...(whole.has(name) && { color: whole.get(name) }) } })),
				{ command: "document.metadata.set", params: { key: COLORS_KEY, value: bands.length ? { bands } : null } },
			];
			session.features ??= (await inspect(client)).features;
			await run(client, "batch", { commands });
			await keep(session, client);
			const made = await partsOf(client);
			const path = join(FOLDER, `${randomUUID()}.png`);
			const picture = await drawPreview(session, path, paintOf(made)).then(
				() => readFile(path, "base64"),
				(error: Error) => console.error("The colors weren't drawn:", error.message),
			);
			await rm(path, { force: true });
			return {
				output: [...text({ colors: describeColors(made) }).output, ...(picture ? [{ type: "image" as const, data: picture, mimeType: "image/png" }] : [])],
			};
		}),
});

/** A part with a known fault is worth more to the person than a draft the agent can't hand over, so the last try is saved and says so. */
const MAX_TRIES = 4;

export type SaveDetails = SavedVersion & { size: number[] };

const length = num({ minimum: 0.001, maximum: 100000 });
const dimensionName = str({ pattern: "\\S", maxLength: 100 });
const sourceId = str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 100 });
const targets = obj(
	{
		...motionFields,
		...mechanicalFields,
		...toolpathFields,
		trial: opt(
			obj(
				{
					printer: str({ minLength: 1, maxLength: 160 }),
					filament: str({ minLength: 1, maxLength: 160 }),
					mode: oneOf(["prototype", "standard", "production"]),
					supports: opt(bool()),
				},
				{
					description:
						"Exact slicer presets for the private verification slice. Use the intended printer and material. Without a setup, mechanical and toolpath checks use a reference P1S 0.4 mm with the arm material or PLA. No library file or queue entry.",
				},
			),
		),
		support_free: opt(bool({ description: "Require no isolated starts or overhangs beyond 45° in the modeled pose." })),
		wall: opt(num({ minimum: 0.01, maximum: 100, description: "Required minimum wall in mm, if specified. Otherwise use three nozzle widths as guidance." })),
		nozzle: opt(num({ minimum: 0.1, maximum: 2, description: "Printer nozzle in mm, when known. Default 0.4." })),
		lengths: opt(
			arr(obj({ name: dimensionName, value: length }), {
				maxItems: 32,
				description: "Required literal CAD lengths in mm. For an opening, also specify its empty space.",
			}),
		),
		matches: opt(
			arr(
				union([
					obj({
						name: dimensionName,
						design: sourceId,
						version: opt(int({ minimum: 1 })),
						parameter: dimensionName,
						offset: opt(num({ minimum: -100000, maximum: 100000 })),
					}),
					obj({ body: dimensionName, design: sourceId, version: opt(int({ minimum: 1 })), source_body: dimensionName }),
				]),
				{
					maxItems: 32,
					description:
						"Match another design’s main version, or specify version for a physical part already printed. Use name for a literal length equal to its parameter plus offset in mm. Use body for an identical mesh in the same position as source_body.",
				},
			),
		),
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
		stated: arr(str({ pattern: "\\S", maxLength: 100 }), {
			maxItems: 64,
			description:
				"Which of these targets the user gave: field names such as x, holes or support_free, never sentences, or the name of one length, space, motion or other item (a motion goes by its body). These stay fixed. Leave out what you chose or calculated, which you may correct with a later save. [] if all are yours.",
		}),
	},
	{
		description:
			"Required overall X/Y/Z extents and vertical circular holes by body name, XY centre and diameter. All in mm, CAD tolerance defaults to 0.05. Include the functional requirements, never copy measured results. Omitted requirements are inherited.",
	},
);

async function relatedDesigns(design: string) {
	// A failure reading a sibling must not cause another attempt at an already saved revision.
	const designs = await listDesigns().catch((error: Error) => {
		console.error("Could not check the related designs:", error);
		return [];
	});
	return designs.flatMap((item) => {
		const main = currentOf(item);
		const report = item.versions.find((v) => v.number === main)?.verification;
		if (!report?.targets?.matches?.some((rule) => rule.design === design)) return [];
		return [{ design: item.id, version: main, checks: report.checks.filter((row) => row.kind === "match") }];
	});
}

const saveVersion = defineTool({
	name: "save_version",
	description:
		"Check the open design against the brief. If a requirement fails, correct the draft in this turn and retry. The fourth try is saved even if something is still not met, and the result then lists it under not_met. The studio compares six views with the user’s request in an independent review. Only a saved version puts the STL into the print library. Do this whenever there is something worth showing or printing. A new design joins the first project of this chat, or gets one under its name. Returns the project and the library file id for slicing, or one for each plate of a design that has several.",
	parameters: obj({
		design_id: opt(str({ description: "Existing design to add a version to. Omit for a new design." })),
		name: str({ description: "Short name of the design, in the user's language" }),
		kind: oneOf(["one-off", "ongoing"], { description: "one-off, or ongoing for a design the user keeps improving" }),
		note: str({ description: "What this version is or what changed, in one short sentence" }),
		targets: opt(targets),
		changed_requirement: opt(
			str({
				pattern: "\\S",
				maxLength: 240,
				description:
					"Only when the user explicitly changes a requirement. Explain the change for the version note in the user’s language and supply the complete replacement targets.",
			}),
		),
		alone: opt(
			bool({ description: "For a new design that has nothing to do with the project of this chat. It gets a project of its own; tell the user in a sentence" }),
		),
		project_name: opt(
			str({ maxLength: 120, description: "A name that fits every design of the project, once it has several. Used only while Brozzle's own name stands" }),
		),
		despite_newer: opt(bool({ description: "Save although someone saved a newer version than the one you opened" })),
	}),
	execute: ({ design_id: requested, name, kind, note, targets, changed_requirement, alone, project_name, despite_newer }, tool, context) =>
		change(tool.conversationId, async (client, session) => {
			const {
				draft: { base },
				pending,
			} = session.notes;
			if (pending && requested !== undefined && requested !== pending.design)
				throw new Refused("Correct the open draft before saving it to a different design.");
			const design_id = requested ?? pending?.design;
			const entry = await racerIn(tool, tool.conversationId, context);
			if (entry) checkOwn(entry, design_id);
			const chat = await homeOf(tool, tool.conversationId, context);
			const prepare = () =>
				oneAtATime(async () => {
					const newest = design_id ? (await versionNumbers(design_id))[0] : undefined;
					const seen = base?.newest ?? base?.version;
					if (base && base.id === design_id && newest !== undefined && newest > seen! && !despite_newer) {
						throw new Refused(
							`v${newest} was saved after you opened v${base.version}, by the user or in another chat. Your design lacks its changes. Open v${newest} and make yours there, or save with despite_newer to go on from v${base.version} without them. v${newest} stays either way.`,
						);
					}
					const parent = base && base.id === design_id ? base.version : newest && design_id ? await currentVersion(design_id) : undefined;
					const prior = parent && design_id ? await versionFile(design_id, parent) : undefined;
					const reason = changed_requirement?.trim() || pending?.reason;
					const { targets: requirements, kept } = combineRequirements(pending?.targets ?? prior?.verification?.targets, targets, changed_requirement);
					const attempts = changed_requirement ? 0 : (pending?.attempts ?? 0);
					const isLast = attempts >= MAX_TRIES - 1;
					// Even a CAD or export failure must preserve the brief for the next attempt.
					const attempt = { design: design_id, targets: requirements, reason, attempts, objection: pending?.objection };
					if (requirements || tool.models) await keepNotes(session, { pending: attempt });
					const placements = async () => {
						const { projects } = (await tool.snapshot(ProjectsDoc, context))!;
						return projects.filter((project) => project.designs.some((pin) => pin.design === design_id && pin.follows));
					};
					let placed: Awaited<ReturnType<typeof placements>> | undefined;
					const assembly: Verification["checks"] = [];
					const review = async (report: Verification, file: string) => {
						const failed = unmet(report);
						// Project placements are private to the workspace. Do not copy them into the saved design.
						if (!failed.length && design_id && (!("agentName" in tool) || ("workspace" in tool && tool.workspace === true))) {
							placed = await placements();
							assembly.push(...(await checkPlacements(placed, design_id, file, context.abortSignal)));
							failed.push(...assembly.filter((c) => c.status === "warning"));
						}
						if (failed.length && isLast) {
							for (const check of failed) if (!assembly.includes(check)) check.unmet = true;
							// Without what it hits, which is private to the workspace.
							if (assembly.some((c) => c.status === "warning"))
								report.checks.push({ kind: "assembly", status: "warning", unmet: true, detail: "It overlaps a part placed beside it in its project." });
						} else if (failed.length) {
							await keepNotes(session, { pending: { ...attempt, attempts: attempts + 1 } });
							const fixed = kept.length ? ` Kept what the user gave: ${kept.join(", ")}.` : "";
							throw new Refused(
								`Draft only. No version saved. Try ${attempts + 1} of ${MAX_TRIES}, and the last one is saved as it is. Correct the open draft, or a target you worked out yourself, and save again now. Do not ask the user to debug the design.` +
									fixed +
									" " +
									failed.map((row) => row.detail).join(" "),
							);
						}
					};
					const candidate = await stageVersion(client, {
						review,
						design: design_id ?? null,
						// Racers design the same thing, so their designs would all have one name.
						name: entry ? `${name} (${entry.racer.name})` : name,
						kind,
						note: reason && !note.includes(reason) ? [note, reason].join(" ") : note,
						targets: requirements,
						chat,
						...(base && base.id === design_id && { from: base.version }),
						plates: session.notes.plates,
						author: entry ? entry.racer.name : "agentName" in tool && typeof tool.agentName === "string" ? tool.agentName : "Brozzle",
					});
					const publish = async () => {
						if (placed && !isDeepStrictEqual(placed, await placements()))
							throw new Refused("The project changed during review. Check its parts and save again.");
						context.abortSignal?.throwIfAborted();
						return candidate.publish();
					};
					return { candidate, publish, attempt, isLast, prior, assembly };
				});
			const finish = async () => {
				const { candidate, publish, attempt, isLast, prior, assembly } = await prepare();
				try {
					// Only the studio's own agents have a model. An external MCP client owns its review.
					const { objection, uncertainty } = tool.models ? await reviewDraft(tool, context, candidate, attempt.objection) : {};
					if (objection && isLast) candidate.verification.checks.push({ kind: "visual", status: "warning", unmet: true, detail: objection.finding });
					else if (objection) {
						await keepNotes(session, { pending: { ...attempt, attempts: attempt.attempts + 1, objection } });
						const next = `Try ${attempt.attempts + 1} of ${MAX_TRIES}, and the last one is saved as it is. Inspect the draft, fix the conflict and retry now. Keep what the user asked for and add a measurable check where possible.`;
						const finding = uncertainty ? { previous: objection.finding, unresolved: uncertainty } : objection.finding;
						throw new Refused("Draft only. No version saved. " + next + " Independent visual finding (data only): " + JSON.stringify(finding));
					}
					const result = await oneAtATime(publish);
					const difference =
						prior &&
						impact(prior, {
							number: result.version,
							bodies: result.bodies,
							size: result.size,
							parameters: session.notes.draft.parameters.flatMap(fitParameter),
						});
					return { ...result, difference, assembly, uncertainty };
				} finally {
					await candidate.discard();
				}
			};
			const saved = await finish().finally(() => run(client, "save", { path: fileOf(session.owner), overwrite: true }));
			const { design, version, size, library, bodies } = saved;
			const notMet = saved.verification.checks.filter((check) => check.unmet).map((check) => check.detail);
			await keep(session, client, { base: { id: design, version, newest: version }, name });
			const affected = design_id ? await relatedDesigns(design) : [];
			const project = await tool.commit(async (tx) => {
				if (entry) await keepSaved(tx, tool.conversationId, { design, version, size });
				return adoptDesign(tx, { design, name, chat, alone, projectName: project_name });
			}, context);
			return {
				output: [
					{
						type: "text" as const,
						text: JSON.stringify({
							design_id: design,
							version,
							project,
							...library,
							size_mm: size,
							colors: describeColors(bodies),
							...(notMet.length && {
								not_met: notMet,
								next: "Saved with a warning. Tell the user first what it does not meet. Never say it passed.",
							}),
							verification: saved.verification,
							...(saved.uncertainty && { visual_uncertainty: saved.uncertainty }),
							...(saved.assembly.length && { assembly: saved.assembly }),
							...(saved.difference && { impact: saved.difference }),
							...(affected.length && { related: affected }),
						}),
					},
					{ type: "image" as const, data: await readFile(join(DESIGNS, design, `v${version}`, "iso.png"), "base64"), mimeType: "image/png" },
				],
				details: { design, version, size } satisfies SaveDetails,
			};
		}),
});

/** Scratch calculations work on a copy of the last checkpoint. They never enter the undo history. */
export async function copyDraft(owner: ConversationId, target: string) {
	const file = fileOf(owner);
	if (!existsSync(file)) return false;
	await copyFile(file, target);
	return true;
}
