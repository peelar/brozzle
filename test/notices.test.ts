// The studio's own notifications for its own printers, against a simulated printer and push service. No real printer
// or push service is involved.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createStudio, until } from "./driver.ts";
import { createPrinter, type Simulated } from "./printer.ts";
import { createPushService } from "./push-service.ts";

describe("a phone hears what happens on the printer", () => {
	let studio: ReturnType<typeof createStudio>;
	let printer: Simulated;
	let service: Awaited<ReturnType<typeof createPushService>>;
	const titles = () => service.received.map(({ title }) => title);
	const heard = (title: RegExp) => until(`a push says ${title}`, async () => service.received.find((notice) => title.test(notice.title)));

	before(async () => {
		[printer, service] = await Promise.all([createPrinter("01P00A000000009"), createPushService()]);
		studio = createStudio();
		writeFileSync(join(studio.data, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Big one", ...printer.address }] }), {
			mode: 0o600,
		});
		await studio.open({ BAMBUDDY_URL: "", BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "", NODE_EXTRA_CA_CERTS: service.ca });
		await studio.ask("subscribe", { subscription: service.subscription });
	});
	after(async () => {
		await studio.kill();
		await Promise.all([printer.close(), service.close()]);
	});
	beforeEach(async () => {
		service.received = [];
		service.status = 201;
		await printer.say({ gcode_state: "RUNNING", subtask_name: "brozzle-1234-hook-v2.gcode.3mf", print_error: 0 }, true);
		await new Promise((resolve) => setTimeout(resolve, 300));
	});

	it("when a print finishes, signed by the studio and encrypted for the browser", async () => {
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		const notice = await heard(/done/);
		assert.deepEqual(notice, {
			title: "hook-v2 is done",
			body: "Big one finished printing.",
			url: "/prints",
			tag: "printer-1",
			signedFor: new URL(service.subscription.endpoint).origin,
			urgency: "normal",
		});
	});

	it("when it fails or is cancelled", async () => {
		await printer.say({ gcode_state: "FAILED", print_error: 0x0300400c });
		await heard(/hook-v2 was cancelled/);
		await printer.say({ gcode_state: "RUNNING", print_error: 0 });
		await printer.say({ gcode_state: "FAILED", print_error: 0x03004001 });
		const failed = await heard(/hook-v2 failed/);
		assert.equal(failed.body, "Big one stopped with error 03004001.");
		assert.equal(failed.urgency, "high");
	});

	it("when it stops for filament or an error, once for each stop", async () => {
		await printer.say({ gcode_state: "PAUSE", print_error: 0x07008011 });
		const empty = await heard(/ran out of filament/);
		assert.equal(empty.body, "hook-v2 is paused. Load a spool, then resume on the printer.");
		await printer.say({ mc_percent: 50 });
		await printer.say({ gcode_state: "RUNNING", print_error: 0 });
		await printer.say({ gcode_state: "PAUSE", print_error: 0x0300800a });
		assert.equal((await heard(/paused hook-v2/)).body, "It stopped with error 0300800A. See its screen.");
		// A paused print that a person paused tells nothing: they know.
		await printer.say({ gcode_state: "RUNNING", print_error: 0 });
		await printer.say({ gcode_state: "PAUSE" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(titles(), ["Big one ran out of filament", "Big one paused hook-v2"]);
	});

	it("when it waits at a filament swap the person scheduled, once", async () => {
		await printer.say({ layer_num: 5, total_layer_num: 45, mc_remaining_time: 80 });
		await new Promise((resolve) => setTimeout(resolve, 300));
		const scheduled = await studio.ask<{ text: string; isError: boolean }>("use", { tool: "schedule_pause", args: { printer_id: 1, layer: 10 } });
		assert.equal(scheduled.isError, false, scheduled.text);
		await printer.say({ layer_num: 10 });
		await until("the studio pauses it", async () => printer.commands.includes("pause"));
		await printer.say({ gcode_state: "PAUSE" });
		const swap = await heard(/filament swap/);
		assert.deepEqual(
			[swap.title, swap.body, swap.urgency],
			["Big one waits for a filament swap", "Paused before layer 10. Load the new filament, then resume.", "high"],
		);
		await printer.say({ mc_percent: 51 });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(titles(), ["Big one waits for a filament swap"]);
		assert.ok(!printer.commands.includes("resume"));
		await printer.say({ gcode_state: "RUNNING", layer_num: 11 });
	});

	it("not after the device signed out, or its push service forgot it", async () => {
		service.status = 410;
		await printer.say({ gcode_state: "FINISH" });
		await heard(/done/);
		await printer.say({ gcode_state: "RUNNING" });
		await printer.say({ gcode_state: "FINISH" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.equal(service.received.length, 1);
		service.status = 201;
		await studio.ask("subscribe", { subscription: service.subscription });
		await studio.ask("signOut");
		await printer.say({ gcode_state: "RUNNING" });
		await printer.say({ gcode_state: "FINISH" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.equal(service.received.length, 1);
		await studio.ask("subscribe", { subscription: service.subscription });
	});
});
