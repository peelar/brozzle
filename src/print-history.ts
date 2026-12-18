// Every print that ends on one of the studio's own printers, also those started in Bambu Studio, Handy or on the
// printer's screen, which Bambu's cloud would otherwise keep. It reads the status the printers report and takes one
// camera picture at the end. It sends a printer nothing else.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { BoardItem, Design, PrintOutcome } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { takePhoto } from "./camera.ts";
import { designOf, Stale } from "./designs.ts";
import type { Status } from "./lan.ts";
import { getFile, jobOf } from "./library.ts";
import { Refused } from "./portable.ts";
import { errorCode, type Known, onPrintersChanged, ownPrinters, wasCancelled } from "./printers.ts";

type State = "printing" | "completed" | "failed" | "cancelled" | "unknown";
export type PrintRecord = {
	id: number;
	printerId: number;
	printerName: string;
	/** Which print the printer reports: its task id, name and start together. */
	print: string;
	name: string;
	/** The job of this studio that it is, when it is one. */
	jobId: number | null;
	/** The sliced file in the library, when the print came from one. */
	fileId: number | null;
	state: State;
	error: number;
	/** Percent, where it stopped. */
	progress: number | null;
	startedAt: string;
	endedAt: string | null;
	photo: string | null;
	result: PrintOutcome["result"] | null;
	note: string;
};

const BUSY = new Set(["RUNNING", "PAUSE", "PREPARE", "SLICING"]);
const ENDED = new Set(["FINISH", "FAILED", "IDLE"]);
/** A printer may show a new print's state under the name of the one before for a moment, so a changed name renames it then. */
const SETTLING = 2 * 60_000;
/** When this process saw each record begin. */
const begun = new Map<number, number>();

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
	return (opened = db);
}

export const getRecord = (id: number) => database().prepare("SELECT * FROM records WHERE id = ?").get(id) as PrintRecord | undefined;
export const endedRecords = () => database().prepare("SELECT * FROM records WHERE endedAt IS NOT NULL ORDER BY endedAt DESC LIMIT 200").all() as PrintRecord[];
const openRecord = (printerId: number) =>
	database().prepare("SELECT * FROM records WHERE printerId = ? AND endedAt IS NULL ORDER BY id DESC LIMIT 1").get(printerId) as PrintRecord | undefined;

const printOf = ({ job, startedAt }: Status) => JSON.stringify([job.id, job.name, startedAt]);

/**
 * The file of the studio a print is of, by the id it was sent with, also when it was started again on the printer, and
 * the studio's job it is while that job is on its way or printing.
 */
function sourceOf({ job }: Status): Pick<PrintRecord, "jobId" | "fileId"> {
	const dispatch = /^brozzle-(\d+)-/.exec(job.name)?.[1] ?? job.id;
	const found = /^\d+$/.test(dispatch) ? jobOf(dispatch) : undefined;
	return { jobId: found && (found.state === "sending" || found.state === "printing") ? found.id : null, fileId: found?.fileId ?? null };
}

function start(printer: Known, status: Status): void {
	const { jobId, fileId } = sourceOf(status);
	const { lastInsertRowid } = database()
		.prepare("INSERT INTO records (printerId, printerName, print, name, jobId, fileId, state, progress, startedAt) VALUES (?, ?, ?, ?, ?, ?, 'printing', ?, ?)")
		.run(
			printer.id,
			printer.name,
			printOf(status),
			status.job.name || "A print",
			jobId,
			fileId,
			status.progress,
			new Date(status.startedAt ?? Date.now()).toISOString(),
		);
	begun.set(Number(lastInsertRowid), Date.now());
}

function end(record: PrintRecord, state: State, status: Status | undefined): void {
	const ended = database()
		.prepare("UPDATE records SET state = ?, error = ?, progress = ?, endedAt = ? WHERE id = ? AND endedAt IS NULL")
		.run(state, status?.error ?? 0, status?.progress ?? record.progress, new Date().toISOString(), record.id).changes;
	if (!ended) return;
	void takePhoto(record.printerId).then((photo) => {
		if (photo) database().prepare("UPDATE records SET photo = ? WHERE id = ?").run(photo, record.id);
	});
}

/** Notes what one printer's status says about the print on it. */
function observe(printer: Known): void {
	const { status } = printer;
	if (!status) return;
	const open = openRecord(printer.id);
	const isSame = open?.print === printOf(status);
	if (BUSY.has(status.state)) {
		if (!open) return start(printer, status);
		if (isSame) {
			if (status.progress !== open.progress) database().prepare("UPDATE records SET progress = ? WHERE id = ?").run(status.progress, open.id);
			return;
		}
		if (Date.now() - (begun.get(open.id) ?? 0) < SETTLING) {
			const { jobId, fileId } = sourceOf(status);
			database()
				.prepare("UPDATE records SET print = ?, name = ?, jobId = ?, fileId = ?, startedAt = ? WHERE id = ?")
				.run(printOf(status), status.job.name || open.name, jobId, fileId, new Date(status.startedAt ?? Date.parse(open.startedAt)).toISOString(), open.id);
			return;
		}
		// Its end went by unseen, while the studio wasn't listening.
		end(open, "unknown", undefined);
		return start(printer, status);
	}
	if (!open || !ENDED.has(status.state)) return;
	if (!isSame || status.state === "IDLE") return end(open, "unknown", isSame ? status : undefined);
	end(open, status.state === "FINISH" ? "completed" : wasCancelled(status) ? "cancelled" : "failed", status);
}

/** Keeps the history from now on. Returns what stops it. */
export const keepHistory = () => onPrintersChanged(() => ownPrinters().forEach(observe));

/** Only the owner says how a print turned out. */
export function setOutcome(id: number, previous: PrintOutcome | null, outcome: PrintOutcome | null): void {
	const record = getRecord(id);
	if (!record?.endedAt) throw new Refused("Choose a finished print.");
	if ((previous?.result ?? null) !== record.result || (previous?.note ?? "") !== record.note)
		throw new Stale("Someone changed this outcome. Cancel and open it again.");
	database()
		.prepare("UPDATE records SET result = ?, note = ? WHERE id = ?")
		.run(outcome?.result ?? null, outcome?.note ?? "", id);
}

const NOTES: Partial<Record<State, string>> = { cancelled: "Cancelled on the printer", unknown: "The printer didn't say how it ended" };
/** What the printer said about how a print ended, unless it simply finished. */
export function reportOf(record: PrintRecord): string | null {
	const stopped = record.state !== "completed" && record.progress ? ` at ${record.progress}%` : "";
	if (record.state === "failed") return `Failed${stopped}${record.error ? ` with printer error ${errorCode(record.error)}` : ""}`;
	return NOTES[record.state] ? `${NOTES[record.state]}${stopped}` : null;
}

/** Done, as the board shows it: each ended print, with the studio's job where it was one. */
export function historyItems(designs: Design[]): BoardItem[] {
	return endedRecords().map((record) => {
		const file = record.fileId === null ? undefined : getFile(record.fileId);
		const title = file?.name ?? record.name;
		const note = reportOf(record);
		const minutes = Math.round((Date.parse(record.endedAt!) - Date.parse(record.startedAt)) / 60_000);
		return {
			id: record.jobId === null ? `record-${record.id}` : `queue-${record.jobId}`,
			title,
			printer: record.printerName,
			state: record.state as Exclude<State, "printing">,
			note,
			minutes,
			grams: record.state === "completed" ? (file?.facts?.grams ?? null) : null,
			filament: file?.facts?.filamentType ?? null,
			progress: null,
			picture: record.photo && `api/photos/${record.photo}`,
			at: record.endedAt!,
			design: designOf(title, designs),
			record: {
				id: record.id,
				startedAt: record.startedAt,
				outside: record.jobId === null,
				canReprint: !!file?.facts,
				outcome: record.result ? { result: record.result, note: record.note } : null,
			},
		};
	});
}
