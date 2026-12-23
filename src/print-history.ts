// Every print that ends on one of the studio's own printers, also those started in Bambu Studio, Handy or on the
// printer's screen, which Bambu's cloud would otherwise keep. The print lifecycle keeps each record; this adds one camera
// picture at the end, the owner's outcome, and how Done shows them. It sends a printer nothing.
import type { BoardItem, Design, PrintOutcome } from "./api.ts";
import { takePhoto } from "./camera.ts";
import { designOf } from "./design-name.ts";
import { Stale } from "./designs.ts";
import { getFile, slicedOf } from "./library.ts";
import { Refused } from "./portable.ts";
import { endedRecords, getRecord, noteOutcome, notePhoto, onPrintEvent, type PrintRecord } from "./print-lifecycle.ts";
import { errorCode } from "./printers.ts";

/** Keeps a camera picture of the plate with each print as it ends, from now on. Returns what stops it. */
export const keepHistory = () =>
	onPrintEvent(({ kind, print }) => {
		if (!["finished", "failed", "cancelled", "unknown"].includes(kind)) return;
		void takePhoto(print.printerId).then((photo) => photo && notePhoto(print.id, photo));
	});

/** Only the owner says how a print turned out. */
export function setOutcome(id: number, previous: PrintOutcome | null, outcome: PrintOutcome | null): void {
	const record = getRecord(id);
	if (!record?.endedAt) throw new Refused("Choose a finished print.");
	if ((previous?.result ?? null) !== record.result || (previous?.note ?? "") !== record.note)
		throw new Stale("Someone changed this outcome. Cancel and open it again.");
	noteOutcome(id, outcome);
}

const NOTES: Partial<Record<PrintRecord["state"], string>> = { cancelled: "Cancelled on the printer", unknown: "The printer didn't say how it ended" };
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
			...(file && slicedOf(file)),
			title,
			printer: record.printerName,
			state: record.state as Exclude<PrintRecord["state"], "printing">,
			note,
			minutes,
			grams: record.state === "completed" ? (file?.facts?.grams ?? null) : null,
			filament: file?.facts?.filamentType ?? null,
			color: record.color,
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
