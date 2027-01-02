import { isIPv4 } from "node:net";
// The printers this studio works by itself, and their access codes. A code can do everything on its printer, also start
// a print.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Connection, Printer } from "./api.ts";
import { EXTERNAL } from "./colors.ts";
import { DATA_DIR } from "./auth.ts";
import { type Address, type Answer, type Command, type ControlResult, PrinterLink, readSerial, type StartCommand, type Status, type Trouble } from "./lan.ts";

const FILE = join(DATA_DIR, "printers.json");
/** Off for a studio that doesn't run on its users' network, such as a hosted one: it then never dials a printer. */
const onLan = process.env.LAN_PRINTERS !== "0";

/** By the start of the serial number, as in Bambu Studio. Printers with two nozzles aren't here: their files differ. */
const MODELS: Record<string, { model: string; short: string; hasPhotos?: true }> = {
	"00M": { model: "Bambu Lab X1 Carbon", short: "X1C" },
	"00W": { model: "Bambu Lab X1", short: "X1" },
	"03W": { model: "Bambu Lab X1E", short: "X1E" },
	"01S": { model: "Bambu Lab P1P", short: "P1P", hasPhotos: true },
	"01P": { model: "Bambu Lab P1S", short: "P1S", hasPhotos: true },
	"22E": { model: "Bambu Lab P2S", short: "P2S" },
	"039": { model: "Bambu Lab A1", short: "A1", hasPhotos: true },
	"030": { model: "Bambu Lab A1 mini", short: "A1 mini", hasPhotos: true },
	"26A": { model: "Bambu Lab A2L", short: "A2L" },
	"093": { model: "Bambu Lab H2S", short: "H2S" },
};
export const modelOf = (serial: string) => MODELS[serial.slice(0, 3)];

type Saved = Address & { id: number; name: string };
type Store = { next: number; printers: Saved[] };

function load(): Store {
	try {
		return JSON.parse(readFileSync(FILE, "utf8")) as Store;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { next: 1, printers: [] };
		// The parser quotes the file, and so the code, in its message.
		throw new Error(`${FILE} can't be read. Run npm run connect -- <email> again.`);
	}
}

function save(store: Store): void {
	mkdirSync(DATA_DIR, { recursive: true });
	writeFileSync(`${FILE}.tmp`, JSON.stringify(store), { mode: 0o600 });
	chmodSync(`${FILE}.tmp`, 0o600);
	renameSync(`${FILE}.tmp`, FILE);
}

type Open = { saved: Saved; link: PrinterLink };
let open = new Map<number, Open>();
const changed = new Set<() => void>();
export function onPrintersChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}
const tell = () => {
	for (const listener of changed) listener();
};
/** Waits until `read` gives something else than `before`, looking whenever a printer reports, or until the time is over. */
export function untilReported(read: () => string, before: string, milliseconds: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const look = () => {
			if (!signal.aborted && read() === before) return;
			stop();
		};
		const stop = () => {
			clearTimeout(timer);
			changed.delete(look);
			signal.removeEventListener("abort", stop);
			resolve();
		};
		const timer = setTimeout(stop, milliseconds);
		changed.add(look);
		signal.addEventListener("abort", stop);
		look();
	});
}

/** Reads the saved printers again, and connects to those that are new or changed. */
export function usePrinters(): void {
	const next = new Map<number, Open>();
	for (const saved of onLan ? load().printers : []) {
		const known = open.get(saved.id);
		const isSame = known && JSON.stringify(known.saved) === JSON.stringify(saved);
		next.set(saved.id, isSame ? known : { saved, link: new PrinterLink(saved, tell) });
	}
	for (const [id, { link }] of open) if (next.get(id)?.link !== link) link.close();
	open = next;
}
export const retryPrinters = () => open.forEach(({ link }) => link.trouble && link.retry());
export const readyPrinters = (milliseconds: number) => Promise.all([...open.values()].map(({ link }) => link.ready(milliseconds)));

export const hasOwnPrinters = () => open.size > 0;

const BUSY = new Set(["RUNNING", "PAUSE", "PREPARE", "SLICING"]);
export { isIdle } from "./lan.ts";
/** How a print says that a person cancelled it. */
const CANCELLED = new Set([0x0300400c, 0x0500400e]);
export const wasCancelled = ({ state, error }: Status) => state === "FAILED" && CANCELLED.has(error);
/** A spool ran out: error 8011 or 801A of an AMS (07), or of an AMS HT (12, 18). */
export const ranOut = ({ error }: Status) => [0x07, 0x12, 0x18].includes(error >>> 24) && [0x8011, 0x801a].includes(error & 0xffff);
/** As the printer's screen and Bambu's error list write it, for example 0300400C. */
export const errorCode = (error: number) => error.toString(16).padStart(8, "0").toUpperCase();
const PROBLEMS: Record<Trouble, string> = {
	offline: "It doesn't answer. Check that it is on, and that its address is still the same.",
	"access-code": "It refuses the access code. The code changes when someone renews it on the printer.",
	"wrong-printer": "Another device answers at its address. Connect it again with its new address.",
};
export const ENABLE_CONTROL = "Turn on LAN Only Mode, then Developer Mode";
const CLOSED = `The printer is blocking local commands. ${ENABLE_CONTROL} in its network settings.`;
const NO_CARD = "It has no memory card, which it needs for prints.";
const STOPPED = "It paused the print with an error. See its screen.";

/** What may be shown and told to the agent. Never an address, a serial number or a code. */
export type Known = Printer & { profile: string; hasPhotos: boolean; status: Status | undefined };

function describe({ saved: { id, name, serial }, link }: Open): Known {
	const { status, trouble } = link;
	const { model, short, hasPhotos = false } = modelOf(serial)!;
	const problem = trouble
		? PROBLEMS[trouble]
		: status?.isOpen === false
			? CLOSED
			: status?.hasCard === false
				? NO_CARD
				: status?.state === "PAUSE" && status.error
					? STOPPED
					: undefined;
	const state = !status ? "offline" : BUSY.has(status.state) ? "busy" : "ready";
	return {
		id,
		name,
		model: short,
		state,
		...(state === "busy"
			? { job: { name: status!.job.name || null, paused: status!.state === "PAUSE", progress: status!.progress, minutesLeft: status!.minutesLeft } }
			: {}),
		...(problem ? { problem } : {}),
		profile: `${model} ${status?.nozzle ?? "0.4"} nozzle`,
		hasPhotos,
		status,
	};
}
export const ownPrinters = (): Known[] => [...open.values()].map(describe);
export const ownPrinter = (id: number): Known | undefined => {
	const found = open.get(id);
	return found && describe(found);
};
/** Where the app shows a printer's camera live, for a printer whose camera the studio reads. */
export const cameraOf = ({ id, hasPhotos }: Known): string | undefined => (hasPhotos ? `api/printers/${id}/camera.jpg` : undefined);

/** For example `Bambu Lab P1S`, as it is written in a sliced file. */
export const modelOfPrinter = (id: number) => modelOf(open.get(id)?.saved.serial ?? "")?.model;

/** Where a studio kept its way to Bambuddy, which it no longer prints through. Only whether it is there is read. */
const BAMBUDDY = join(DATA_DIR, "bambuddy.json");
const BAMBUDDY_RETIRED =
	"Brozzle no longer prints through Bambuddy. Connect your printer to Brozzle directly over your local network, with its IP address and access code. Your designs, chats and print history stay.";

export function ownConnection(slicer: boolean): Connection {
	const printers = ownPrinters().map(({ id, name, model, state, job, problem, status }): Printer => {
		const amsSpools = status?.trays.filter(({ id }) => id !== EXTERNAL).length;
		return {
			...(status?.nozzle && { nozzle: status.nozzle }),
			...(amsSpools ? { amsSpools } : {}),
			id,
			name,
			model,
			state,
			...(job ? { job } : {}),
			...(problem ? { problem } : {}),
		};
	});
	if (!printers.length) return { step: "unconfigured", ...(existsSync(BAMBUDDY) && { problem: BAMBUDDY_RETIRED }), printers, slicer };
	const isReachable = printers.some(({ state }) => state !== "offline");
	return {
		step: isReachable ? "ready" : "unreachable",
		...(isReachable ? {} : { problem: printers.length > 1 ? "No printer answers." : `${printers[0]!.name} isn't connected.` }),
		printers,
		slicer,
	};
}

function linkOf(id: number): PrinterLink {
	const found = open.get(id);
	if (!found) throw new Error(`There is no printer ${id}`);
	return found.link;
}

/** The last picture of each camera, and the one on its way. */
const frames = new Map<number, { link: PrinterLink; at: number; frame: Promise<Buffer>; isTaking: boolean }>();
/**
 * One picture from a printer's camera. Everyone who looks shares the camera: the live view, the print watcher, the agent
 * and the photo at the end of a print get the picture taken in the last `fresh` milliseconds, or the one being taken,
 * so a camera that gives about one picture a second has one connection at a time.
 */
export function photo(id: number, fresh = 1_000): Promise<Buffer> {
	const link = linkOf(id);
	const known = frames.get(id);
	if (known?.link === link && (known.isTaking || Date.now() - known.at < fresh)) return known.frame;
	const taking = { link, at: Date.now(), frame: link.photo(), isTaking: true };
	frames.set(id, taking);
	taking.frame.then(
		() => Object.assign(taking, { at: Date.now(), isTaking: false }),
		() => frames.get(id) === taking && frames.delete(id),
	);
	return taking.frame;
}
/**
 * The one way features reach a printer. What it last said is in `ownPrinter`. Nothing here starts a print without
 * `sendFile` and `startPrint`, which only lan-print.ts calls, for a job a person approved on its card.
 */
export type PrinterPort = {
	testControl(): Promise<ControlResult>;
	/** What the printer says now, not what it last said. */
	status(): Promise<Status | undefined>;
	/** A picture from its camera, shared as `photo` shares it. */
	still(fresh?: number): Promise<Buffer>;
	pause(): Promise<Answer | undefined>;
	resume(): Promise<Answer | undefined>;
	/** What else may be asked of it without an approval, such as its light or speed. */
	control(command: Command): Promise<Answer | undefined>;
	sendFile(data: Buffer, name: string, signal: AbortSignal): Promise<void>;
	startPrint(command: StartCommand): Promise<Answer | undefined>;
};
const testing = new Set<number>();
export const testingControl = (id: number) => testing.has(id);

export function reach(id: number): PrinterPort {
	const link = linkOf(id);
	return {
		status: () => link.refresh(),
		async testControl() {
			if (testing.has(id)) return "busy";
			testing.add(id);
			try {
				return await link.testControl();
			} finally {
				testing.delete(id);
			}
		},
		still: (fresh) => photo(id, fresh),
		pause: () => link.control("pause"),
		resume: () => link.control("resume"),
		control: (command) => link.control(command),
		sendFile: (data, name, signal) => link.upload(data, name, signal),
		startPrint: (command) => link.start(command),
	};
}

export type Found = { serial: string; model: string };
export async function findPrinter(where: Pick<Address, "host" | "ports" | "ca">): Promise<Found> {
	const serial = await readSerial(where);
	const known = modelOf(serial);
	if (!known)
		throw new Error(
			`The printer ${serial} isn't a model the studio can slice for. It works with ${Object.values(MODELS)
				.map(({ short }) => short)
				.join(", ")}.`,
		);
	return { serial, model: known.short };
}

/** Connects once and saves the printer when that worked. Changes nothing on it. */
export async function addPrinter(address: Address, name: string): Promise<{ status: Status } | { problem: string }> {
	const link = new PrinterLink(address);
	try {
		const status = await link.ready(20_000);
		if (!status) return { problem: PROBLEMS[link.trouble ?? "offline"] };
		const store = load();
		// An id is never used again, so a job can't end up on another printer.
		const id = store.printers.find(({ serial }) => serial === address.serial)?.id ?? store.next;
		save({
			next: Math.max(store.next, id + 1),
			printers: [...store.printers.filter((printer) => printer.id !== id), { id, name, ...address }].sort((a, b) => a.id - b.id),
		});
		return { status };
	} finally {
		link.close();
	}
}
export const savedPrinters = () => load().printers.map(({ id, name, serial, host }) => ({ id, name, serial, model: modelOf(serial)!.short, host }));
export function forgetPrinter(id: number): void {
	const store = load();
	save({ ...store, printers: store.printers.filter((printer) => printer.id !== id) });
}
export const openProblems = ({ isOpen, hasCard }: Status) => [...(isOpen === false ? [CLOSED] : []), ...(hasCard ? [] : [NO_CARD])];

/** Accept only LAN addresses. The browser cannot choose ports, a trust root, serial number or printer id. */
export async function connectFromBrowser(input: unknown, address: (host: string) => Pick<Address, "host" | "ports" | "ca"> = (host) => ({ host })) {
	const { host, code, name } = (input as Record<string, unknown>) ?? {};
	if (!onLan) return { problem: "This studio doesn't run on your network, so it can't reach a printer there." };
	if (typeof host !== "string" || !isIPv4(host) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host))
		return { problem: "Enter the private IPv4 address shown on the printer." };
	if (typeof code !== "string" || !/^[a-zA-Z0-9]{8}$/.test(code)) return { problem: "Enter the eight letters or digits shown on the printer." };
	if (typeof name !== "string" || name.length > 48 || /[\p{C}]/u.test(name) || name.includes(code))
		return { problem: "Choose a short printer name without the access code." };
	const target = address(host);
	const found = await findPrinter(target).catch(() => undefined);
	if (!found) return { problem: "No supported Bambu printer answered. Check the address, power and LAN Only Mode." };
	const known = savedPrinters().find((printer) => printer.serial === found.serial);
	const label = name.trim() || known?.name || found.model;
	const result = await addPrinter({ ...target, serial: found.serial, code }, label);
	return "problem" in result ? result : { name: label };
}
