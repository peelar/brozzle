import type { Board, BoardItem, Design, Printer } from "./api.ts";
import { api, printerState, type PrinterStatus, type QueueItem } from "./bambuddy.ts";
import { hasPrinter } from "./backend.ts";
import { designOf } from "./designs.ts";
import { SWAP } from "./lan-print.ts";
import { getFile, type Job, type LibraryFile, listJobs, listPauses } from "./library.ts";
import { minutesTo, printOf, swapLayer } from "./pauses.ts";
import { archiveKey } from "./print-job.ts";
import { historyItems } from "./print-history.ts";
import { cameraOf, hasOwnPrinters, type Known, ownPrinter, ownPrinters } from "./printers.ts";

type Archive = {
	id: number;
	printer_id: number | null;
	filename: string;
	print_name: string | null;
	status: string;
	started_at: string | null;
	completed_at: string | null;
	created_at: string;
	actual_time_seconds: number | null;
	print_time_seconds: number | null;
	filament_used_grams: number | null;
	filament_type: string | null;
	thumbnail_path: string | null;
	failure_reason: string | null;
};

const minutes = (seconds: number | null | undefined) => (seconds ? Math.round(seconds / 60) : null);
const ENDED: Record<string, BoardItem["state"]> = {
	completed: "completed",
	failed: "failed",
	cancelled: "cancelled",
	stopped: "cancelled",
	aborted: "cancelled",
};

/** Whether the printer stopped the print it is on. A problem stops it too, as on the Printing page's printer panel. */
const halted = ({ job, problem }: Pick<Printer, "job" | "problem">): Pick<BoardItem, "halted"> =>
	!job ? {} : problem ? { halted: "error" } : job.paused ? { halted: "paused" } : {};

/** What a print on the studio's own printer adds: a filament swap it waits for, and the swaps still ahead. */
function swaps({ id, status }: Known, file?: LibraryFile): Partial<BoardItem> {
	if (!status) return {};
	const at = (layer: number, minutes: number | null) => {
		const until = minutesTo(status, layer, minutes, file?.facts?.minutes ?? null);
		return until === null ? null : new Date(Date.now() + until * 60_000).toISOString();
	};
	const pauses = [
		// The printer reports a sliced pause's layer while it waits there, and goes on with that layer after.
		...(file?.facts?.pauses ?? []).filter(({ layer }) => layer > (status.layer ?? 0)).map(({ layer, minutes }) => ({ layer, at: at(layer, minutes) })),
		...listPauses({ printerId: id, print: printOf(status) })
			.filter(({ state }) => state === "waiting")
			.map(({ id, layer, minutes }) => ({ layer, at: at(layer, minutes), id })),
	].sort((a, b) => a.layer - b.layer);
	return {
		printerId: id,
		...(swapLayer(id, status) !== undefined && { halted: "swap", note: SWAP }),
		...(pauses.length && { pauses }),
	};
}

/** The print a printer is on that it didn't get from here, such as one started on its screen. Only its status tells of it. */
function outside(printer: Printer, designs: Design[]): BoardItem {
	const { job, problem } = printer;
	return {
		id: `printer-${printer.id}`,
		title: job?.name ?? "A print",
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

function ownBoard(designs: Design[]): Board {
	const item = (job: Job): BoardItem => {
		const file = getFile(job.fileId);
		const printer = job.state === "printing" ? ownPrinter(job.printerId) : undefined;
		const status = printer?.status;
		return {
			id: `queue-${job.id}`,
			title: file?.name ?? `Queue item ${job.id}`,
			printer: job.printerName,
			state: job.state === "sending" ? "printing" : job.state,
			note: job.state === "sending" ? "Waiting for the printer to start" : job.note,
			minutes: status?.minutesLeft ?? file?.facts?.minutes ?? null,
			grams: file?.facts?.grams ?? null,
			filament: file?.facts?.filamentType ?? null,
			progress: status?.progress ?? null,
			...(printer ? halted(printer) : {}),
			...(printer ? swaps(printer, file) : {}),
			...(printer && cameraOf(printer) && { camera: cameraOf(printer) }),
			picture: null,
			at: job.endedAt ?? job.createdAt,
			design: designOf(file?.name, designs),
		};
	};
	const jobs = listJobs();
	const isPrinting = ({ state }: Job) => state === "sending" || state === "printing";
	const printing = jobs.filter(isPrinting);
	const history = historyItems(designs);
	const recorded = new Set(history.map(({ id }) => id));
	return {
		planned: jobs.filter(({ state }) => state === "held").map(item),
		printing: [
			...printing.map(item),
			...ownPrinters()
				.filter(({ id, job }) => job && !printing.some(({ printerId }) => printerId === id))
				.map((printer) => ({ ...outside(printer, designs), ...swaps(printer), ...(cameraOf(printer) && { camera: cameraOf(printer) }) })),
		],
		// Jobs that ended before the history was kept, or without the printer showing them, have no record.
		done: [...history, ...jobs.filter((job) => job.state !== "held" && !isPrinting(job) && !recorded.has(`queue-${job.id}`)).map(item)].sort((a, b) =>
			b.at.localeCompare(a.at),
		),
	};
}

export async function board(designs: Design[]): Promise<Board> {
	if (hasOwnPrinters()) return ownBoard(designs);
	if (!hasPrinter()) return { planned: [], printing: [], done: [] };
	const [queue, archives, printers] = await Promise.all([
		api<QueueItem[]>("/queue/"),
		api<Archive[]>("/archives/?limit=100"),
		api<{ id: number; name: string; is_active: boolean }[]>("/printers/"),
	]);
	const nameOf = (id: number | null) => printers.find((printer) => printer.id === id)?.name ?? null;

	const queued = async (item: QueueItem): Promise<BoardItem> => {
		const title = item.library_file_name ?? item.archive_name ?? `Queue item ${item.id}`;
		const status =
			item.status === "printing" && item.printer_id !== null
				? await api<PrinterStatus>(`/printers/${item.printer_id}/status`).catch(() => undefined)
				: undefined;
		return {
			id: `queue-${item.id}`,
			title,
			printer: item.printer_name ?? item.target_model,
			state: item.status === "printing" ? "printing" : item.manual_start ? "held" : "queued",
			note: item.waiting_reason,
			minutes: status?.remaining_time ?? minutes(item.print_time_seconds),
			grams: item.filament_used_grams ?? null,
			filament: item.filament_type ?? null,
			progress: status?.progress ?? null,
			...(status?.state === "PAUSE" ? { halted: "paused" as const } : {}),
			picture: item.library_file_id ? `api/thumbnails/library/${item.library_file_id}` : item.archive_id ? `api/thumbnails/archive/${item.archive_id}` : null,
			at: item.created_at,
			design: designOf(title, designs),
		};
	};
	const ended = archives.flatMap((archive): BoardItem[] => {
		const state = ENDED[archive.status];
		if (!state) return [];
		return [
			{
				id: `archive-${archive.id}`,
				archive: archiveKey(archive.id),
				title: archive.print_name ?? archive.filename,
				printer: nameOf(archive.printer_id),
				state,
				note: archive.failure_reason,
				minutes: minutes(archive.actual_time_seconds ?? archive.print_time_seconds),
				grams: archive.filament_used_grams,
				filament: archive.filament_type,
				progress: null,
				picture: archive.thumbnail_path ? `api/thumbnails/archive/${archive.id}` : null,
				at: archive.completed_at ?? archive.started_at ?? archive.created_at,
				design: designOf(archive.filename, designs),
			},
		];
	});
	const printing = queue.filter(({ status }) => status === "printing");
	const others = await Promise.all(
		printers
			.filter(({ id, is_active }) => is_active && !printing.some(({ printer_id }) => printer_id === id))
			.map(async ({ id, name }): Promise<Printer> => {
				const status = await api<PrinterStatus>(`/printers/${id}/status`).catch(() => undefined);
				return { id, name, model: null, ...printerState(status) };
			}),
	);
	return {
		planned: await Promise.all(queue.filter(({ status }) => status === "pending").map(queued)),
		printing: [...(await Promise.all(printing.map(queued))), ...others.filter(({ job }) => job).map((printer) => outside(printer, designs))],
		done: ended.sort((a, b) => b.at.localeCompare(a.at)),
	};
}
