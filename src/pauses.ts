// Planned pauses: where a print stops for something a person does at the printer, such as loading another filament or
// putting a magnet in. One is sliced into the file, or scheduled in a print that already runs: once that print reaches
// the layer, the studio sends the printer its pause command, once, also across restarts. It never
// resumes or starts a print: resuming is the person's tap.
import type { Status } from "./lan.ts";
import { addPause, cancelPause, claimPause, endPause, gcodeOf, getFile, listJobs, listPauses, notePause } from "./library.ts";
import { notify } from "./notices.ts";
import { Refused } from "./portable.ts";
import { onPrintEvent } from "./print-lifecycle.ts";
import { isIdle, type Known, onPrintersChanged, ownPrinter, reach } from "./printers.ts";
import { clockIn, zoneName } from "./clock.ts";
import { layersOf, type PauseAt, pauseLayer, reasonOf } from "./slicer.ts";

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
	if (layer <= now) throw new Error(`${printer.name} is on layer ${now} already. pause_print without a layer or time pauses it now.`);
	const planned = layers?.[layer - 1];
	const reason = reasonOf(at.reason);
	const id = addPause({
		printerId: printer.id,
		print: printOf(status),
		layer,
		height: planned?.height ?? null,
		minutes: planned?.minutes ?? null,
		reason: reason ?? null,
	});
	const until = minutesTo(status, layer, planned?.minutes ?? null, total);
	return {
		pause_id: id,
		layer,
		...(reason ? { reason } : {}),
		...(planned && { height_mm: planned.height }),
		...(until !== null && { minutes_from_now: Math.round(until), clock: clockIn(until, zone), time_zone: zoneName(zone) }),
		estimate: layers ? "from the sliced file" : "rough: the printer's time left spread evenly over its layers",
		note: "It pauses as soon as the printer starts that layer, so the layer has begun when it stops. The printer then waits until the user resumes.",
	};
}

/** The planned pause a printer waits at, sliced into its file or scheduled while it ran, with what it is for when that was said. */
export function plannedPause(printerId: number, status: Status | undefined): { layer: number; reason?: string } | undefined {
	if (status?.state !== "PAUSE" || status.layer === null) return undefined;
	const { layer } = status;
	const sliced = fileOf(printerId, status)?.facts?.pauses?.find((pause) => pause.layer === layer);
	const scheduled = listPauses({ printerId, print: printOf(status) }).find(({ state, sentLayer }) => state === "sent" && sentLayer === layer);
	if (!sliced && !scheduled) return undefined;
	const reason = scheduled?.reason ?? sliced?.reason;
	return { layer, ...(reason ? { reason } : {}) };
}
/** What the page says while a printer waits at a planned pause. */
export const waitingNote = (reason?: string) => `Paused as planned. ${reason ? `${reason}, then Resume` : "Resume when you are ready"}`;

/** Sends the pause of a print that reached its layer, once, also across restarts. */
function pauseAt(printer: Known, status: Status): void {
	let isSent = status.state === "PAUSE";
	for (const pause of listPauses({ printerId: printer.id, print: printOf(status) })) {
		if (pause.state !== "waiting" || status.layer === null || status.layer < pause.layer) continue;
		// Claimed before the command, so that it goes out once.
		if (!claimPause(pause.id, status.layer, isSent ? "It was paused already" : null) || isSent) continue;
		isSent = true;
		void reach(printer.id)
			.pause()
			.then(
				(answer) => answer?.ok || notePause(pause.id, answer ? `The printer refused: ${answer.reason}` : "The printer didn't confirm the pause"),
				() => notePause(pause.id, "The printer didn't get the pause"),
			);
	}
}

/** A pause waiting for a print that is no longer on its printer won't be reached. */
function endPausesOf(printerId: number, unless?: string): void {
	for (const pause of listPauses("waiting"))
		if (pause.printerId === printerId && pause.print !== unless) endPause(pause.id, "The print ended before that layer");
}

onPrintEvent(({ kind, printer, status, before }) => {
	if (kind === "layer") pauseAt(printer, status);
	else if (kind === "started") endPausesOf(printer.id, printOf(status));
	else if (kind === "paused") {
		const planned = plannedPause(printer.id, status);
		// Someone has to come to the printer. A pause that was going on before a restart was told before it.
		if (planned && before)
			void notify({
				title: `${printer.name} paused as planned`,
				body: `${planned.reason ? `${planned.reason}, then resume` : "Resume when you are ready"}. It waits before layer ${planned.layer}.`,
				url: "/prints",
				tag: `printer-${printer.id}`,
				urgent: true,
			});
	} else if (kind !== "error") endPausesOf(printer.id);
});
onPrintersChanged(() => {
	for (const pause of listPauses("waiting")) if (!ownPrinter(pause.printerId)) endPause(pause.id, "The printer was disconnected");
});

/** The Printing page's Cancel. */
export function cancelScheduledPause(input: unknown): object {
	const { pause } = (input ?? {}) as { pause?: unknown };
	if (typeof pause !== "number" || !cancelPause(pause)) throw new Refused("That pause isn't waiting any more.");
	return {};
}

/** The Printing page's Resume, a person's tap, only for a printer that waits at a planned pause. */
export async function resumePlanned(input: unknown): Promise<object> {
	const { printer: id } = (input ?? {}) as { printer?: unknown };
	const printer = typeof id === "number" ? ownPrinter(id) : undefined;
	if (!printer || !plannedPause(printer.id, printer.status)) throw new Refused("This printer isn't waiting at a planned pause.");
	const answer = await reach(printer.id).resume();
	if (!answer?.ok) throw new Refused(answer ? `${printer.name} refused: ${answer.reason}` : `${printer.name} didn't confirm it. Resume it on the printer.`);
	return {};
}
