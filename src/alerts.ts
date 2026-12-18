// What the print watcher saw, and what a person does about it. Pausing is the person's: `pause` here sends the command,
// only for a tap on an alert that is still about the print on the printer. The watcher itself can't.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Alert } from "./api.ts";
import { DATA_DIR, writeSecret } from "./auth.ts";
import type { Status } from "./lan.ts";
import { notify } from "./notices.ts";
import { Refused } from "./portable.ts";
import { control, ownPrinter } from "./printers.ts";

export type Problem = Alert["problem"];
const FILE = join(DATA_DIR, "alerts.json");
const PICTURES = join(DATA_DIR, "alerts");
type Kept = Omit<Alert, "state"> & { state: Alert["state"] | "dismissed"; printerId: number; job: string; print: string };
/** `watching` is the setting, on unless the person turned it off. */
type Store = { watching?: boolean; alerts: Kept[] };

function load(): Store {
	try {
		return JSON.parse(readFileSync(FILE, "utf8")) as Store;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { alerts: [] };
	}
}
const changes = new EventEmitter().setMaxListeners(0);
function save(store: Store) {
	writeSecret(FILE, { ...store, alerts: store.alerts.slice(-50) });
	changes.emit("change");
}
export function onAlertsChanged(listener: () => void): () => void {
	changes.on("change", listener);
	return () => void changes.off("change", listener);
}

export const isWatching = () => load().watching !== false;
export const setWatching = (on: unknown) => {
	if (typeof on !== "boolean") throw new Refused("Say whether to watch prints.");
	save({ ...load(), watching: on });
};

/** The alerts that still need a look, newest first. */
export const openAlerts = (): Alert[] =>
	load()
		.alerts.flatMap(({ id, printer, job, problem, why, at, state }) => (state === "dismissed" ? [] : [{ id, printer, job, problem, why, at, state }]))
		.reverse();
export const alertPicture = (id: string) => (/^[a-f0-9-]{36}$/.test(id) ? readFileSync(join(PICTURES, `${id}.jpg`)) : undefined);

const SAW: Record<Problem, string> = {
	spaghetti: "spaghetti on the plate",
	detached: "a part that came loose",
	blob: "a blob on the nozzle",
};
const printOf = ({ job }: Status) => `${job.id}:${job.name}`;

/** Tells the person once about each problem of a print, whether they have looked at it already or not. */
export function raise({
	printer,
	name,
	status,
	problem,
	why,
	picture,
}: {
	printer: number;
	name: string;
	status: Status;
	problem: Problem;
	why: string;
	picture: Buffer;
}) {
	const store = load();
	const print = printOf(status);
	if (store.alerts.some((alert) => alert.printerId === printer && alert.print === print && alert.problem === problem)) return;
	const id = randomUUID();
	mkdirSync(PICTURES, { recursive: true });
	writeFileSync(join(PICTURES, `${id}.jpg`), picture, { mode: 0o600 });
	const job = status.job.name.replace(/^brozzle-\d+-/, "").replace(/(?:\.gcode)?\.3mf$/i, "") || "The print";
	save({
		...store,
		alerts: [...store.alerts, { id, printer: name, job, problem, why, at: new Date().toISOString(), state: "open", printerId: printer, print }],
	});
	void notify({
		title: `${name}: ${SAW[problem]}?`,
		body: `${why} Look before ${job} goes on. The print keeps running until you pause it.`,
		url: "/prints",
		tag: `alert-${id}`,
		alert: id,
		urgent: true,
	});
}

const pausing = new Set<string>();
/** A person's tap on Pause. Pauses only the print the alert is about, once. */
export async function pause(id: unknown): Promise<void> {
	const alert = load().alerts.find((known) => known.id === id && known.state !== "dismissed");
	if (!alert) throw new Refused("This alert is gone.");
	if (alert.state === "paused" || pausing.has(alert.id)) return;
	const status = ownPrinter(alert.printerId)?.status;
	if (!status || printOf(status) !== alert.print || !["RUNNING", "PAUSE"].includes(status.state))
		throw new Refused(`${alert.printer} isn't on that print any more, so nothing was paused.`);
	pausing.add(alert.id);
	try {
		if (status.state === "RUNNING") {
			const answer = await control(alert.printerId, "pause");
			if (!answer) throw new Refused(`${alert.printer} didn't confirm the pause. Look at the printer.`);
			if (!answer.ok) throw new Refused(`${alert.printer} refused to pause: ${answer.reason}`);
		}
		const store = load();
		save({ ...store, alerts: store.alerts.map((known) => (known.id === alert.id ? { ...known, state: "paused" } : known)) });
	} finally {
		pausing.delete(alert.id);
	}
}

/** "Looks fine", or done with a paused one. The same problem of the same print isn't raised again. */
export function dismiss(id: unknown): void {
	const store = load();
	if (!store.alerts.some((known) => known.id === id)) throw new Refused("This alert is gone.");
	save({ ...store, alerts: store.alerts.map((known) => (known.id === id ? { ...known, state: "dismissed" } : known)) });
}
