import type { Board, BoardItem, Design, Printer } from "./api.ts";
import { designOf } from "./design-name.ts";
import { getFile, type Job, type LibraryFile, listJobs, listPauses, slicedOf } from "./library.ts";
import { minutesTo, plannedPause, printOf, waitingNote } from "./pauses.ts";
import { historyItems } from "./print-history.ts";
import { currentPrint, type PrintRecord } from "./print-lifecycle.ts";
import { cameraOf, hasOwnPrinters, type Known, ownPrinter, ownPrinters } from "./printers.ts";

/** Whether the printer stopped the print it is on. A problem stops it too, as on the Printing page's printer panel. */
const halted = ({ job, problem }: Pick<Printer, "job" | "problem">): Pick<BoardItem, "halted"> =>
	!job ? {} : problem ? { halted: "error" } : job.paused ? { halted: "paused" } : {};

/** What a print on the studio's own printer adds: a planned pause it waits at, and the ones still ahead. */
function planned({ id, status }: Known, file?: LibraryFile): Partial<BoardItem> {
	if (!status) return {};
	const at = (layer: number, minutes: number | null) => {
		const until = minutesTo(status, layer, minutes, file?.facts?.minutes ?? null);
		return until === null ? null : new Date(Date.now() + until * 60_000).toISOString();
	};
	const pauses = [
		// The printer reports a sliced pause's layer while it waits there, and goes on with that layer after.
		...(file?.facts?.pauses ?? [])
			.filter(({ layer }) => layer > (status.layer ?? 0))
			.map(({ layer, minutes, reason }) => ({ layer, at: at(layer, minutes), ...(reason ? { reason } : {}) })),
		...listPauses({ printerId: id, print: printOf(status) })
			.filter(({ state }) => state === "waiting")
			.map(({ id, layer, minutes, reason }) => ({ layer, at: at(layer, minutes), id, ...(reason ? { reason } : {}) })),
	].sort((a, b) => a.layer - b.layer);
	const waits = plannedPause(id, status);
	return {
		printerId: id,
		...(waits && { halted: "planned", note: waitingNote(waits.reason) }),
		...(pauses.length && { pauses }),
	};
}

/** The spool's color: of the one a print started from, or of what is loaded now for a job that waits. */
function colorOf({ id, state, printerId, tray }: Job): string | null {
	if (state === "held") return ownPrinter(printerId)?.status?.trays.find((spool) => spool.id === tray)?.color ?? null;
	const print = currentPrint(printerId);
	return print?.jobId === id ? print.color : null;
}

/** A running print without a job of this studio, such as one started on the printer's screen: its record and the printer's status. */
function outside(printer: Known, print: PrintRecord, designs: Design[]): BoardItem {
	const { job, problem } = printer;
	return {
		id: `printer-${printer.id}`,
		title: print.name,
		printer: printer.name,
		state: "printing",
		note: problem ?? "Started outside Brozzle",
		minutes: job?.minutesLeft ?? null,
		grams: null,
		filament: null,
		progress: job?.progress ?? null,
		...halted(printer),
		picture: null,
		at: new Date().toISOString(),
		design: designOf(job?.name, designs),
	};
}

/** Without a printer the studio has no queue, so the board is empty. */
export function board(designs: Design[]): Board {
	if (!hasOwnPrinters()) return { planned: [], printing: [], done: [] };
	const item = (job: Job): BoardItem => {
		const file = getFile(job.fileId);
		const printer = job.state === "printing" ? ownPrinter(job.printerId) : undefined;
		const status = printer?.status;
		return {
			id: `queue-${job.id}`,
			...(file && slicedOf(file)),
			title: file?.name ?? `Queue item ${job.id}`,
			printer: job.printerName,
			state: job.state === "sending" ? "printing" : job.state,
			note: job.state === "sending" ? "Waiting for the printer to start" : job.note,
			...(job.code && { code: job.code }),
			minutes: status?.minutesLeft ?? file?.facts?.minutes ?? null,
			grams: file?.facts?.grams ?? null,
			filament: file?.facts?.filamentType ?? null,
			color: colorOf(job),
			progress: status?.progress ?? null,
			...(printer ? halted(printer) : {}),
			...(printer ? planned(printer, file) : {}),
			...(printer && cameraOf(printer) && { camera: cameraOf(printer) }),
			picture: null,
			at: job.endedAt ?? job.createdAt,
			design: designOf(file?.name, designs),
		};
	};
	const jobs = listJobs();
	const history = historyItems(designs);
	const recorded = new Set(history.map(({ id }) => id));
	// The printer's word comes first: a print it ended is over, also in the moment before its job is settled.
	const isPrinting = ({ id, state, printerId }: Job) =>
		(state === "sending" || state === "printing") && (!recorded.has(`queue-${id}`) || currentPrint(printerId)?.jobId === id);
	const printing = jobs.filter(isPrinting);
	const running = new Set(printing.map(({ id }) => `queue-${id}`));
	return {
		planned: jobs.filter(({ state }) => state === "held").map(item),
		printing: [
			...printing.map(item),
			...ownPrinters().flatMap((printer) => {
				const print = currentPrint(printer.id);
				if (!print || !printer.job || printing.some(({ printerId }) => printerId === printer.id)) return [];
				return [{ ...outside(printer, print, designs), ...planned(printer), ...(cameraOf(printer) && { camera: cameraOf(printer) }) }];
			}),
		],
		// Jobs that ended before the history was kept, or without the printer showing them, have no record.
		done: [
			...history.filter(({ id }) => !running.has(id)),
			...jobs.filter((job) => job.state !== "held" && !isPrinting(job) && !recorded.has(`queue-${job.id}`)).map(item),
		].sort((a, b) => b.at.localeCompare(a.at)),
	};
}
