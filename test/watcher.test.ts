// The print watcher against a simulated printer, camera and push service, with a scripted model that sees what a test
// frame says it shows. No real printer, model or push service is involved.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { Alert } from "../src/api.ts";
import { createStudio, until } from "./driver.ts";
import { createPrinter, type Simulated } from "./printer.ts";
import { createPushService } from "./push-service.ts";

const frame = (name: string) => readFileSync(new URL(`fixtures/camera/${name}.jpg`, import.meta.url));
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe("the print watcher only looks, and only a person pauses", () => {
	let studio: ReturnType<typeof createStudio>;
	let printer: Simulated;
	let service: Awaited<ReturnType<typeof createPushService>>;
	let prints = 0;
	const env = { BAMBUDDY_URL: "", BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "", WATCH_EARLY_MS: "300", WATCH_MS: "1500" };
	const watched = () => studio.ask<{ alerts: Alert[]; looks: number }>("alerts");
	const looked = async (more: number) => {
		const { looks } = await watched();
		await until(`the watcher looked ${more} more times`, async () => (await watched()).looks >= looks + more);
	};
	const alerted = () => until("an alert shows", async () => (await watched()).alerts[0]);
	/** A new print, as the printer reports one that runs. */
	const print = () => printer.say({ gcode_state: "RUNNING", subtask_id: String(++prints), subtask_name: `brozzle-9-hook-v${prints}.gcode.3mf`, layer_num: 1 });

	before(async () => {
		[printer, service] = await Promise.all([createPrinter("01P00A000000007"), createPushService()]);
		studio = createStudio();
		writeFileSync(join(studio.data, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "P1S", ...printer.address }] }), { mode: 0o600 });
		await studio.open({ ...env, NODE_EXTRA_CA_CERTS: service.ca });
		await studio.ask("subscribe", { subscription: service.subscription });
	});
	after(async () => {
		await studio.kill();
		await Promise.all([printer.close(), service.close()]);
	});
	beforeEach(async () => {
		printer.frame = frame("printing");
		printer.commands = [];
		service.received = [];
		await studio.ask("watching", { on: true });
	});

	it("alerts once with the picture, sends the printer nothing, and pauses on a person's tap", async () => {
		await print();
		await looked(2);
		assert.deepEqual((await watched()).alerts, []);
		printer.frame = frame("spaghetti");
		const alert = await alerted();
		assert.deepEqual(
			{ ...alert, id: "", at: "" },
			{ id: "", at: "", printer: "P1S", job: `hook-v${prints}`, problem: "spaghetti", why: "Loose strands of filament hang from the nozzle.", state: "open" },
		);
		const [push] = await until("the phone hears of it", async () => service.received.length > 0 && service.received);
		assert.deepEqual([push!.title, push!.alert, push!.url, push!.urgency], ["P1S: spaghetti on the plate?", alert.id, "/prints", "high"]);
		// The spaghetti stays in view while the watcher keeps looking. It tells once, and it never touches the print.
		await looked(4);
		assert.equal((await watched()).alerts.length, 1);
		assert.equal(service.received.length, 1);
		assert.deepEqual(printer.commands, []);
		assert.equal(printer.report.gcode_state, "RUNNING");

		assert.equal(await studio.ask("pause", { id: alert.id }), null);
		assert.equal(await studio.ask("pause", { id: alert.id }), null);
		assert.deepEqual(printer.commands, ["pause"]);
		assert.equal((await watched()).alerts[0]!.state, "paused");
		await studio.ask("dismiss", { id: alert.id });
	});

	it("after Looks fine, it doesn't raise the same problem of that print again", async () => {
		await print();
		printer.frame = frame("spaghetti");
		await studio.ask("dismiss", { id: (await alerted()).id });
		await looked(4);
		assert.deepEqual((await watched()).alerts, []);
		assert.equal(service.received.length, 1);
		assert.deepEqual(printer.commands, []);
	});

	it("pauses nothing once the printer is on another print", async () => {
		await print();
		printer.frame = frame("spaghetti");
		const { id } = await alerted();
		printer.frame = frame("printing");
		await print();
		await until("the studio sees the next print", async () =>
			(await studio.ask<{ printing: { title: string }[] }>("board")).printing.some(({ title }) => title.includes(`hook-v${prints}`)),
		);
		assert.match(await studio.ask<string>("pause", { id }), /isn't on that print any more/);
		assert.deepEqual(printer.commands, []);
		await studio.ask("dismiss", { id });
	});

	it("doesn't look while it is turned off, or while no AI is connected", async () => {
		await print();
		printer.frame = frame("spaghetti");
		await studio.ask("watching", { on: false });
		await wait(300);
		const before = printer.photos;
		await wait(1_500);
		assert.equal(printer.photos, before);
		assert.deepEqual((await watched()).alerts, []);

		await studio.kill();
		await studio.open({ ...env, MODEL: "none" });
		await studio.ask("watching", { on: true });
		await wait(1_500);
		assert.equal(printer.photos, before);
		assert.deepEqual(await watched(), { alerts: [], looks: 0 });
		assert.deepEqual(printer.commands, []);
	});
});
