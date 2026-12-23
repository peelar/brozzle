// Tells the person what happens on the studio's own printers, as Bambu Handy would without LAN Only Mode: a push to
// every phone and browser that turned notifications on, and an event for the Mac app, which shows them itself.
import { EventEmitter } from "node:events";
import { type Notice, push } from "./push.ts";
import { errorCode, ranOut } from "./printers.ts";
import type { Status } from "./lan.ts";
import { onPrintEvent, type PrintEvent } from "./print-lifecycle.ts";

const heard = new EventEmitter().setMaxListeners(0);
/** For the Mac app, which follows `GET /api/notifications/stream`. */
export function onNotice(listener: (notice: Notice) => void): () => void {
	heard.on("notice", listener);
	return () => void heard.off("notice", listener);
}

/** To every device, or only to those `to` picks, such as for a test. The Mac app hears only what goes to every device. */
export function notify(notice: Notice, to?: Parameters<typeof push>[1]): Promise<number> {
	if (!to) heard.emit("notice", notice);
	return push(notice, to).catch((error) => {
		console.error("Notifications couldn't be sent:", (error as Error).message);
		return 0;
	});
}

/** A print sent from here is `brozzle-<dispatch>-<name>.gcode.3mf` on the printer. */
const named = ({ job }: Status) => job.name.replace(/^brozzle-\d+-/, "").replace(/(?:\.gcode)?\.3mf$/i, "") || "The print";
const RUNS = new Set(["RUNNING", "PAUSE", "PREPARE"]);

/** What to tell of a print event, if anything. Only what this process saw happen: not what it learns of after a restart. */
function noticeOf({ kind, printer, status, before }: PrintEvent): Notice | undefined {
	if (!before) return undefined;
	const job = named(RUNS.has(status.state) ? status : before);
	const about = { url: "/prints", tag: `printer-${printer.id}` };
	const wasRunning = RUNS.has(before.state);
	if (kind === "finished" && wasRunning) return { ...about, title: `${job} is done`, body: `${printer.name} finished printing. Come and get it.` };
	if (kind === "cancelled" && wasRunning) return { ...about, title: `${job} was cancelled`, body: `${printer.name} stopped printing.` };
	if (kind === "failed" && wasRunning)
		return {
			...about,
			title: `${job} failed`,
			body: `${printer.name} stopped${status.error ? ` with error ${errorCode(status.error)}` : ""}.`,
			urgent: true,
		};
	if (kind === "error" && ranOut(status))
		return { ...about, title: `${printer.name} ran out of filament`, body: `${job} is paused. Load a spool, then resume on the printer.`, urgent: true };
	if (kind === "error")
		return { ...about, title: `${printer.name} paused ${job}`, body: `It stopped with error ${errorCode(status.error)}. See its screen.`, urgent: true };
	return undefined;
}

/** Tells what happens to the prints from now on. What a printer did while it was out of reach shows when it is back. */
export const followPrinters = (): (() => void) =>
	onPrintEvent((event) => {
		const notice = noticeOf(event);
		if (notice) void notify(notice);
	});
