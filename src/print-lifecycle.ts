// Every print on the studio's own printers, wherever it was started, as one record, and what happens to it as events.
// The status the printers report is read here once: notifications, history, planned pauses, the print watcher and
// the board listen to these events and read these records instead of keeping their own copy of the printer's state.
// It only reads: nothing here sends a printer anything.
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PrintOutcome } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import type { Status } from "./lan.ts";
import { jobOf } from "./library.ts";
import { type Known, onPrintersChanged, ownPrinters, wasCancelled } from "./printers.ts";

export type Ending = "completed" | "failed" | "cancelled" | "unknown";
export type PrintRecord = {
	id: number;
	printerId: number;
	printerName: string;
	/** Which print the printer reports: its task id, name and start together. */
	print: string;
	name: string;
	/** The job of this studio that it is, when it is one. Null for a print started outside Brozzle. */
	jobId: number | null;
	/** The sliced file in the library, when the print came from one. */
	fileId: number | null;
	/** `#RRGGBB` of the spool it started from. Null when nobody knows. */
	color: string | null;
	state: "printing" | Ending;
	error: number;
	/** Percent, where it stopped. */
	progress: number | null;
	startedAt: string;
	endedAt: string | null;
	photo: string | null;
	result: PrintOutcome["result"] | null;
	note: string;
};

/**
 * What happened to a print. `before` is what the printer said last, when this process heard it say anything, so that
 * a listener can tell a change it saw from one it only learns of after a restart.
 */
export type PrintEvent = { print: PrintRecord; printer: Known; status: Status; before: Status | undefined } & (
	| { kind: "started" }
	/** The printer reports a new layer of the print. */
	| { kind: "layer"; layer: number }
	/** The print went on hold, by a person, a planned pause or an error. */
	| { kind: "paused" }
	/** The print is on hold with an error it didn't have a moment ago, such as a spool that ran out. */
	| { kind: "error" }
	| { kind: "finished" | "failed" | "cancelled" }
	/** The print ended without the printer saying how: it went idle, or showed another print, or ended unseen. */
	| { kind: "unknown" }
);

const BUSY = new Set(["RUNNING", "PAUSE", "PREPARE", "SLICING"]);
/** A printer may show a new print's state under the name of the one before for a moment, so a changed name renames it then. */
const SETTLING = 2 * 60_000;

let opened: DatabaseSync | undefined;
function database(): DatabaseSync {
	if (opened) return opened;
	mkdirSync(DATA_DIR, { recursive: true });
	const db = new DatabaseSync(join(DATA_DIR, "history.sqlite"), { timeout: 5_000 });
	db.exec(`
		PRAGMA journal_mode = WAL;
		CREATE TABLE IF NOT EXISTS records (id INTEGER PRIMARY KEY AUTOINCREMENT, printerId INTEGER NOT NULL, printerName TEXT NOT NULL, print TEXT NOT NULL, name TEXT NOT NULL, jobId INTEGER, fileId INTEGER, state TEXT NOT NULL, error INTEGER NOT NULL DEFAULT 0, progress INTEGER, startedAt TEXT NOT NULL, endedAt TEXT, photo TEXT, result TEXT, note TEXT NOT NULL DEFAULT '');
		CREATE INDEX IF NOT EXISTS open ON records (printerId) WHERE endedAt IS NULL;
	`);
	if (!db.prepare("SELECT 1 FROM pragma_table_info('records') WHERE name = 'color'").get()) db.exec("ALTER TABLE records ADD COLUMN color TEXT");
	return (opened = db);
}

export const getRecord = (id: number) => database().prepare("SELECT * FROM records WHERE id = ?").get(id) as PrintRecord | undefined;
export const endedRecords = () => database().prepare("SELECT * FROM records WHERE endedAt IS NOT NULL ORDER BY endedAt DESC LIMIT 200").all() as PrintRecord[];
/** The print a printer is on now, as far as its status said. */
export const currentPrint = (printerId: number) =>
	database().prepare("SELECT * FROM records WHERE printerId = ? AND endedAt IS NULL ORDER BY id DESC LIMIT 1").get(printerId) as PrintRecord | undefined;
export function notePhoto(id: number, photo: string): void {
	database().prepare("UPDATE records SET photo = ? WHERE id = ?").run(photo, id);
}
export function noteOutcome(id: number, outcome: PrintOutcome | null): void {
	database()
		.prepare("UPDATE records SET result = ?, note = ? WHERE id = ?")
		.run(outcome?.result ?? null, outcome?.note ?? "", id);
}

const printOf = ({ job, startedAt }: Status) => JSON.stringify([job.id, job.name, startedAt]);

/**
 * The file of the studio a print is of, by the id it was sent with, also when it was started again on the printer, and
 * the studio's job it is while that job is on its way or printing, with the color of the spool that job was sent for.
 */
function sourceOf({ job, trays }: Status): Pick<PrintRecord, "jobId" | "fileId" | "color"> {
	const dispatch = /^brozzle-(\d+)-/.exec(job.name)?.[1] ?? job.id;
	const found = /^\d+$/.test(dispatch) ? jobOf(dispatch) : undefined;
	const own = found && (found.state === "sending" || found.state === "printing") ? found : undefined;
	return { jobId: own?.id ?? null, fileId: found?.fileId ?? null, color: (own && trays.find(({ id }) => id === own.tray)?.color) ?? null };
}

const events = new EventEmitter().setMaxListeners(0);
export function onPrintEvent(listener: (event: PrintEvent) => void): () => void {
	events.on("event", listener);
	return () => void events.off("event", listener);
}

/** What each printer said last, and when this process saw each record begin. */
const last = new Map<number, Status>();
const begun = new Map<number, number>();

function start(printer: Known, status: Status): PrintRecord {
	const { jobId, fileId, color } = sourceOf(status);
	const { lastInsertRowid } = database()
		.prepare(
			"INSERT INTO records (printerId, printerName, print, name, jobId, fileId, color, state, progress, startedAt) VALUES (?, ?, ?, ?, ?, ?, ?, 'printing', ?, ?)",
		)
		.run(
			printer.id,
			printer.name,
			printOf(status),
			status.job.name || "A print",
			jobId,
			fileId,
			color,
			status.progress,
			new Date(status.startedAt ?? Date.now()).toISOString(),
		);
	begun.set(Number(lastInsertRowid), Date.now());
	return getRecord(Number(lastInsertRowid))!;
}

function end(record: PrintRecord, state: Ending, status: Status | undefined): PrintRecord | undefined {
	const ended = database()
		.prepare("UPDATE records SET state = ?, error = ?, progress = ?, endedAt = ? WHERE id = ? AND endedAt IS NULL")
		.run(state, status?.error ?? 0, status?.progress ?? record.progress, new Date().toISOString(), record.id).changes;
	return ended ? getRecord(record.id) : undefined;
}

const KIND = { completed: "finished", failed: "failed", cancelled: "cancelled", unknown: "unknown" } as const;
/** How a print that the printer no longer runs ended, from the status that says so. */
const endingOf = (status: Status): Ending =>
	status.state === "FINISH" ? "completed" : wasCancelled(status) ? "cancelled" : status.state === "FAILED" ? "failed" : "unknown";

/** Reads one printer's status: what it says about the print on it, against what it said before. */
function observe(printer: Known): void {
	const { status } = printer;
	if (!status) return;
	const before = last.get(printer.id);
	last.set(printer.id, status);
	const tell = (print: PrintRecord, change: Record<string, unknown> & { kind: PrintEvent["kind"] }) =>
		events.emit("event", { print, printer, status, before, ...change } as PrintEvent);
	const ended = (record: PrintRecord, state: Ending, at: Status | undefined) => {
		const print = end(record, state, at);
		if (print) tell(print, { kind: KIND[state] });
	};

	let open = currentPrint(printer.id);
	const isSame = open?.print === printOf(status);
	if (BUSY.has(status.state)) {
		if (open && !isSame) {
			if (Date.now() - (begun.get(open.id) ?? 0) < SETTLING) {
				const { jobId, fileId, color } = sourceOf(status);
				database()
					.prepare("UPDATE records SET print = ?, name = ?, jobId = ?, fileId = ?, color = ?, startedAt = ? WHERE id = ?")
					.run(
						printOf(status),
						status.job.name || open.name,
						jobId,
						fileId,
						color,
						new Date(status.startedAt ?? Date.parse(open.startedAt)).toISOString(),
						open.id,
					);
				open = getRecord(open.id)!;
			} else {
				// Its end went by unseen, while the studio wasn't listening.
				ended(open, "unknown", undefined);
				open = undefined;
			}
		}
		if (!open) {
			open = start(printer, status);
			tell(open, { kind: "started" });
		} else if (status.progress !== open.progress) {
			database().prepare("UPDATE records SET progress = ? WHERE id = ?").run(status.progress, open.id);
		}
		if (status.layer !== null && status.layer !== before?.layer) tell(open, { kind: "layer", layer: status.layer });
		if (status.state === "PAUSE" && before?.state !== "PAUSE") tell(open, { kind: "paused" });
		if (status.state === "PAUSE" && status.error !== 0 && (before?.state !== "PAUSE" || before.error !== status.error)) tell(open, { kind: "error" });
		return;
	}
	if (!open || !["FINISH", "FAILED", "IDLE"].includes(status.state)) return;
	if (!isSame || status.state === "IDLE") return ended(open, "unknown", isSame ? status : undefined);
	ended(open, endingOf(status), status);
}

onPrintersChanged(() => ownPrinters().forEach(observe));
