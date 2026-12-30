// Talks to one Bambu Lab printer on the local network: MQTT for its state and commands, FTPS for files, and the camera
// of the P1 and A1. The access code allows all of it.
import { EXTERNAL } from "./colors.ts";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { connect as connectTls, type ConnectionOptions, type PeerCertificate } from "node:tls";
import { Client as Ftp, FTPError } from "basic-ftp";
import { connect as connectMqtt, type IClientOptions, type MqttClient } from "mqtt";

/** The authorities Bambu Lab signs its printers' certificates with, as published with Bambu Studio. */
const BAMBU_CA = readFileSync(new URL("./bambu-ca.pem", import.meta.url), "utf8");
const USER = "bblp";

export type Address = {
	host: string;
	/** Also the name in the printer's certificate. */
	serial: string;
	code: string;
	/** For a forwarded or simulated printer. */
	ports?: { mqtt?: number; ftp?: number; camera?: number };
	/** PEM of the authority that signed its certificate, instead of Bambu Lab's. */
	ca?: string;
};

/** Refuses any device but the printer with this serial number, so the access code never goes to another one. */
const identity = ({ serial, ca = BAMBU_CA }: Pick<Address, "serial" | "ca">): ConnectionOptions => ({
	ca,
	servername: serial,
	minVersion: "TLSv1.2",
	checkServerIdentity: (_host: string, { subject }: PeerCertificate) => (subject?.CN === serial ? undefined : new WrongPrinter()),
});
class WrongPrinter extends Error {
	constructor() {
		super("Another device answers at this address");
	}
}

/** The serial number in the certificate of the printer at an address. Sends nothing but the TLS handshake. */
export function readSerial({ host, ports, ca = BAMBU_CA }: Pick<Address, "host" | "ports" | "ca">): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = connectTls({ host, port: ports?.mqtt ?? 8883, ca, checkServerIdentity: () => undefined, timeout: 8_000 }, () => {
			const { CN } = socket.getPeerCertificate().subject;
			socket.destroy();
			if (typeof CN === "string" && /^[0-9A-Z]{10,20}$/.test(CN)) resolve(CN);
			else reject(new Error("This device has no Bambu Lab serial number"));
		});
		socket.once("timeout", () => socket.destroy(new Error("The printer doesn't answer")));
		socket.once("error", reject);
	});
}

export type Tray = {
	/** Its number in a print command: four per AMS, or 254 for the spool holder outside. */
	id: number;
	/** For example `AMS A2`. */
	name: string;
	/** For example `PLA`, and Bambu's id of the filament. Null when the printer doesn't know what is loaded. */
	type: string | null;
	filamentId: string | null;
	/** `#RRGGBB` */
	color: string | null;
};

export type Status = {
	state: string;
	progress: number | null;
	minutesLeft: number | null;
	layer: number | null;
	layers: number | null;
	job: { id: string; name: string };
	trays: Tray[];
	nozzle: string | null;
	hasCard: boolean;
	/** False when the printer says it only takes commands from Bambu Lab's own software. Null when it doesn't say. */
	isOpen: boolean | null;
	error: number;
	/** When the printer says its print began, in milliseconds. Null when it doesn't say. */
	startedAt: number | null;
};

const IDLE = new Set(["IDLE", "FINISH", "FAILED"]);
export const isIdle = ({ state }: Status) => IDLE.has(state);

type Report = Record<string, any>;

// HMS 0500050000010007 means MQTT command verification failed, even on printers without the fun flag.
const verificationFailed = (report: Report) =>
	Array.isArray(report.hms) && report.hms.some((alert) => Number(alert?.attr) === 0x05000500 && Number(alert?.code) === 0x00010007);

/** The full report has these. A change that arrives alone doesn't. */
const isFull = (report: Report) => ["gcode_state", "subtask_id", "mc_percent"].every((key) => key in report) && ("home_flag" in report || "sdcard" in report);

/** Trays and AMS units report changes one by one too. One that has only its number is empty. */
function mergeList(before: Report[] = [], changes: Report[]): Report[] {
	const merged = new Map(before.map((item) => [String(item.id), item]));
	for (const change of changes) {
		const id = String(change.id);
		const known = merged.get(id);
		if (Object.keys(change).length === 1) merged.set(id, change);
		else merged.set(id, { ...known, ...change, ...(change.tray ? { tray: mergeList(known?.tray, change.tray) } : {}) });
	}
	return [...merged.values()];
}

function trayOf(id: number, name: string, tray: Report): Tray {
	const color = /^[0-9A-F]{6}/i.exec(tray.tray_color ?? "")?.[0];
	return { id, name, type: tray.tray_type || null, filamentId: tray.tray_info_idx || null, color: tray.tray_type && color ? `#${color.toUpperCase()}` : null };
}

export function readStatus(report: Report): Status {
	const number = (value: unknown) => (value === undefined || value === null || value === "" ? null : Number(value));
	const units = ((report.ams?.ams ?? []) as Report[]).flatMap((unit) => {
		const ams = Number(unit.id);
		const isSingle = ams >= 128;
		const letter = String.fromCharCode(65 + (isSingle ? ams - 128 : ams));
		return ((unit.tray ?? []) as Report[]).map((tray) =>
			isSingle ? trayOf(ams, `AMS HT ${letter}`, tray) : trayOf(ams * 4 + Number(tray.id), `AMS ${letter}${Number(tray.id) + 1}`, tray),
		);
	});
	const outside = Array.isArray(report.vir_slot) ? report.vir_slot[0] : report.vt_tray;
	const fun = typeof report.fun === "string" ? BigInt(`0x${report.fun}`) : undefined;
	return {
		state: String(report.gcode_state ?? "UNKNOWN").toUpperCase(),
		progress: number(report.mc_percent),
		minutesLeft: number(report.mc_remaining_time),
		layer: number(report.layer_num),
		layers: number(report.total_layer_num),
		// A print started on the printer may have only its file.
		job: { id: String(report.subtask_id ?? ""), name: String(report.subtask_name || String(report.gcode_file ?? "").replace(/^.*\//, "")) },
		trays: [...units.filter(({ type }) => type), ...(outside ? [trayOf(EXTERNAL, "Spool holder", outside)] : [])],
		nozzle: report.nozzle_diameter ? String(report.nozzle_diameter) : null,
		hasCard: !("sdcard" in report) || !/^(?:false|no_sdcard|0)$/i.test(String(report.sdcard)),
		isOpen: verificationFailed(report) ? false : fun === undefined ? null : (fun & 0x20000000n) === 0n,
		error: Number(report.print_error ?? 0),
		startedAt: Number(report.gcode_start_time) > 0 ? Number(report.gcode_start_time) * 1000 : null,
	};
}

/** Whether the printer turned a command down because it takes none from the local network. */
export const isControlRefused = ({ reason }: { reason: string }) => /mqtt.*verif|^verify failed$/i.test(reason);

export type Trouble = "offline" | "access-code" | "wrong-printer";
export type Answer = { ok: true } | { ok: false; reason: string; code?: number };
export function readAnswer({ print, system }: Report, command: string, id: string): Answer | undefined {
	const answer = print ?? system;
	if (answer?.command !== command) return undefined;
	const sequence = answer.sequence_id;
	if (sequence !== id && !(typeof sequence === "number" && String(sequence) === id)) return undefined;
	const { result, err_code } = answer;
	if (typeof result === "string" && /^(?:success|ok)$/i.test(result)) return { ok: true };
	// Some firmware gives only err_code. Zero without a result doesn't confirm that the command worked.
	const code = typeof err_code === "number" || typeof err_code === "string" ? Number(err_code) : 0;
	const hasCode = Number.isInteger(code) && code !== 0 && code >= -0x80000000 && code <= 0xffffffff;
	if (!hasCode && (typeof result !== "string" || !result)) return undefined;
	const reason = String(answer.reason || (hasCode ? `Printer error ${(code >>> 0).toString(16).padStart(8, "0").toUpperCase()}` : result)).slice(0, 200);
	return { ok: false, reason, ...(hasCode && { code }) };
}

export type ControlResult = "accepted" | "blocked" | "unknown" | "busy" | "unavailable";

/** A control check writes back only the single external spool the printer just described. Never send a reset. */
export function controlCheck({ vt_tray, vir_slot }: Report) {
	if (vir_slot != null || (Array.isArray(vt_tray) && vt_tray.length !== 1)) return;
	const tray = Array.isArray(vt_tray) ? vt_tray[0] : vt_tray;
	if (!tray || (tray.id !== EXTERNAL && tray.id !== String(EXTERNAL))) return;
	const { tray_info_idx, tray_type, tray_sub_brands, tray_color, nozzle_temp_min, nozzle_temp_max, setting_id } = tray;
	if (typeof tray_info_idx !== "string" || !tray_info_idx.trim() || typeof tray_type !== "string" || !tray_type.trim()) return;
	if (tray_sub_brands !== undefined && typeof tray_sub_brands !== "string") return;
	if (typeof tray_color !== "string" || !/^[0-9a-f]{8}$/i.test(tray_color) || tray_color === "00000000") return;
	if (setting_id !== undefined && typeof setting_id !== "string") return;
	const temperature = (value: unknown) => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)) ? Number(value) : NaN);
	const min = temperature(nozzle_temp_min);
	const max = temperature(nozzle_temp_max);
	if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min <= 0 || max < min) return;
	return {
		command: "ams_filament_setting",
		ams_id: 255,
		tray_id: 0,
		slot_id: 0,
		tray_info_idx,
		tray_type,
		...(tray_sub_brands !== undefined && { tray_sub_brands }),
		tray_color,
		nozzle_temp_min: min,
		nozzle_temp_max: max,
		...(setting_id && { setting_id }),
	};
}

/** `trays` has the spool for each filament of the file, in the order its G-code numbers them. */
export type StartCommand = { file: string; jobId: string; trays: number[] };

const COMMANDS = {
	pause: { print: { command: "pause", param: "" } },
	resume: { print: { command: "resume", param: "" } },
	stop: { print: { command: "stop", param: "" } },
	"light on": {
		system: { command: "ledctrl", led_node: "chamber_light", led_mode: "on", led_on_time: 500, led_off_time: 500, loop_times: 1, interval_time: 1000 },
	},
	"light off": {
		system: { command: "ledctrl", led_node: "chamber_light", led_mode: "off", led_on_time: 500, led_off_time: 500, loop_times: 1, interval_time: 1000 },
	},
	"speed silent": { print: { command: "print_speed", param: "1" } },
	"speed standard": { print: { command: "print_speed", param: "2" } },
	"speed sport": { print: { command: "print_speed", param: "3" } },
	"speed ludicrous": { print: { command: "print_speed", param: "4" } },
} as const;
/** What can be asked of a printer without an approval. None of it starts a print. */
export type Command = keyof typeof COMMANDS;

const ANSWER_MS = 10_000;

export class PrinterLink {
	#address: Address;
	#mqtt: MqttClient;
	#report: Report | undefined;
	#trouble: Trouble = "offline";
	#onChange: () => void;
	#waiting = new Set<(message: Report) => void>();
	#sequence = 0;
	/** Between two attempts to connect. */
	#isResting = false;

	constructor(address: Address, onChange: () => void = () => undefined) {
		this.#address = address;
		this.#onChange = onChange;
		this.#mqtt = connectMqtt({
			...identity(address),
			protocol: "mqtts",
			host: address.host,
			port: address.ports?.mqtt ?? 8883,
			username: USER,
			password: address.code,
			clientId: `brozzle-${randomBytes(6).toString("hex")}`,
			reconnectPeriod: 10_000,
			connectTimeout: 10_000,
			keepalive: 30,
			// A command is sent now or not at all. Nothing may wait for a reconnection and start a print later.
			queueQoSZero: false,
			resubscribe: false,
		} as IClientOptions);
		this.#mqtt.on("connect", () => {
			this.#mqtt.subscribe(`device/${address.serial}/report`, (error) => {
				if (!error) this.#ask();
			});
		});
		this.#mqtt.on("message", (_topic, payload) => this.#read(payload));
		this.#mqtt.on("error", (error) => {
			const code = (error as { code?: unknown }).code;
			this.#lose(
				error instanceof WrongPrinter || /certificate|self.signed/i.test(error.message)
					? "wrong-printer"
					: code === 4 || code === 5
						? "access-code"
						: "offline",
			);
		});
		// Keeps the reason an error gave before the socket closed.
		this.#mqtt.on("close", () => {
			this.#isResting = true;
			this.#lose(this.#report ? "offline" : this.#trouble);
		});
		this.#mqtt.on("reconnect", () => (this.#isResting = false));
	}

	#lose(trouble: Trouble) {
		const isNew = this.#report !== undefined || trouble !== this.#trouble;
		this.#report = undefined;
		this.#trouble = trouble;
		if (isNew) this.#onChange();
	}

	#ask() {
		this.#send({ pushing: { command: "pushall", version: 1, push_target: 1 } });
	}

	#send(message: Record<string, object>): string {
		if (!this.#mqtt.connected) throw new Error("The printer isn't connected");
		const id = String(++this.#sequence);
		const [[group, content]] = Object.entries(message) as [[string, object]];
		this.#mqtt.publish(`device/${this.#address.serial}/request`, JSON.stringify({ [group]: { sequence_id: id, ...content } }), { qos: 0 }, (error) => {
			// A publish failure is not proof that the printer never got the command.
			if (error && "command" in content && content.command === "project_file" && "subtask_id" in content)
				console.error("Print start publish failed", { dispatch: content.subtask_id, error: error.name });
		});
		return id;
	}

	#read(payload: Buffer) {
		let message: Report;
		try {
			message = JSON.parse(payload.toString());
		} catch {
			return;
		}
		for (const listen of this.#waiting) listen(message);
		const { print } = message;
		if (print?.command !== "push_status") return;
		if (isFull(print)) this.#report = print;
		// A change says nothing until the whole is known.
		else if (!this.#report) return;
		else {
			const { ams, ...rest } = print;
			this.#report = {
				...this.#report,
				...rest,
				...(ams ? { ams: { ...this.#report.ams, ...ams, ams: mergeList(this.#report.ams?.ams, ams.ams ?? []) } } : {}),
			};
		}
		this.#onChange();
	}

	#wait<T>(read: (message: Report) => T | undefined, milliseconds: number): Promise<T | undefined> {
		return new Promise((resolve) => {
			const end = (found?: T) => {
				clearTimeout(timer);
				this.#waiting.delete(listen);
				resolve(found);
			};
			const listen = (message: Report) => {
				const found = read(message);
				if (found !== undefined) end(found);
			};
			const timer = setTimeout(end, milliseconds);
			this.#waiting.add(listen);
		});
	}

	/** What the printer last said. Undefined while it isn't connected. */
	get status(): Status | undefined {
		return this.#report && readStatus(this.#report);
	}

	get trouble(): Trouble | undefined {
		return this.#report ? undefined : this.#trouble;
	}

	async refresh(): Promise<Status | undefined> {
		if (!this.#mqtt.connected) return undefined;
		const answer = this.#wait((message) => (message.print?.command === "push_status" && isFull(message.print) ? true : undefined), ANSWER_MS);
		this.#ask();
		return (await answer) ? this.status : undefined;
	}

	/** Waits for the first full report, or for why there is none. */
	async ready(milliseconds: number): Promise<Status | undefined> {
		for (const end = Date.now() + milliseconds; Date.now() < end;) {
			if (this.#report || this.#trouble !== "offline") break;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		return this.status;
	}

	#answerTo(command: string, id: string): Promise<Answer | undefined> {
		return this.#wait((message) => readAnswer(message, command, id), ANSWER_MS);
	}

	async testControl(): Promise<ControlResult> {
		const status = await this.refresh();
		if (!status || !this.#report) return "unknown";
		if (!isIdle(status)) return "busy";
		if (status.isOpen === false) return "blocked";
		const print = controlCheck(this.#report);
		if (!print) return "unavailable";
		const id = this.#send({ print });
		const result = await this.#wait<ControlResult>((message) => {
			if (message.print?.command === "push_status" && verificationFailed(message.print)) return "blocked";
			const answer = readAnswer(message, print.command, id);
			if (answer?.ok) return "accepted";
			if (answer && isControlRefused(answer)) return "blocked";
			// Some firmware answers without a verdict and reports the authorization failure separately.
			return undefined;
		}, ANSWER_MS);
		return result ?? "unknown";
	}

	/** Undefined when the printer didn't answer. */
	control(command: Command): Promise<Answer | undefined> {
		const message = COMMANDS[command];
		const [content] = Object.values(message) as { command: string }[];
		return this.#answerTo(content!.command, this.#send(message));
	}

	/**
	 * Starts a print of a file on the printer. Sends the command once, and never again by itself. Undefined when no
	 * answer came: the print may have started then.
	 */
	start({ file, jobId, trays }: StartCommand): Promise<Answer | undefined> {
		const slot = (tray: number) => {
			if (tray === EXTERNAL) return { ams_id: 255, slot_id: 0 };
			return tray >= 128 ? { ams_id: tray, slot_id: 0 } : { ams_id: Math.floor(tray / 4), slot_id: tray % 4 };
		};
		const id = this.#send({
			print: {
				command: "project_file",
				param: "Metadata/plate_1.gcode",
				url: `ftp://${file}`,
				file,
				md5: "",
				bed_type: "auto",
				timelapse: false,
				bed_leveling: false,
				auto_bed_leveling: 2,
				flow_cali: false,
				extrude_cali_flag: 2,
				extrude_cali_manual_mode: 0,
				nozzle_offset_cali: 0,
				vibration_cali: !this.#address.serial.startsWith("22E"),
				layer_inspect: false,
				use_ams: trays.some((tray) => tray !== EXTERNAL),
				ams_mapping: trays.map((tray) => (tray === EXTERNAL ? -1 : tray)),
				ams_mapping2: trays.map(slot),
				subtask_name: file.replace(/\.gcode\.3mf$/, ""),
				profile_id: "0",
				project_id: jobId,
				subtask_id: jobId,
				task_id: jobId,
			},
		});
		return this.#answerTo("project_file", id);
	}

	/** Puts a file on the printer's card. Starts nothing. */
	async upload(data: Buffer, name: string, signal?: AbortSignal): Promise<void> {
		const size = data.length;
		const ftp = new Ftp(60_000);
		const stop = () => ftp.close();
		signal?.addEventListener("abort", stop);
		try {
			// The printers resume the session on the data connection, which needs TLS 1.2.
			await ftp.access({
				host: this.#address.host,
				port: this.#address.ports?.ftp ?? 990,
				user: USER,
				password: this.#address.code,
				secure: "implicit",
				secureOptions: { ...identity(this.#address), maxVersion: "TLSv1.2" },
			});
			await ftp.uploadFrom(Readable.from(data), name);
			const arrived = await ftp.size(name).catch((error) => {
				if (error instanceof FTPError) return size; // It doesn't tell.
				throw error;
			});
			if (arrived !== size) throw new Error(`Only ${arrived} of ${size} bytes arrived on the printer`);
		} finally {
			signal?.removeEventListener("abort", stop);
			ftp.close();
		}
	}

	/** One picture from the camera of a P1 or A1. The other models stream video instead. */
	photo(): Promise<Buffer> {
		const { host, code, ports } = this.#address;
		return new Promise((resolve, reject) => {
			const socket = connectTls({ ...identity(this.#address), host, port: ports?.camera ?? 6000 }, () => {
				const hello = Buffer.alloc(80);
				hello.writeUInt32LE(0x40, 0);
				hello.writeUInt32LE(0x3000, 4);
				hello.write(USER, 16, 32, "ascii");
				hello.write(code, 48, 32, "ascii");
				socket.write(hello);
			});
			const timer = setTimeout(() => socket.destroy(new Error("The camera doesn't answer")), 15_000);
			let data = Buffer.alloc(0);
			socket.on("data", (chunk: Buffer) => {
				data = Buffer.concat([data, chunk]);
				if (data.length < 16) return;
				const size = data.readUInt32LE(0);
				if (size === 0 || size > 10_000_000) return void socket.destroy(new Error("The camera sent no picture"));
				if (data.length < 16 + size) return;
				resolve(data.subarray(16, 16 + size));
				socket.destroy();
			});
			socket.once("error", reject);
			socket.once("close", () => {
				clearTimeout(timer);
				reject(new Error("The camera closed the connection"));
			});
		});
	}

	retry(): void {
		if (this.#isResting) this.#mqtt.reconnect();
	}

	close(): void {
		this.#onChange = () => undefined;
		this.#mqtt.end(true);
	}
}
