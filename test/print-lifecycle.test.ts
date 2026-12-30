// The print lifecycle's events, from the status a simulated printer reports. It only reads: the printer gets no command.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createPrinter, type Simulated } from "./printer.ts";

const data = mkdtempSync(join(tmpdir(), "lifecycle-"));
process.env.DATA_DIR = data;
const { addFile, addJob, claimJob } = await import("../src/library.ts");
const { addPrinter, forgetPrinter, readyPrinters, usePrinters } = await import("../src/printers.ts");
const { currentPrint, onPrintEvent } = await import("../src/print-lifecycle.ts");
type Event = Parameters<Parameters<typeof onPrintEvent>[0]>[0];

describe("the print lifecycle", () => {
	let printer: Simulated;
	let events: Event[] = [];
	let first: Event[] = [];
	/** Each event as its kind, the record it is about, and whether this process heard the printer before it. */
	const seen = () => events.map(({ kind, print, before }) => [kind, print.id, before !== undefined]);
	const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

	before(async () => {
		printer = await createPrinter("01P00A000000007");
		// Already printing when the studio first hears it, as after a restart.
		await printer.say({ gcode_state: "RUNNING", subtask_id: "0", subtask_name: "Vase", layer_num: 3, mc_percent: 10, gcode_start_time: "1700000000" });
		assert.ok("status" in (await addPrinter(printer.address, "Garage")));
		onPrintEvent((event) => events.push(event));
		usePrinters();
		await readyPrinters(5_000);
		await settle();
		first = events;
	});
	after(async () => {
		forgetPrinter(1);
		usePrinters();
		await printer.close();
		rmSync(data, { recursive: true, force: true });
	});
	beforeEach(() => void (events = []));

	it("starts a print it first hears running, without a status from before, and follows its layers and holds", async () => {
		const vase = currentPrint(1)!;
		assert.deepEqual(
			first.map(({ kind, print, before }) => [kind, print.id, before]),
			[
				["started", vase.id, undefined],
				["layer", vase.id, undefined],
			],
		);
		assert.deepEqual([vase.name, vase.jobId, vase.state, vase.startedAt], ["Vase", null, "printing", new Date(1_700_000_000_000).toISOString()]);

		await printer.say({ mc_percent: 20 });
		await printer.say({ layer_num: 4 });
		await printer.say({ gcode_state: "PAUSE" });
		await printer.say({ gcode_state: "RUNNING" });
		// A spool that runs out holds the print with an error: a hold and an error, once.
		await printer.say({ gcode_state: "PAUSE", print_error: 0x07008011 });
		await printer.say({ mc_percent: 21 });
		await printer.say({ gcode_state: "RUNNING", print_error: 0 });
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		await settle();
		assert.deepEqual(seen(), [
			["layer", vase.id, true],
			["paused", vase.id, true],
			["paused", vase.id, true],
			["error", vase.id, true],
			["finished", vase.id, true],
		]);
		assert.deepEqual(
			events.filter(({ kind }) => kind === "layer").map((event) => (event as { layer: number }).layer),
			[4],
		);
		const finished = events.at(-1)!.print;
		assert.deepEqual([finished.state, finished.progress, finished.endedAt !== null], ["completed", 100, true]);
		assert.equal(currentPrint(1), undefined);
		assert.deepEqual(printer.commands, []);
	});

	it("tells a cancel from a failure, and an end the printer doesn't explain", async () => {
		const run = async (name: string, end: object) => {
			await printer.say({ gcode_state: "RUNNING", subtask_name: name, print_error: 0, gcode_start_time: String(1_700_000_100 + events.length) });
			await printer.say(end);
		};
		await run("Hook", { gcode_state: "FAILED", print_error: 0x0300400c });
		await run("Clip", { gcode_state: "FAILED", print_error: 0x03004001 });
		await run("Tag", { gcode_state: "IDLE", print_error: 0 });
		await settle();
		assert.deepEqual(
			events.map(({ kind, print }) => [kind, print.name, print.state]),
			[
				["started", "Hook", "printing"],
				["cancelled", "Hook", "cancelled"],
				["started", "Clip", "printing"],
				["failed", "Clip", "failed"],
				["started", "Tag", "printing"],
				["unknown", "Tag", "unknown"],
			],
		);
		assert.equal(new Set(events.map(({ print }) => print.id)).size, 3);
	});

	it("attaches the studio's job to the print it sent, and leaves others without one", async () => {
		const file = addFile("bracket.gcode.3mf", Buffer.from("not a real file"));
		const job = addJob({ fileId: file.id, printerId: 1, printerName: "Garage", trays: [{ id: 0, name: "AMS A1" }] });
		assert.ok(claimJob(job.id, "4242"));
		await printer.say({ gcode_state: "RUNNING", subtask_id: "4242", subtask_name: "brozzle-4242-bracket.gcode.3mf", gcode_start_time: "1700000500" });
		await settle();
		assert.deepEqual(
			events.map(({ kind, print }) => [kind, print.jobId, print.fileId, print.color]),
			[["started", job.id, file.id, "#FF0000"]],
		);
		// Another spool in the same place doesn't change what this print was made of.
		await printer.say({ ams: { ams: [{ id: "0", tray: [{ id: "0", tray_type: "PLA", tray_info_idx: "GFA00", tray_color: "0000FFFF" }] }] } });
		await printer.say({ gcode_state: "FINISH" });
		await settle();
		assert.deepEqual(
			events.map(({ kind, print }) => [kind, print.jobId, print.color]),
			[
				["started", job.id, "#FF0000"],
				["finished", job.id, "#FF0000"],
			],
		);
		assert.deepEqual(printer.starts, []);
	});
});
