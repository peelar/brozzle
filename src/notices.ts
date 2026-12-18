// Tells the person what happens on the studio's own printers, as Bambu Handy would without LAN Only Mode: a push to
// every phone and browser that turned notifications on, and an event for the Mac app, which shows them itself.
import { EventEmitter } from "node:events";
import { type Notice, push } from "./push.ts";
import { errorCode, onPrintersChanged, ownPrinters, ranOut, wasCancelled } from "./printers.ts";
import type { Status } from "./lan.ts";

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

const RUNS = new Set(["RUNNING", "PAUSE", "PREPARE"]);
/** A print sent from here is `brozzle-<dispatch>-<name>.gcode.3mf` on the printer. */
const named = ({ job }: Status) => job.name.replace(/^brozzle-\d+-/, "").replace(/(?:\.gcode)?\.3mf$/i, "") || "The print";

/** What to tell when a printer goes from `before` to `now`, if anything. */
export function noticeOf(printer: { id: number; name: string }, before: Status, now: Status): Notice | undefined {
	const job = named(RUNS.has(now.state) ? now : before);
	const about = { url: "/prints", tag: `printer-${printer.id}` };
	if (RUNS.has(before.state) && now.state === "FINISH") return { ...about, title: `${job} is done`, body: `${printer.name} finished printing.` };
	if (RUNS.has(before.state) && wasCancelled(now)) return { ...about, title: `${job} was cancelled`, body: `${printer.name} stopped printing.` };
	if (RUNS.has(before.state) && now.state === "FAILED")
		return {
			...about,
			title: `${job} failed`,
			body: `${printer.name} stopped${now.error ? ` with error ${errorCode(now.error)}` : ""}.`,
			urgent: true,
		};
	const isNewStop = now.state === "PAUSE" && now.error !== 0 && (before.state !== "PAUSE" || before.error !== now.error);
	if (isNewStop && ranOut(now))
		return { ...about, title: `${printer.name} ran out of filament`, body: `${job} is paused. Load a spool, then resume on the printer.`, urgent: true };
	if (isNewStop)
		return { ...about, title: `${printer.name} paused ${job}`, body: `It stopped with error ${errorCode(now.error)}. See its screen.`, urgent: true };
	return undefined;
}

/** Tells every change of the printers from now on. What a printer did while it was out of reach shows when it is back. */
export function followPrinters(): () => void {
	const seen = new Map<number, Status>();
	const look = () => {
		for (const { id, name, status } of ownPrinters()) {
			if (!status) continue;
			const before = seen.get(id);
			seen.set(id, status);
			const notice = before && noticeOf({ id, name }, before, status);
			if (notice) void notify(notice);
		}
	};
	look();
	return onPrintersChanged(look);
}
