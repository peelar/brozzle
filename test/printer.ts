// A Bambu Lab printer that exists only here: what the studio says to a real one, over the same protocols and as strict
// about them, with a certificate of its own. It counts what it was told to print.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type TLSSocket } from "node:tls";
import { Aedes } from "aedes";
import type { Address } from "../src/lan.ts";

const CODE = "simulated-code";

function certificates(serial: string) {
	const folder = mkdtempSync(join(tmpdir(), "printer-"));
	const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: folder, stdio: "ignore" });
	try {
		writeFileSync(
			join(folder, "ca.cnf"),
			"[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n",
		);
		openssl(
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			"ca.key",
			"-out",
			"ca.pem",
			"-days",
			"2",
			"-subj",
			"/CN=Simulated printers",
			"-config",
			"ca.cnf",
		);
		openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "request.pem", "-subj", `/CN=${serial}`, "-config", "ca.cnf");
		openssl("x509", "-req", "-in", "request.pem", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-out", "cert.pem");
		const read = (name: string) => readFileSync(join(folder, name), "utf8");
		return { ca: read("ca.pem"), key: read("key.pem"), cert: read("cert.pem") };
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

type Start = {
	file: string;
	subtask_id: string;
	subtask_name: string;
	use_ams: boolean;
	ams_mapping: number[];
	ams_mapping2: { ams_id: number; slot_id: number }[];
	param: string;
	url: string;
};
export type Simulated = Awaited<ReturnType<typeof createPrinter>>;

export async function createPrinter(serial: string) {
	const { ca, key, cert } = certificates(serial);
	const ticketKeys = Buffer.alloc(48, serial);
	const tls = { key, cert, ticketKeys, maxVersion: "TLSv1.2" as const };
	const sockets = new Set<Socket>();
	const track = <T extends Server>(server: T): T => {
		server.on("connection", (socket: Socket) => {
			sockets.add(socket);
			socket.on("error", () => undefined);
			socket.once("close", () => sockets.delete(socket));
		});
		return server;
	};

	const printer = {
		starts: [] as Start[],
		probes: [] as Record<string, unknown>[],
		probeReply: { result: "success" } as Record<string, unknown>,
		commands: [] as string[],
		files: new Map<string, Buffer>(),
		/** What it does with a print command. `quiet` prints without an answer, `deaf` doesn't even print. */
		mode: "prints" as "prints" | "quiet" | "deaf" | "refuses" | "error-code" | "accepted",
		/** Called when a print command arrived, before anything else happens. */
		onStart: undefined as (() => unknown) | undefined,
		/** How long it goes on reporting the state from before, after it took a print command. */
		shownAfter: 50,
		onUpload: undefined as (() => unknown) | undefined,
		/** What its camera shows, a JPEG as a P1's sends. `test/fixtures/camera` has some. */
		frame: readFileSync(new URL("fixtures/camera/printing.jpg", import.meta.url)),
		/** How many pictures it was asked for. */
		photos: 0,
		report: {
			command: "push_status",
			gcode_state: "IDLE",
			subtask_id: "0",
			subtask_name: "",
			mc_percent: 0,
			mc_remaining_time: 0,
			layer_num: 0,
			total_layer_num: 0,
			home_flag: 0,
			sdcard: true,
			print_error: 0,
			nozzle_diameter: "0.4",
			fun: "0",
			ams: {
				ams: [
					{
						id: "0",
						tray: [
							{ id: "0", tray_type: "PLA", tray_info_idx: "GFA00", tray_color: "FF0000FF" },
							{ id: "1", tray_type: "PETG", tray_info_idx: "GFG99", tray_color: "00FF00FF" },
							{ id: "2" },
							{ id: "3" },
						],
					},
				],
			},
			vt_tray: { id: "254", tray_type: "", tray_info_idx: "", tray_color: "00000000" },
		} as Record<string, any>,
		address: undefined as unknown as Address,
		async say(change: object, isFull = false) {
			Object.assign(printer.report, change);
			await send({ print: isFull ? printer.report : { command: "push_status", ...change } });
		},
		/** Cuts every connection and doesn't answer until `online`. */
		async offline() {
			for (const server of [mqtt, ftp, camera]) server.close();
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => setTimeout(resolve, 20));
		},
		async online() {
			const { mqtt: m, ftp: f, camera: c } = printer.address.ports!;
			await Promise.all([listen(mqtt, m!), listen(ftp, f!), listen(camera, c!)]);
		},
		async close() {
			await printer.offline();
			await new Promise<void>((resolve) => broker.close(() => resolve()));
		},
	};

	const broker = await Aedes.createBroker();
	const send = (message: object) =>
		new Promise<void>((resolve) =>
			broker.publish(
				{ cmd: "publish", topic: `device/${serial}/report`, payload: Buffer.from(JSON.stringify(message)), qos: 0, retain: false, dup: false },
				() => resolve(),
			),
		);
	broker.authenticate = (_client, user, password, done) => {
		if (user === "bblp" && String(password) === printer.address.code) done(null, true);
		else done(Object.assign(new Error("Refused"), { returnCode: 5 }) as never, false);
	};
	broker.on("publish", async (packet, client) => {
		if (!client || packet.topic !== `device/${serial}/request`) return;
		const message = JSON.parse(packet.payload.toString());
		if (message.pushing?.command === "pushall") return void send({ print: printer.report });
		const [[group, content]] = Object.entries(message) as [[string, any]];
		printer.commands.push(content.command);
		const answer = (result: string, reason = "") => send({ [group]: { command: content.command, sequence_id: content.sequence_id, result, reason } });
		if (content.command === "ams_filament_setting") {
			printer.probes.push(content);
			return void send({ print: { command: content.command, sequence_id: content.sequence_id, ...printer.probeReply } });
		}
		if (content.command !== "project_file") return void answer("success");
		if (printer.mode === "accepted") return void answer("success");
		if (printer.mode === "deaf") return void printer.onStart?.();
		if (printer.mode === "error-code") return void send({ print: { command: content.command, sequence_id: Number(content.sequence_id), err_code: 84033543 } });
		if (printer.mode === "refuses") return void answer("failed", "mqtt message verify failed");
		printer.starts.push(content);
		await printer.onStart?.();
		const show = () => printer.say({ subtask_id: content.subtask_id, subtask_name: content.subtask_name });
		const isSlow = printer.shownAfter > 50;
		// The new name may arrive while the state is still the one of the last print.
		if (!isSlow) await show();
		if (printer.mode === "prints") await answer("success");
		await new Promise((resolve) => setTimeout(resolve, printer.shownAfter));
		if (isSlow) await show();
		await printer.say({ gcode_state: "PREPARE", mc_percent: 0, mc_remaining_time: 12 });
		await printer.say({ gcode_state: "RUNNING" });
	});
	const mqtt = track(createServer(tls, (socket) => void broker.handle(socket)));

	const ftp = track(
		createServer(tls, (control) => {
			const say = (line: string) => control.write(`${line}\r\n`);
			let isIn = false;
			let user = "";
			let data: Promise<TLSSocket> | undefined;
			let passive: Server | undefined;
			control.on("error", () => undefined);
			control.on("close", () => passive?.close());
			say("220 Simulated printer");
			let text = "";
			control.on("data", async (chunk) => {
				text += chunk;
				for (let end = text.indexOf("\r\n"); end >= 0; end = text.indexOf("\r\n")) {
					const [, verb = "", argument = ""] = /^(\w+) ?(.*)$/.exec(text.slice(0, end)) ?? [];
					text = text.slice(end + 2);
					if (verb === "USER") {
						user = argument;
						say("331 Password");
					} else if (verb === "PASS") {
						isIn = user === "bblp" && argument === printer.address.code;
						say(isIn ? "230 In" : "530 Login incorrect");
					} else if (!isIn) say("530 Log in first");
					else if (verb === "EPSV" || verb === "PASV") {
						data = new Promise((resolve) => {
							passive = track(createServer(tls, resolve));
							passive.on("tlsClientError", () => undefined);
						});
						await listen(passive!, 0);
						const { port } = passive!.address() as AddressInfo;
						say(verb === "EPSV" ? `229 Extended (|||${port}|)` : `227 Passive (127,0,0,1,${port >> 8},${port & 255})`);
					} else if (verb === "STOR") {
						say("150 Go on");
						const socket = await data!;
						passive!.close();
						const chunks: Buffer[] = [];
						socket.on("error", () => undefined);
						// Like vsFTPd in the printers, which only takes data over the session of the control connection.
						if (!socket.isSessionReused()) {
							socket.destroy();
							say("522 SSL connection failed: session reuse required");
							continue;
						}
						for await (const chunk of socket) chunks.push(chunk as Buffer);
						printer.files.set(argument.replace(/^\//, ""), Buffer.concat(chunks));
						await printer.onUpload?.();
						say("226 Done");
					} else if (verb === "SIZE") say(`213 ${printer.files.get(argument)?.length ?? 0}`);
					else say(verb === "PWD" ? '257 "/"' : "200 Fine");
				}
			});
		}),
	);
	// The camera of a P1 or A1: after a greeting with the access code, pictures, each after 16 bytes that give its size.
	const camera = track(
		createServer(tls, (socket) => {
			let hello = Buffer.alloc(0);
			socket.on("data", (chunk: Buffer) => {
				hello = Buffer.concat([hello, chunk]);
				if (hello.length < 80) return;
				const text = (at: number) =>
					hello
						.subarray(at, at + 32)
						.toString("ascii")
						.replace(/\0+$/, "");
				if (hello.readUInt32LE(0) !== 0x40 || text(16) !== "bblp" || text(48) !== printer.address.code) return void socket.destroy();
				printer.photos++;
				const head = Buffer.alloc(16);
				head.writeUInt32LE(printer.frame.length, 0);
				socket.write(Buffer.concat([head, printer.frame]));
			});
		}),
	);
	for (const server of [ftp, mqtt, camera]) server.on("tlsClientError", () => undefined);

	const listen = (server: Server, port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	await Promise.all([listen(mqtt, 0), listen(ftp, 0), listen(camera, 0)]);
	const port = (server: Server) => (server.address() as AddressInfo).port;
	printer.address = { host: "127.0.0.1", serial, code: CODE, ca, ports: { mqtt: port(mqtt), ftp: port(ftp), camera: port(camera) } };
	return printer;
}
