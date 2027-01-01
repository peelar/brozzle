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
		await studio.open({ NODE_EXTRA_CA_CERTS: service.ca, SLEEP_MINUTE_MS: "300" });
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
			body: "Big one finished printing. Come and get it.",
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

	it("when the agent has something to tell while the person is away, with a link to its chat", async () => {
		const sent = await studio.ask<{ text: string; isError: boolean }>("use", {
			tool: "notify_user",
			args: { title: "A corner lifted", body: "The front left corner of hook-v2 came off the plate. Have a look.", urgent: true },
		});
		assert.deepEqual(sent, { text: "Sent to 1 of their devices.", isError: false });
		const chat = await studio.ask<string>("chat");
		const { signedFor: _signedFor, ...notice } = await heard(/corner lifted/);
		assert.deepEqual(notice, {
			title: "A corner lifted",
			body: "The front left corner of hook-v2 came off the plate. Have a look.",
			url: `/chats/${chat}`,
			tag: `chat-${chat}`,
			urgent: true,
			urgency: "high",
		});
	});

	it("when the agent answers in a chat nobody looks at, with the start of the answer", async () => {
		await studio.ask("say", { chat: "away", text: "Hello" });
		const chat = await studio.ask<string>("chat", { chat: "away" });
		const { body, url, tag, urgency } = await until("the answer is told", async () => service.received[0]);
		assert.deepEqual({ body, url, tag, urgency }, { body: "Done.", url: `/chats/${chat}`, tag: `chat-${chat}`, urgency: "normal" });

		// Looking at another chat doesn't count, and a page that left it doesn't either.
		await studio.ask("look", { chat: "other", page: "mac" });
		await studio.ask("look", { chat: "away", page: "phone" });
		await studio.ask("look", { chat: "away", page: "phone", away: true });
		service.received = [];
		await studio.ask("say", { chat: "away", text: "Again" });
		await until("the next answer is told", async () => service.received[0]);
	});

	it("not when a page shows the chat, the person stopped the agent, or it woke up by itself", async () => {
		await studio.ask("look", { chat: "here", page: "mac" });
		await studio.ask("say", { chat: "here", text: "Hello" });
		await studio.ask("begin", { chat: "stopped", text: "design slowly" });
		await new Promise((resolve) => setTimeout(resolve, 300));
		await studio.ask("stop", { chat: "stopped" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(service.received, []);

		await studio.ask("say", { chat: "sleeper", text: `use sleep ${JSON.stringify({ minutes: 1, note: "Look at the brim" })}` });
		await until("it woke up", async () => (await studio.ask<string[]>("events", { chat: "sleeper" })).some((text) => text.startsWith("Came back")));
		await studio.ask("idle", { chat: "sleeper" });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.equal(service.received.length, 1, "the answer to the message, and nothing for the wake-up");
	});

	it("when the agent asks something on a card, once", async () => {
		const form = { title: "Your drawer", fields: [{ object: "Drawer", label: "Inside width", suggested: 400 }] };
		await studio.ask("measure", { chat: "asking", form, values: [412], photo: [false] });
		await until("the answer is told too", async () => service.received.length > 1);
		assert.deepEqual(
			service.received.map(({ body }) => body),
			["It asks you to measure: Your drawer", "Done."],
		);
	});

	it("when it waits at a planned pause, with what the pause is for, once", async () => {
		await studio.ask("look", { page: "mac" });
		await printer.say({ layer_num: 5, total_layer_num: 45, mc_remaining_time: 80 });
		await new Promise((resolve) => setTimeout(resolve, 300));
		const scheduled = await studio.ask<{ text: string; isError: boolean }>("use", {
			tool: "pause_print",
			args: { printer_id: 1, layer: 10, reason: "Put the magnets in" },
		});
		assert.equal(scheduled.isError, false, scheduled.text);
		await printer.say({ layer_num: 10 });
		await until("the studio pauses it", async () => printer.commands.includes("pause"));
		await printer.say({ gcode_state: "PAUSE" });
		const planned = await heard(/paused as planned/);
		assert.deepEqual(
			[planned.title, planned.body, planned.urgency],
			["Big one paused as planned", "Put the magnets in, then resume. It waits before layer 10.", "high"],
		);
		await printer.say({ mc_percent: 51 });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(titles(), ["Big one paused as planned"]);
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
