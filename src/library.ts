// The studio's own files and print queue, for printers it works by itself. With Bambuddy, its library and queue are used.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "./auth.ts";
import type { PrintFacts } from "./slicer.ts";
import { unzip, zipEntries } from "./zip.ts";

const FOLDER = resolve(DATA_DIR, "library");
/** Ids start here, so that one from a Bambuddy used before never names a file or job of this studio. */
const FIRST = 1_000_000;
export const isOwn = (id: number) => id > FIRST;

export type LibraryFile = {
	id: number;
	name: string;
	/** For the approval: the card is for these bytes. */
	sha256: string;
	/** Set when it is print-ready. */
	facts: PrintFacts | null;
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
	tray: number;
	trayName: string;
	state: JobState;
	note: string | null;
	/** The approval it was sent for. */
	dispatch: string | null;
	createdAt: string;
	sentAt: string | null;
	endedAt: string | null;
};

let opened: DatabaseSync | undefined;
/** Opened when the studio first keeps a local file, preview or job. */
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
		INSERT INTO sqlite_sequence (name, seq) SELECT name, ${FIRST} FROM (SELECT 'files' AS name UNION SELECT 'jobs') WHERE name NOT IN (SELECT name FROM sqlite_sequence);
	`);
	return (opened = db);
}

type FileRow = Omit<LibraryFile, "facts"> & { facts: string | null };
const readFile = (row: FileRow): LibraryFile => ({ ...row, facts: row.facts === null ? null : (JSON.parse(row.facts) as PrintFacts) });
const now = () => new Date().toISOString();

export const pathOf = ({ id, name }: Pick<LibraryFile, "id" | "name">) => join(FOLDER, `${id}${extname(name).toLowerCase()}`);

/** Keeps a file. The same one again is the one that is there already. */
export function addFile(name: string, data: Uint8Array, facts: PrintFacts | null = null): LibraryFile {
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
export const listFiles = (): LibraryFile[] => (database().prepare("SELECT * FROM files ORDER BY id DESC LIMIT 200").all() as FileRow[]).map(readFile);

/** Reads a file and makes sure that it is still the one that was kept. */
export function readChecked(file: LibraryFile): Buffer {
	const data = readFileSync(pathOf(file));
	if (createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Error(`${file.name} was changed on the disk`);
	return data;
}

/** The G-code in a print-ready file. */
export function gcodeOf(id: number): Buffer {
	const file = getFile(id);
	const entry = file && zipEntries(readChecked(file)).find(({ name }) => name === "Metadata/plate_1.gcode");
	if (!entry) throw new Error(`There is no G-code in library file ${id}`);
	return unzip(entry);
}

export const getJob = (id: number) => database().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Job | undefined;
export const listJobs = () => database().prepare("SELECT * FROM jobs ORDER BY id DESC LIMIT 200").all() as Job[];

export function addJob({ fileId, printerId, printerName, tray, trayName }: Pick<Job, "fileId" | "printerId" | "printerName" | "tray" | "trayName">): Job {
	const { lastInsertRowid } = database()
		.prepare("INSERT INTO jobs (fileId, printerId, printerName, tray, trayName, state, createdAt) VALUES (?, ?, ?, ?, ?, 'held', ?)")
		.run(fileId, printerId, printerName, tray, trayName, now());
	return getJob(Number(lastInsertRowid))!;
}

/** Only while it waits. False when it is gone or on its way. */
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
			`UPDATE jobs SET state = 'sending', dispatch = ?, sentAt = ?, note = NULL WHERE id = ? AND state = 'held' AND dispatch IS NOT ?
			 AND NOT EXISTS (SELECT 1 FROM jobs AS other WHERE other.printerId = jobs.printerId AND other.state = 'sending' AND other.sentAt > ?)`,
		)
		.run(dispatch, now(), id, dispatch, new Date(Date.now() - SETTLING).toISOString()).changes === 1;

/** Keep the refused dispatch until a new approval claims the job. The task may replay before it records the refusal. */
export const releaseJob = (id: number, dispatch: string, note: string) =>
	void database()
		.prepare("UPDATE jobs SET state = 'held', sentAt = NULL, note = ? WHERE id = ? AND dispatch = ? AND state = 'sending'")
		.run(note, id, dispatch);

export function setJob(id: number, dispatch: string, state: Exclude<JobState, "held" | "sending">, note: string | null = null): void {
	database()
		.prepare("UPDATE jobs SET state = ?, note = ?, endedAt = ? WHERE id = ? AND dispatch = ? AND state IN ('sending', 'printing')")
		.run(state, note, state === "printing" ? null : now(), id, dispatch);
}

/** A server preview and its one queue submission. The client never chooses a library file. */
type Prepared = { slice: string; backend: string; settings: string; fileId: number; sha256: string; request: string | null; job: number | null };
export const prepared = (id: string) => database().prepare("SELECT * FROM prepared WHERE slice = ?").get(id) as Prepared | undefined;
export function keepPrepared({ slice, backend, settings, fileId, sha256 }: Omit<Prepared, "request" | "job">): void {
	database().prepare("INSERT INTO prepared (slice, backend, settings, fileId, sha256) VALUES (?, ?, ?, ?, ?)").run(slice, backend, settings, fileId, sha256);
}
export function recordQueued(slice: string, job: number): void {
	database().prepare("UPDATE prepared SET job = ? WHERE slice = ?").run(job, slice);
}

/** For LAN, commit the job and the claim together. For Bambuddy, commit before the POST in case its reply is lost. */
export function claimPrepared(slice: string, request: string, local?: Parameters<typeof addJob>[0]): number | "claimed" | "duplicate" {
	const db = database();
	db.exec("BEGIN IMMEDIATE");
	try {
		const claim = db.prepare("UPDATE OR IGNORE prepared SET request = ? WHERE slice = ? AND request IS NULL").run(request, slice);
		const job = claim.changes && local ? addJob(local).id : undefined;
		if (job !== undefined) recordQueued(slice, job);
		db.exec("COMMIT");
		return job ?? (claim.changes ? "claimed" : "duplicate");
	} catch (error) {
		db.exec("ROLLBACK");
		throw error;
	}
}
