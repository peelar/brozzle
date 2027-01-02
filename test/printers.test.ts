// Connecting simulated printers: what is saved, what the page and the agent get to know, and how it recovers.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type { Board, Connection } from "../src/api.ts";
import { createPrinter, type Simulated } from "./printer.ts";

const PORT = 8134;
const STUDIO = `http://localhost:${PORT}`;
const data = mkdtempSync(join(tmpdir(), "printers-"));
const env = { ...process.env, DATA_DIR: data };
process.env.DATA_DIR = data;
const { addFile, addJob, claimJob, releaseJob, listFiles, setJob } = await import("../src/library.ts");
const { zipFiles } = await import("../src/zip.ts");
const { addPrinter, findPrinter, openProblems, savedPrinters } = await import("../src/printers.ts");
const script = (...args: string[]) => spawnSync(process.execPath, ["scripts/connect.ts", ...args], { env, encoding: "utf8" });

let printer: Simulated;
let studio: ChildProcess | undefined;
let output = "";
before(async () => void (printer = await createPrinter("01P00A000000001")));
after(async () => {
	await printer.close();
	rmSync(data, { recursive: true, force: true });
});
afterEach(() => studio?.kill("SIGKILL"));

async function start(more: Record<string, string> = {}) {
	output = "";
	studio = spawn(process.execPath, ["test/workspace-server.ts"], {
		env: { ...env, PORT: String(PORT), ORIGIN: STUDIO, ...more },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		studio!.stdout!.on("data", (text) => (output += text).includes("Listening") && resolve());
		studio!.stderr!.on("data", (text) => (output += text));
		studio!.once("exit", (code) => reject(new Error(`The studio exited with ${code}: ${output}`)));
	});
}
let seen = "";
async function until(found: (connection: Connection) => boolean): Promise<Connection> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(new Error("It didn't happen within 20 s")), 20_000);
	let text = "";
	try {
		for await (const chunk of (await fetch(`${STUDIO}/api/events`, { signal: stop.signal })).body!.pipeThrough(new TextDecoderStream())) {
			seen += chunk;
			text += chunk;
			const connection = [...text.matchAll(/event: connection\ndata: (.*)\n\n/g)].map(([, json]) => JSON.parse(json!) as Connection).find(found);
			if (connection) return connection;
		}
		throw new Error("The event stream ended");
	} finally {
		clearTimeout(timer);
		stop.abort();
	}
}
const check = () => fetch(`${STUDIO}/api/connection`, { method: "POST", headers: { origin: STUDIO, "Content-Type": "application/json" }, body: "{}" });

describe("the studio's own printers", () => {
	it("finds a printer by its certificate and saves it only with the right access code", async () => {
		const { address } = printer;
		assert.deepEqual(await findPrinter(address), { serial: address.serial, model: "P1S" });
		// Without the simulator's authority it is no Bambu Lab printer.
		await assert.rejects(findPrinter({ host: address.host, ports: address.ports! }));
		assert.match(((await addPrinter({ ...address, code: "wrong" }, "Workshop")) as { problem: string }).problem, /refuses the access code/);
		assert.match(((await addPrinter({ ...address, serial: "01P00A000000009" }, "Workshop")) as { problem: string }).problem, /Another device/);
		assert.deepEqual(savedPrinters(), []);

		const result = await addPrinter(address, "Workshop");
		assert.ok("status" in result);
		assert.deepEqual(openProblems(result.status), []);
		assert.match(openProblems({ ...result.status, isOpen: false }).join(), /Developer Mode/);
		assert.equal(statSync(join(data, "printers.json")).mode & 0o777, 0o600);
		// Connected again under another name, it stays the same printer.
		await addPrinter(address, "Garage");
		assert.deepEqual(
			savedPrinters().map(({ id, name }) => [id, name]),
			[[1, "Garage"]],
		);
	});

	it("shows the printers on the page without their address, serial number or access code", async () => {
		await start();
		const connection = await until(({ step }) => step === "ready");
		assert.deepEqual(
			{ ...connection, slicer: null },
			{ step: "ready", printers: [{ id: 1, name: "Garage", model: "P1S", state: "ready", nozzle: "0.4", amsSpools: 2 }], slicer: null },
		);
		await printer.say({ fun: "20000000" });
		assert.match((await until(({ printers }) => printers[0]?.problem !== undefined)).printers[0]!.problem!, /Developer Mode/);
		await printer.say({ fun: "0", gcode_state: "RUNNING", mc_percent: 40, mc_remaining_time: 25 });
		const busy = await until(({ printers }) => printers[0]?.job?.progress === 40);
		assert.deepEqual(busy.printers[0], {
			id: 1,
			name: "Garage",
			model: "P1S",
			state: "busy",
			nozzle: "0.4",
			amsSpools: 2,
			job: { name: null, paused: false, progress: 40, minutesLeft: 25 },
		});
		await printer.say({ gcode_state: "PAUSE", print_error: 50348044 });
		const stopped = (await until(({ printers }) => printers[0]?.problem !== undefined)).printers[0]!;
		assert.deepEqual([stopped.state, stopped.job?.paused], ["busy", true]);
		assert.match(stopped.problem!, /paused the print with an error/);
		await printer.say({ gcode_state: "IDLE", print_error: 0 });
		assert.equal((await until(({ printers }) => printers[0]?.state === "ready")).printers[0]!.problem, undefined);

		await printer.offline();
		assert.match((await until(({ step }) => step === "unreachable")).printers[0]!.problem!, /doesn't answer/);
		await printer.online();
		await check();
		await until(({ step }) => step === "ready");

		// A new access code on the printer, then in the studio, without a restart.
		const { code } = printer.address;
		printer.address.code = "renewed-code";
		await printer.offline();
		await printer.online();
		await check();
		assert.match((await until(({ printers }) => /access code/.test(printers[0]?.problem ?? ""))).problem!, /isn't connected/);
		await addPrinter(printer.address, "Garage");
		await check();
		await until(({ step }) => step === "ready");

		const board = await (await fetch(`${STUDIO}/api/board`)).text();
		const { planned, printing, done } = JSON.parse(board) as Board;
		// The print went from paused with an error to idle, so the history keeps it without knowing how it ended.
		assert.deepEqual([planned, printing, done.map(({ id, printer, state }) => [id, printer, state])], [[], [], [["record-1", "Garage", "unknown"]]]);
		const kept = readdirSync(data, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name !== "printers.json")
			.map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
			.join();
		for (const secret of [code, "renewed-code", printer.address.serial, printer.address.host]) {
			for (const [where, text] of Object.entries({ page: seen, log: output, board, data: kept }))
				assert.ok(!text.includes(secret), `${secret} is in the ${where}`);
		}
		assert.deepEqual(printer.starts, []);
		assert.deepEqual(printer.commands, []);
	});

	it("shows a print started on the printer itself while it runs, without sending the printer anything", async () => {
		await start();
		await until(({ step }) => step === "ready");
		const printing = async () =>
			((await (await fetch(`${STUDIO}/api/board`)).json()) as Board).printing.map(({ id, title, printer, state, note, minutes, progress, halted }) => ({
				id,
				title,
				printer,
				state,
				note,
				minutes,
				progress,
				halted,
			}));
		const running = { id: "printer-1", title: "benchy", printer: "Garage", state: "printing", note: "Started outside Brozzle", minutes: 139, progress: 44 };

		await printer.say({
			gcode_state: "RUNNING",
			subtask_id: "0",
			subtask_name: "benchy",
			gcode_file: "/data/Metadata/plate_1.gcode",
			mc_percent: 44,
			mc_remaining_time: 139,
		});
		assert.equal((await until(({ printers }) => printers[0]?.job?.progress === 44)).printers[0]!.job!.name, "benchy");
		assert.deepEqual(await printing(), [{ ...running, halted: undefined }]);

		await printer.say({ gcode_state: "PAUSE" });
		await until(({ printers }) => printers[0]?.job?.paused === true);
		assert.deepEqual(await printing(), [{ ...running, halted: "paused" }]);

		await printer.say({ print_error: 50348044 });
		await until(({ printers }) => printers[0]?.problem !== undefined);
		assert.deepEqual(await printing(), [{ ...running, note: "It paused the print with an error. See its screen.", halted: "error" }]);

		// Without a job name, the printer's file names it.
		await printer.say({ gcode_state: "RUNNING", print_error: 0, subtask_name: "", gcode_file: "/sdcard/cable clip.gcode.3mf", mc_percent: 45 });
		await until(({ printers }) => printers[0]?.job?.progress === 45);
		assert.deepEqual(
			(await printing()).map(({ title }) => title),
			["cable clip.gcode.3mf"],
		);

		await printer.say({ gcode_state: "FINISH", mc_percent: 100, mc_remaining_time: 0 });
		await until(({ printers }) => printers[0]?.state === "ready");
		// Once it ends it moves to Done, under the name it had last, with the camera's photo.
		let ended = (await (await fetch(`${STUDIO}/api/board`)).json()) as Board;
		for (let n = 0; n < 50 && !ended.done[0]?.picture; n++) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			ended = (await (await fetch(`${STUDIO}/api/board`)).json()) as Board;
		}
		assert.deepEqual(
			[ended.printing, ended.done.slice(0, 1).map(({ title, printer, state, record }) => [title, printer, state, record?.outside])],
			[[], [["cable clip.gcode.3mf", "Garage", "completed", true]]],
		);
		await printer.say({ gcode_state: "IDLE", gcode_file: "", mc_percent: 0 });
		assert.deepEqual(printer.starts, []);
		assert.deepEqual(printer.commands, []);
	});

	it("tests control only on request with the idle printer's current spool", async () => {
		const previous = printer.report.vt_tray;
		const probe = async (printerId = 1) => {
			const response = await fetch(STUDIO + "/api/printer-setup/test", {
				method: "POST",
				headers: { origin: STUDIO, "Content-Type": "application/json" },
				body: JSON.stringify({ printerId }),
			});
			return response.json();
		};
		try {
			await start();
			await until(({ step }) => step === "ready");
			assert.equal(printer.probes.length, 0);
			assert.ok((await probe(999)).error);
			assert.deepEqual(await probe(), { result: "unavailable" });
			const spool = {
				tray_info_idx: "GFA00",
				tray_type: "PLA",
				tray_color: "FFFFFFFF",
				tray_sub_brands: "",
				nozzle_temp_min: "190",
				nozzle_temp_max: "240",
				setting_id: "test",
			};
			await printer.say({ vt_tray: { id: "254", ...spool }, gcode_state: "RUNNING" });
			assert.deepEqual(await probe(), { result: "busy" });
			assert.equal(printer.probes.length, 0);
			await printer.say({ gcode_state: "IDLE" });
			assert.deepEqual(await probe(), { result: "accepted" });
			assert.equal(printer.probes.length, 1);
			assert.equal(printer.probes[0]!.tray_color, spool.tray_color);
			assert.equal(printer.probes[0]!.setting_id, spool.setting_id);
			printer.probeReply = { result: "failed", reason: "mqtt message verify failed" };
			assert.deepEqual(await probe(), { result: "blocked" });
			assert.deepEqual(printer.commands, ["ams_filament_setting", "ams_filament_setting"]);
			assert.equal(printer.starts.length, 0);
		} finally {
			printer.probeReply = { result: "success" };
			printer.commands = [];
			printer.probes = [];
			await printer.say({ vt_tray: previous, gcode_state: "IDLE" });
		}
	});

	it("serves the board, the G-code and attached models from its own library", async () => {
		const facts = {
			model: "Bambu Lab P1S",
			nozzle: "0.4",
			minutes: 12,
			grams: 3,
			filamentType: "PLA",
			filamentId: "GFA00",
			filament: "Generic PLA",
			layer: "0.2 mm",
			plate: "Textured PEI Plate",
		};
		const file = addFile("hook-v1.gcode.3mf", zipFiles({ "Metadata/plate_1.gcode": "G28" }), facts);
		const job = () => addJob({ fileId: file.id, printerId: 1, printerName: "Garage", trays: [{ id: 0, name: "AMS A1" }] }).id;
		const [ended, printing, held] = [job(), job(), job()];
		// A crash after a refusal can replay the old task. Only a new approval may claim the job.
		assert.equal(claimJob(ended, "refused"), true);
		releaseJob(ended, "refused", "Refused");
		assert.equal(claimJob(ended, "refused"), false);
		assert.equal(claimJob(ended, "1"), true);
		setJob(ended, "1", "unknown", "Not clear whether it started");
		claimJob(printing, "2");
		setJob(printing, "2", "printing");
		// The library as it was before jobs had codes.
		const old = new DatabaseSync(join(data, "library.sqlite"));
		old.exec("ALTER TABLE jobs DROP COLUMN code");
		old.close();
		// Its slicing left the recent list long ago.
		writeFileSync(join(data, "slices.json"), "[]");
		const model = addFile("cube.stl", Buffer.from("solid"));
		await start();
		await until(({ step }) => step === "ready");
		const test = await fetch(STUDIO + "/api/printer-setup/test", {
			method: "POST",
			headers: { origin: STUDIO, "Content-Type": "application/json" },
			body: JSON.stringify({ printerId: 1 }),
		});
		assert.deepEqual(await test.json(), { result: "busy" });
		assert.deepEqual(printer.probes, []);
		// The studio's own print is on the printer, so the printer's status doesn't list it a second time.
		await printer.say({ gcode_state: "RUNNING", subtask_name: "brozzle-2-hook-v1", mc_percent: 40, mc_remaining_time: 7 });
		await until(({ printers }) => printers[0]?.state === "busy");

		const board = (await (await fetch(`${STUDIO}/api/board`)).json()) as Board;
		assert.deepEqual(
			board.planned.map(({ id, state }) => [id, state]),
			[[`queue-${held}`, "held"]],
		);
		assert.deepEqual(
			board.printing.map(({ id, printer, minutes, progress }) => [id, printer, minutes, progress]),
			[[`queue-${printing}`, "Garage", 7, 40]],
		);
		assert.deepEqual(
			board.done.filter(({ record }) => !record).map(({ id, state, note, code, grams }) => [id, state, note, code, grams]),
			[[`queue-${ended}`, "unknown", "Not clear whether it started", "start-unconfirmed", 3]],
		);
		await printer.say({ gcode_state: "IDLE", subtask_name: "" });
		assert.equal(await (await fetch(`${STUDIO}/api/gcode/${file.id}`)).text(), "G28");
		for (const id of [model.id, model.id + 1]) assert.equal((await fetch(`${STUDIO}/api/gcode/${id}`)).status, 404);
		for (const { fileId, sliced } of [...board.planned, ...board.printing, ...board.done.filter(({ record }) => !record)])
			assert.deepEqual([fileId, sliced], [file.id, { filament: file.facts!.filament, profile: `${file.facts!.model} ${file.facts!.nozzle} nozzle` }]);

		const form = new FormData();
		form.set("id", crypto.randomUUID());
		form.append("files", new File(["solid"], "bracket.step"));
		assert.equal((await fetch(`${STUDIO}/api/messages`, { method: "POST", headers: { origin: STUDIO }, body: form })).status, 200);
		assert.equal(listFiles()[0]!.name, "bracket.step");
		assert.deepEqual(printer.starts, []);
	});

	it("reaches no printer on the network when it doesn't run there", async () => {
		await start({ LAN_PRINTERS: "0" });
		const connection = await until(({ step }) => step !== "checking");
		assert.deepEqual([connection.step, connection.problem, connection.printers], ["unconfigured", undefined, []]);
		const { address } = printer;
		const setup = await fetch(`${STUDIO}/api/printer-setup/connect`, {
			method: "POST",
			headers: { origin: STUDIO, "Content-Type": "application/json", "x-brozzle-session": "browser" },
			body: JSON.stringify({ host: "192.168.1.20", code: "abcdefgh", name: "" }),
		});
		assert.match((await setup.json()).problem, /doesn't run on your network/);
		assert.equal(savedPrinters().length, 1, `${address.serial} stays saved for a studio that does`);
	});

	it("tells a studio set up for Bambuddy to connect its printer directly, and keeps its data", async () => {
		const saved = JSON.stringify({ url: "http://bambuddy.invalid", key: "agent", approverKey: "approver" });
		writeFileSync(join(data, "bambuddy.json"), saved);
		try {
			await start({ LAN_PRINTERS: "0" });
			const connection = await until(({ step }) => step !== "checking");
			assert.equal(connection.step, "unconfigured");
			assert.match(connection.problem!, /no longer prints through Bambuddy\. Connect your printer to Brozzle directly over your local network/);
			assert.equal(readFileSync(join(data, "bambuddy.json"), "utf8"), saved);
			assert.ok(!seen.includes("approver"));
		} finally {
			rmSync(join(data, "bambuddy.json"));
		}
	});

	it("lists and removes printers where the studio runs, and never shows an access code", () => {
		const list = script("list");
		assert.match(list.stdout, /^1 {2}Garage \(P1S\) at 127\.0\.0\.1$/m);
		assert.ok(!list.stdout.includes(printer.address.code));
		assert.match(script("bambuddy").stderr, /Use: npm run connect -- \[list \| remove <id>\]/);
		assert.equal(script("remove", "7").status, 1);
		assert.equal(script("remove", "1").status, 0);
		assert.match(script("list").stdout, /No printer/);
		// The id isn't given away again, so a job of the old printer can't reach the next one.
		assert.equal(JSON.parse(readFileSync(join(data, "printers.json"), "utf8")).next, 2);
	});
});
