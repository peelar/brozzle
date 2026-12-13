import type { Board, BoardItem, Design } from "./api.ts";
import { api, type PrinterStatus, type QueueItem } from "./bambuddy.ts";
import { hasPrinter } from "./print-job.ts";
import { designOf } from "./designs.ts";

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
const ENDED: Record<string, BoardItem["state"]> = { completed: "completed", failed: "failed", cancelled: "cancelled", stopped: "cancelled", aborted: "cancelled" };

export async function board(designs: Design[]): Promise<Board> {
	if (!hasPrinter()) return { planned: [], printing: [], done: [] };
	const [queue, archives, printers] = await Promise.all([
		api<QueueItem[]>("/queue/"),
		api<Archive[]>("/archives/?limit=100"),
		api<{ id: number; name: string }[]>("/printers/"),
	]);
	const nameOf = (id: number | null) => printers.find((printer) => printer.id === id)?.name ?? null;

	const queued = async (item: QueueItem): Promise<BoardItem> => {
		const title = item.library_file_name ?? item.archive_name ?? `Queue item ${item.id}`;
		const status = item.status === "printing" && item.printer_id !== null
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
		return [{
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
		}];
	});
	return {
		planned: await Promise.all(queue.filter(({ status }) => status === "pending").map(queued)),
		printing: await Promise.all(queue.filter(({ status }) => status === "printing").map(queued)),
		done: ended.sort((a, b) => b.at.localeCompare(a.at)),
	};
}
