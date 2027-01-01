import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Mode, PrintCode, SavedVersion, Sliced } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import type { PrintFacts } from "./slicer.ts";
import { unzip, zipEntries } from "./zip.ts";

const FOLDER = resolve(DATA_DIR, "library");
/** Ids start here, so that one from the Bambuddy some studios printed through before never names a file or job of this one. */
const FIRST = 1_000_000;

export type LibraryFile = {
	id: number;
	name: string;
	/** For the approval: the card is for these bytes. */
	sha256: string;
	/** Set when it is print-ready. */
	facts: (PrintFacts & { source?: SavedVersion; fit?: string; mode?: Mode }) | null;
	createdAt: string;
};

export type JobState =
	/** Waits for an approval. */
	| "held"
	/** Approved. The printer may have the command from here on, so it is never sent again. */
	| "sending"
	| "printing"
	| "completed"
	| "failed"
	| "cancelled"
	/** Nobody knows how it ended. */
	| "unknown";
export type Job = {
	id: number;
	fileId: number;
	printerId: number;
	printerName: string;
	/** The spool it prints from, or the first of several. */
	tray: number;
	/** A JSON list of the spool for each filament of its file, when there are several. */
	trays: string | null;
	trayName: string;
	state: JobState;
	note: string | null;
	code: PrintCode | null;
	/** The approval it was sent for. */
	dispatch: string | null;
	createdAt: string;
	sentAt: string | null;
	endedAt: string | null;
};

/** The notes that stood for these codes before there were any. */
export const CODES_BY_NOTE = new Map<string, PrintCode>([
	["Turn on LAN Only Mode, then Developer Mode", "control-blocked"],
	["Not clear whether it started", "start-unconfirmed"],
]);

let opened: DatabaseSync | undefined;
function database(): DatabaseSync {
	if (opened) return opened;
	mkdirSync(FOLDER, { recursive: true });
	const db = new DatabaseSync(join(DATA_DIR, "library.sqlite"), { timeout: 5_000 });
	// Every commit is on the disk before anything goes to a printer.
	db.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = FULL;
		CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sha256 TEXT NOT NULL, facts TEXT, createdAt TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS prepared (slice TEXT PRIMARY KEY, backend TEXT NOT NULL, settings TEXT NOT NULL, fileId INTEGER NOT NULL, sha256 TEXT NOT NULL, request TEXT UNIQUE, job INTEGER);
		CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, fileId INTEGER NOT NULL REFERENCES files, printerId INTEGER NOT NULL, printerName TEXT NOT NULL, tray INTEGER NOT NULL, trayName TEXT NOT NULL, state TEXT NOT NULL, note TEXT, dispatch TEXT UNIQUE, createdAt TEXT NOT NULL, sentAt TEXT, endedAt TEXT);
		CREATE TABLE IF NOT EXISTS pauses (id INTEGER PRIMARY KEY AUTOINCREMENT, printerId INTEGER NOT NULL, print TEXT NOT NULL, layer INTEGER NOT NULL, height REAL, minutes REAL, state TEXT NOT NULL, note TEXT, createdAt TEXT NOT NULL, sentAt TEXT, sentLayer INTEGER);
		INSERT INTO sqlite_sequence (name, seq) SELECT name, ${FIRST} FROM (SELECT 'files' AS name UNION SELECT 'jobs') WHERE name NOT IN (SELECT name FROM sqlite_sequence);
	`);
	if (!db.prepare("SELECT 1 FROM pragma_table_info('pauses') WHERE name = 'reason'").get()) db.exec("ALTER TABLE pauses ADD COLUMN reason TEXT");
	if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'trays'").get()) db.exec("ALTER TABLE jobs ADD COLUMN trays TEXT");
	if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'code'").get()) {
		db.exec("BEGIN IMMEDIATE; ALTER TABLE jobs ADD COLUMN code TEXT");
		for (const [note, code] of CODES_BY_NOTE) db.prepare("UPDATE jobs SET code = ? WHERE note = ?").run(code, note);
		db.exec("COMMIT");
	}
	return (opened = db);
}

type FileRow = Omit<LibraryFile, "facts"> & { facts: string | null };
const readFile = (row: FileRow): LibraryFile => ({ ...row, facts: row.facts === null ? null : (JSON.parse(row.facts) as PrintFacts) });
const now = () => new Date().toISOString();

export const pathOf = ({ id, name }: Pick<LibraryFile, "id" | "name">) => join(FOLDER, `${id}${extname(name).toLowerCase()}`);

/** Keeps a file. The same one again is the one that is there already. */
export function addFile(name: string, data: Uint8Array, facts: LibraryFile["facts"] = null): LibraryFile {
	const db = database();
	const sha256 = createHash("sha256").update(data).digest("hex");
	const known = db.prepare("SELECT * FROM files WHERE name = ? AND sha256 = ?").get(name, sha256) as FileRow | undefined;
	if (known) return readFile(known);
	db.exec("BEGIN IMMEDIATE");
	try {
		const { lastInsertRowid } = db
			.prepare("INSERT INTO files (name, sha256, facts, createdAt) VALUES (?, ?, ?, ?)")
			.run(name, sha256, facts && JSON.stringify(facts), now());
		const path = pathOf({ id: Number(lastInsertRowid), name });
		writeFileSync(`${path}.tmp`, data);
		renameSync(`${path}.tmp`, path);
		db.exec("COMMIT");
		return getFile(Number(lastInsertRowid))!;
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}

export function getFile(id: number): LibraryFile | undefined {
	const row = database().prepare("SELECT * FROM files WHERE id = ?").get(id) as FileRow | undefined;
	return row && readFile(row);
}
/** What a job's page says of its file. A model that wasn't sliced has nothing. */
export const slicedOf = ({ id, facts }: LibraryFile): { fileId: number; sliced?: Sliced } => ({
	fileId: id,
	...(facts && { sliced: { ...(facts.mode && { mode: facts.mode }), filament: facts.filament, profile: `${facts.model} ${facts.nozzle} nozzle` } }),
});
export const listFiles = (): LibraryFile[] => (database().prepare("SELECT * FROM files ORDER BY id DESC LIMIT 200").all() as FileRow[]).map(readFile);

/** Reads a file and makes sure that it is still the one that was kept. */
export function readChecked(file: LibraryFile): Buffer {
	const data = readFileSync(pathOf(file));
	if (createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Error(`${file.name} was changed on the disk`);
	return data;
}

export function gcodeOf(id: number): Buffer {
	const file = getFile(id);
	const entry = file && zipEntries(readChecked(file)).find(({ name }) => name === "Metadata/plate_1.gcode");
	if (!entry) throw new Error(`There is no G-code in library file ${id}`);
	return unzip(entry);
}

export const traysOf = ({ tray, trays }: Pick<Job, "tray" | "trays">): number[] => (trays ? (JSON.parse(trays) as number[]) : [tray]);
export const getJob = (id: number) => database().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Job | undefined;
/** The job that was sent with this id. */
export const jobOf = (dispatch: string) => database().prepare("SELECT * FROM jobs WHERE dispatch = ?").get(dispatch) as Job | undefined;
export const hasActiveJob = (printerId: number) =>
	Boolean(database().prepare("SELECT 1 FROM jobs WHERE printerId = ? AND state IN ('sending', 'printing') LIMIT 1").get(printerId));
export const listJobs = () => database().prepare("SELECT * FROM jobs ORDER BY id DESC LIMIT 200").all() as Job[];

export function addJob({
	fileId,
	printerId,
	printerName,
	trays,
}: Pick<Job, "fileId" | "printerId" | "printerName"> & { trays: { id: number; name: string }[] }): Job {
	const { lastInsertRowid } = database()
		.prepare("INSERT INTO jobs (fileId, printerId, printerName, tray, trays, trayName, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, 'held', ?)")
		.run(
			fileId,
			printerId,
			printerName,
			trays[0]!.id,
			trays.length > 1 ? JSON.stringify(trays.map(({ id }) => id)) : null,
			trays.map(({ name }) => name).join(", "),
			now(),
		);
	return getJob(Number(lastInsertRowid))!;
}

export const deleteJob = (id: number) => database().prepare("DELETE FROM jobs WHERE id = ? AND state = 'held'").run(id).changes === 1;

/** How long another job that was just sent keeps its printer, when the printer doesn't show it yet. */
const SETTLING = 10 * 60_000;
/**
 * Takes a held job for one approval, before the printer hears of it. It succeeds once for each job, also across
 * crashes: whoever gets true may send the command, and nobody after that.
 */
export const claimJob = (id: number, dispatch: string) =>
	database()
		.prepare(
			`UPDATE jobs SET state = 'sending', dispatch = ?, sentAt = ?, note = NULL, code = NULL WHERE id = ? AND state = 'held' AND dispatch IS NOT ?
			 AND NOT EXISTS (SELECT 1 FROM jobs AS other WHERE other.printerId = jobs.printerId AND other.state = 'sending' AND other.sentAt > ?)`,
		)
		.run(dispatch, now(), id, dispatch, new Date(Date.now() - SETTLING).toISOString()).changes === 1;

/** Keep the refused dispatch until a new approval claims the job. The task may replay before it records the refusal. */
export const releaseJob = (id: number, dispatch: string, note: string, code: PrintCode | null = null) =>
	void database()
		.prepare("UPDATE jobs SET state = 'held', sentAt = NULL, note = ?, code = ? WHERE id = ? AND dispatch = ? AND state = 'sending'")
		.run(note, code, id, dispatch);

export function setJob(
	id: number,
	dispatch: string,
	state: Exclude<JobState, "held" | "sending">,
	note: string | null = null,
	code: PrintCode | null = null,
): void {
	database()
		.prepare("UPDATE jobs SET state = ?, note = ?, code = ?, endedAt = ? WHERE id = ? AND dispatch = ? AND state IN ('sending', 'printing')")
		.run(state, note, code, state === "printing" ? null : now(), id, dispatch);
}

/**
 * A pause planned in a print that runs, at the start of a layer. `print` names that print on its printer,
 * and `minutes` is the sliced file's estimate from the start of the print to the layer, when the file is known.
 */
export type ScheduledPause = {
	id: number;
	printerId: number;
	print: string;
	layer: number;
	height: number | null;
	minutes: number | null;
	/** What the person does at the pause, such as "Load the white filament". Null when nobody said. */
	reason: string | null;
	/** `sent` once, before the command goes out; `ended` when the print ended or changed before the layer. */
	state: "waiting" | "sent" | "cancelled" | "ended";
	note: string | null;
	createdAt: string;
	sentAt: string | null;
	sentLayer: number | null;
};
export function addPause({
	printerId,
	print,
	layer,
	height,
	minutes,
	reason,
}: Pick<ScheduledPause, "printerId" | "print" | "layer" | "height" | "minutes" | "reason">) {
	const { lastInsertRowid } = database()
		.prepare("INSERT INTO pauses (printerId, print, layer, height, minutes, reason, state, createdAt) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)")
		.run(printerId, print, layer, height, minutes, reason, now());
	return Number(lastInsertRowid);
}
/** The pauses of a print, or those still waiting on any printer, by layer. */
export const listPauses = (where: { printerId: number; print: string } | "waiting") =>
	(where === "waiting"
		? database().prepare("SELECT * FROM pauses WHERE state = 'waiting' ORDER BY layer").all()
		: database().prepare("SELECT * FROM pauses WHERE printerId = ? AND print = ? ORDER BY layer").all(where.printerId, where.print)) as ScheduledPause[];
export const cancelPause = (id: number) => database().prepare("UPDATE pauses SET state = 'cancelled' WHERE id = ? AND state = 'waiting'").run(id).changes === 1;
/** Takes a waiting pause for its one command. Succeeds once, also across crashes. */
export const claimPause = (id: number, layer: number, note: string | null = null) =>
	database().prepare("UPDATE pauses SET state = 'sent', sentAt = ?, sentLayer = ?, note = ? WHERE id = ? AND state = 'waiting'").run(now(), layer, note, id)
		.changes === 1;
export const notePause = (id: number, note: string) => void database().prepare("UPDATE pauses SET note = ? WHERE id = ?").run(note, id);
export const endPause = (id: number, note: string) =>
	void database().prepare("UPDATE pauses SET state = 'ended', note = ? WHERE id = ? AND state = 'waiting'").run(note, id);

/** A server preview and its one queue submission. The client never chooses a library file. */
type Prepared = { slice: string; backend: string; settings: string; fileId: number; sha256: string; request: string | null; job: number | null };
export const prepared = (id: string) => database().prepare("SELECT * FROM prepared WHERE slice = ?").get(id) as Prepared | undefined;
export function keepPrepared({ slice, backend, settings, fileId, sha256 }: Omit<Prepared, "request" | "job">): void {
	database().prepare("INSERT INTO prepared (slice, backend, settings, fileId, sha256) VALUES (?, ?, ?, ?, ?)").run(slice, backend, settings, fileId, sha256);
}
/** Commits the job and the claim together. */
export function claimPrepared(slice: string, request: string, local: Parameters<typeof addJob>[0]): number | "duplicate" {
	const db = database();
	db.exec("BEGIN IMMEDIATE");
	try {
		const claim = db.prepare("UPDATE OR IGNORE prepared SET request = ? WHERE slice = ? AND request IS NULL").run(request, slice);
		const job = claim.changes ? addJob(local).id : undefined;
		if (job !== undefined) db.prepare("UPDATE prepared SET job = ? WHERE slice = ?").run(job, slice);
		db.exec("COMMIT");
		return job ?? "duplicate";
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
