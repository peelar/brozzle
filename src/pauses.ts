// Pauses for a filament swap in a print that already runs, when a person asked for one. Once the print reaches the
// layer, the studio sends the printer the same pause command as pause_print, once, also across restarts. It never
// resumes or starts a print: resuming is the person's tap.
import type { Status } from "./lan.ts";
import { addPause, cancelPause, claimPause, endPause, gcodeOf, getFile, listJobs, listPauses, notePause } from "./library.ts";
import { notify } from "./notices.ts";
import { Refused } from "./portable.ts";
import { control, isIdle, type Known, onPrintersChanged, ownPrinter, ownPrinters } from "./printers.ts";
import { clockIn, zoneName } from "./clock.ts";
import { layersOf, type PauseAt, pauseLayer } from "./slicer.ts";

/** Names the print a printer is on, so that a pause meant for it never reaches the next one. */
export const printOf = ({ job }: Status) => JSON.stringify([job.id, job.name]);

/** The sliced file of a print the studio sent, which knows its layers. */
function fileOf(printerId: number, status: Status) {
	const job = listJobs().find((job) => job.printerId === printerId && job.dispatch === status.job.id && ["sending", "printing"].includes(job.state));
	return job ? getFile(job.fileId) : undefined;
}

/**
 * Minutes from now until the printer starts a layer: from the sliced file's estimate to that layer when it is known,
 * otherwise evenly over the layers the printer has left.
 */
export function minutesTo(status: Status, layer: number, minutes: number | null, total: number | null): number | null {
	const { minutesLeft, layer: now, layers } = status;
	if (minutesLeft === null) return null;
	if (minutes !== null && total !== null) return Math.max(0, minutes - (total - minutesLeft));
	if (now === null || !layers || layers <= now) return null;
	return Math.max(0, ((layer - now) * minutesLeft) / (layers - now));
}

/** Schedules a pause at a layer of the print that runs, or minutes from now turned into its layer. Clock times are in `zone`. */
export function schedulePause(printer: Known, at: PauseAt, zone?: string) {
	const { status } = printer;
	if ([at.layer, at.height_mm, at.after_minutes].filter((value) => value !== undefined).length !== 1)
		throw new Error("Give one of layer, height_mm, after_minutes or at");
	if (!status || printer.state !== "busy" || isIdle(status))
		throw new Error(`${printer.name} isn't printing. Slice the pause into a print that hasn't started (slice_model pauses).`);
	const now = status.layer ?? 0;
	const file = fileOf(printer.id, status);
	const total = file?.facts?.minutes ?? null;
	const layers = file?.facts && layersOf(gcodeOf(file.id).toString()).layers;
	let layer: number;
	if (layers) layer = pauseLayer(at, layers, total! - (status.minutesLeft ?? total!));
	else if (at.height_mm !== undefined) throw new Error("This print wasn't sent from here, so its layer heights aren't known. Give a layer or a time.");
	else if (at.layer !== undefined) layer = at.layer;
	else {
		// Without the file, the printer's time left is spread evenly over its layers left.
		const left = (status.layers ?? 0) - now;
		if (left <= 0 || !status.minutesLeft) throw new Error(`${printer.name} doesn't say how far it is. Give a layer.`);
		layer = now + Math.max(1, Math.ceil((at.after_minutes! * left) / status.minutesLeft));
	}
	if (status.layers && layer > status.layers) throw new Error(`The print has ${status.layers} layers, so it ends before then.`);
	if (layer <= now) throw new Error(`${printer.name} is on layer ${now} already. pause_print pauses it now.`);
	const planned = layers?.[layer - 1];
	const id = addPause({ printerId: printer.id, print: printOf(status), layer, height: planned?.height ?? null, minutes: planned?.minutes ?? null });
	const until = minutesTo(status, layer, planned?.minutes ?? null, total);
	return {
		pause_id: id,
		layer,
		...(planned && { height_mm: planned.height }),
		...(until !== null && { minutes_from_now: Math.round(until), clock: clockIn(until, zone), time_zone: zoneName(zone) }),
		estimate: layers ? "from the sliced file" : "rough: the printer's time left spread evenly over its layers",
		note: "It pauses as soon as the printer starts that layer, so the new colour begins within it.",
	};
}

/** The layer a printer is paused at for a filament swap: one sliced into its file, or one a person scheduled. */
export function swapLayer(printerId: number, status: Status | undefined): number | undefined {
	if (status?.state !== "PAUSE" || status.layer === null) return undefined;
	const { layer } = status;
	const isSliced = fileOf(printerId, status)?.facts?.pauses?.some((pause) => pause.layer === layer);
	const isScheduled = listPauses({ printerId, print: printOf(status) }).some(({ state, sentLayer }) => state === "sent" && sentLayer === layer);
	return isSliced || isScheduled ? layer : undefined;
}

/** The layer each printer was last seen paused at for a swap, so that each swap is told once. */
const swapping = new Map<number, number | undefined>();

function check(): void {
	const paused = new Set<number>();
	for (const pause of listPauses("waiting")) {
		const printer = ownPrinter(pause.printerId);
		if (!printer) {
			endPause(pause.id, "The printer was disconnected");
			continue;
		}
		const { status } = printer;
		if (!status) continue;
		if (isIdle(status) || printOf(status) !== pause.print) {
			endPause(pause.id, "The print ended before that layer");
			continue;
		}
		if (status.layer === null || status.layer < pause.layer) continue;
		// Claimed before the command, so that it goes out once.
		const isSent = status.state === "PAUSE" || paused.has(printer.id);
		if (!claimPause(pause.id, status.layer, isSent ? "It was paused already" : null) || isSent) continue;
		paused.add(printer.id);
		void control(printer.id, "pause").then(
			(answer) => answer?.ok || notePause(pause.id, answer ? `The printer refused: ${answer.reason}` : "The printer didn't confirm the pause"),
			() => notePause(pause.id, "The printer didn't get the pause"),
		);
	}
	for (const { id, name, status } of ownPrinters()) {
		if (!status) continue;
		const layer = swapLayer(id, status);
		// Someone has to come to the printer. A swap that was going on before a restart was told before it.
		if (layer !== undefined && swapping.has(id) && swapping.get(id) !== layer)
			void notify({
				title: `${name} waits for a filament swap`,
				body: `Paused before layer ${layer}. Load the new filament, then resume.`,
				url: "/prints",
				tag: `printer-${id}`,
				urgent: true,
			});
		swapping.set(id, layer);
	}
}
onPrintersChanged(check);

/** The Printing page's Cancel. */
export function cancelScheduledPause(input: unknown): object {
	const { pause } = (input ?? {}) as { pause?: unknown };
	if (typeof pause !== "number" || !cancelPause(pause)) throw new Refused("That pause isn't waiting any more.");
	return {};
}

/** The Printing page's Resume, a person's tap, only for a printer that waits for its filament swap. */
export async function resumeAfterSwap(input: unknown): Promise<object> {
	const { printer: id } = (input ?? {}) as { printer?: unknown };
	const printer = typeof id === "number" ? ownPrinter(id) : undefined;
	if (!printer || swapLayer(printer.id, printer.status) === undefined) throw new Refused("This printer isn't waiting for a filament swap.");
	const answer = await control(printer.id, "resume");
	if (!answer?.ok) throw new Refused(answer ? `${printer.name} refused: ${answer.reason}` : `${printer.name} didn't confirm it. Resume it on the printer.`);
	return {};
}
