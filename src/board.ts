import type { Board, BoardItem, Design } from "./api.ts";
import { api, type PrinterStatus, type QueueItem } from "./bambuddy.ts";
import { hasPrinter } from "./backend.ts";
import { designOf } from "./designs.ts";
import { getFile, type Job, listJobs } from "./library.ts";
import { hasOwnPrinters, ownPrinter } from "./printers.ts";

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

/** The board of printers the studio works by itself. */
function ownBoard(designs: Design[]): Board {
	const item = (job: Job): BoardItem => {
		const file = getFile(job.fileId);
		const status = job.state === "printing" ? ownPrinter(job.printerId)?.status : undefined;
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
			picture: null,
			at: job.endedAt ?? job.createdAt,
			design: designOf(file?.name, designs),
		};
	};
	const jobs = listJobs();
	const isPrinting = ({ state }: Job) => state === "sending" || state === "printing";
	return {
		planned: jobs.filter(({ state }) => state === "held").map(item),
		printing: jobs.filter(isPrinting).map(item),
		done: jobs
			.filter((job) => job.state !== "held" && !isPrinting(job))
			.map(item)
			.sort((a, b) => b.at.localeCompare(a.at)),
	};
}

export async function board(designs: Design[]): Promise<Board> {
	if (hasOwnPrinters()) return ownBoard(designs);
	if (!hasPrinter()) return { planned: [], printing: [], done: [] };
	const [queue, archives, printers] = await Promise.all([
		api<QueueItem[]>("/queue/"),
		api<Archive[]>("/archives/?limit=100"),
		api<{ id: number; name: string }[]>("/printers/"),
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
	return {
		planned: await Promise.all(queue.filter(({ status }) => status === "pending").map(queued)),
		printing: await Promise.all(queue.filter(({ status }) => status === "printing").map(queued)),
		done: ended.sort((a, b) => b.at.localeCompare(a.at)),
	};
}
