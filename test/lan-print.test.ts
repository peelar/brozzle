// Printers the studio works by itself, against simulated ones. No real printer is involved.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { LibraryFile } from "../src/library.ts";
import type { PrintFacts } from "../src/slicer.ts";
import { createStudio, until } from "./driver.ts";
import { createPrinter, type Simulated } from "./printer.ts";

const P1S: PrintFacts = {
	model: "Bambu Lab P1S",
	nozzle: "0.4",
	minutes: 12,
	grams: 3,
	filamentType: "PLA",
	filamentId: "GFA00",
	filament: "Bambu PLA Basic @BBL X1C",
	layer: "0.2 mm",
	plate: "Textured PEI Plate",
};
const NO_BAMBUDDY = { BAMBUDDY_URL: "", BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "" };
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe("a print on the studio's own printer needs one approval and starts once", () => {
	let studio: ReturnType<typeof createStudio>;
	let printer: Simulated;
	let mini: Simulated;

	const open = (env: Record<string, string> = {}) => studio.open({ ...NO_BAMBUDDY, CONFIRM_MS: "3000", ...env });
	const kill = () => studio.kill();
	const ask = <T>(name: string, args?: object): Promise<T> => studio.ask<T>(name, args);
	const use = (tool: string, args: object = {}) => ask<{ text: string; isError: boolean }>("use", { tool, args });
	const connect = (...printers: Simulated[]) =>
		writeFileSync(
			join(studio.data, "printers.json"),
			JSON.stringify({ next: 9, printers: printers.map(({ address }, n) => ({ id: n + 1, name: ["Big one", "Small one"][n], ...address })) }),
			{ mode: 0o600 },
		);

	let files = 0;
	/** Queues a file of its own, on the red PLA. */
	async function queue(facts: Partial<NonNullable<LibraryFile["facts"]>> = {}, args: object = { printer_id: 1 }): Promise<number> {
		const id = await ask<number>("file", { name: `hook-v${++files}.gcode.3mf`, data: `file ${files}`, facts: { ...P1S, ...facts } });
		const { text, isError } = await use("add_to_queue", { library_file_id: id, ...args });
		assert.equal(isError, false, text);
		return JSON.parse(text).queue_item_id;
	}
	const card = async (item: number) => {
		const prints = await ask<Record<string, { queueItemId: number; status: string; note: string; facts: Record<string, unknown> }>>("prints");
		const [job, print] = Object.entries(prints).findLast(([, { queueItemId }]) => queueItemId === item) ?? [];
		return { job: job!, ...print! };
	};
	const request = async (item: number) => {
		assert.equal(await ask("say", { text: `print ${item}` }), "done");
		return (await card(item)).job;
	};
	const approve = async (item: number) => ask("decide", { job: await request(item), allow: true });
	const status = (item: number, wanted: string, seconds = 10) => until(`the print is ${wanted}`, async () => (await card(item)).status === wanted, seconds);
	const state = async (item: number): Promise<string> =>
		JSON.parse((await use("queue_overview")).text).find((job: { queue_item_id: number }) => job.queue_item_id === item)?.state;
	const HELD = "waits for request_print";

	before(async () => {
		[printer, mini] = await Promise.all([createPrinter("01P00A000000001"), createPrinter("03000A000000002")]);
	});
	after(() => Promise.all([printer.close(), mini.close()]));
	beforeEach(async () => {
		for (const one of [printer, mini]) {
			one.starts = [];
			one.commands = [];
			one.mode = "prints";
			one.shownAfter = 50;
			one.onStart = one.onUpload = undefined;
			Object.assign(one.report, {
				gcode_state: "IDLE",
				nozzle_diameter: "0.4",
				subtask_id: "0",
				subtask_name: "",
				mc_percent: 0,
				print_error: 0,
				fun: "0",
				sdcard: true,
			});
			one.report.ams.ams[0].tray[0] = { id: "0", tray_type: "PLA", tray_info_idx: "GFA00", tray_color: "FF0000FF" };
		}
		studio = createStudio();
		connect(printer, mini);
		await open();
	});
	afterEach(kill);

	it("everyone who looks shares one picture from the camera at a time", async () => {
		const { pictures } = await ask<{ pictures: { data: string }[] }>("use", { tool: "camera_snapshot", args: { printer_id: 1 } });
		assert.equal(Buffer.from(pictures[0]!.data, "base64").compare(printer.frame), 0);
		await wait(1_100);
		const before = printer.photos;
		assert.deepEqual(await ask("photos", { printer: 1, count: 5 }), Array(5).fill(printer.frame.length));
		assert.equal(printer.photos, before + 1);
		await wait(1_100);
		await ask("photos", { printer: 1, count: 1 });
		assert.equal(printer.photos, before + 2);
	});

	it("the queue and chat share one approval, and a removed job cannot get another", async () => {
		const item = await queue();
		const job = await request(item);
		const review = () => ask<{ url?: string; error?: string }>("review", { queueItemId: item });
		const result = await review();
		assert.match(result.url!, /^\/prints\/[a-f0-9-]{36}$/);
		assert.deepEqual(await review(), result);
		assert.deepEqual(Object.keys(await ask<object>("prints")), [job]);
		assert.equal((await ask<unknown[]>("chats")).length, 1);
		await ask("decide", { job, allow: false });
		await status(item, "done");
		assert.equal((await use("delete_queue_item", { queue_item_id: item })).isError, false);
		assert.match((await review()).error!, /no queue item/i);
		assert.equal(printer.files.size, 0);
		assert.equal(printer.starts.length, 0);
	});

	it("prints what was approved, and says how it ended", async () => {
		const item = await queue();
		const job = await request(item);
		const { status: before, facts } = await card(item);
		assert.equal(before, "awaiting_approval");
		assert.deepEqual(facts, {
			file: `hook-v${files}.gcode.3mf`,
			printer: "Big one",
			minutes: 12,
			grams: 3,
			filament: "Bambu PLA Basic @BBL X1C from AMS A1",
			layer: "0.2 mm",
			plate: "Textured PEI Plate",
			ignoresFilamentCheck: false,
		});
		await wait(500);
		assert.equal(printer.starts.length, 0);
		await ask("decide", { job, allow: true });
		await status(item, "printing");
		const [start] = printer.starts;
		assert.equal(printer.files.get(start!.file)?.toString(), `file ${files}`);
		assert.deepEqual([start!.url, start!.param, start!.use_ams, start!.ams_mapping], [`ftp://${start!.file}`, "Metadata/plate_1.gcode", true, [0]]);
		assert.equal(await state(item), "printing");
		await printer.say({ mc_percent: 40 });
		await until("the progress shows", async () => ((await card(item)) as any).progress === 40);
		await printer.say({ gcode_state: "PAUSE" });
		await until("the chat hears of the pause", async () => (await ask<string[]>("events")).some((text) => /paused/.test(text)));
		await printer.say({ gcode_state: "RUNNING" });
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		await status(item, "done");
		assert.equal(await state(item), "completed");
		assert.match((await ask<string[]>("events")).join(), /finished printing/);
		assert.equal(printer.starts.length, 1);
		assert.equal(mini.starts.length, 0);
	});

	it("waits for the approval, also across a crash", async () => {
		const item = await queue();
		const job = await request(item);
		await kill();
		await open();
		assert.equal((await card(item)).status, "awaiting_approval");
		await ask("decide", { job, allow: true });
		await status(item, "printing");
		assert.equal(printer.starts.length, 1);
	});

	it("starts once when it crashes right as the printer gets the command", async () => {
		const item = await queue();
		const job = await request(item);
		const crashed = new Promise<void>((resolve) => (printer.onStart = async () => (await kill(), resolve())));
		await ask("decide", { job, allow: true });
		await crashed;
		printer.onStart = undefined;
		await open();
		await status(item, "printing");
		assert.equal(printer.starts.length, 1);
	});

	it("doesn't send the command again when it crashed and the printer doesn't show the print", async () => {
		printer.mode = "deaf";
		const item = await queue();
		const job = await request(item);
		const crashed = new Promise<void>((resolve) => (printer.onStart = async () => (await kill(), resolve())));
		await ask("decide", { job, allow: true });
		await crashed;
		printer.onStart = undefined;
		await open();
		await status(item, "done");
		assert.equal((await card(item)).note, "Not clear whether it started");
		assert.deepEqual(printer.commands, ["project_file"]);
	});

	it("starts once when it crashes and the printer still says that it is idle", async () => {
		// Nor does it answer, so the studio knows nothing but what it wrote down before.
		printer.mode = "quiet";
		printer.shownAfter = 2_000;
		for (const delay of [0, 20, 100, 300]) {
			printer.starts = [];
			const item = await queue();
			const job = await request(item);
			const started = new Promise<void>((resolve) => (printer.onStart = () => void setTimeout(resolve, delay)));
			await ask("decide", { job, allow: true });
			await started;
			await kill();
			printer.onStart = undefined;
			await open();
			await status(item, "printing");
			assert.equal(printer.starts.length, 1, `killed ${delay} ms after the command`);
			await printer.say({ gcode_state: "FINISH" });
			await status(item, "done");
		}
	});

	it("never starts twice when it is killed at any moment after the approval", async () => {
		const ends: Record<string, number> = {};
		for (const delay of [0, 5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 80, 120, 200, 400]) {
			printer.starts = [];
			const item = await queue();
			const job = await request(item);
			await ask("decide", { job, allow: true });
			await wait(delay);
			await kill();
			await open();
			const end = await until("the card settles", async () => {
				const { status } = await card(item);
				return (status === "printing" || status === "done") && status;
			});
			// Killed between the claim and the command it may stay unprinted. Then the card says so, and nobody prints it.
			assert.equal(printer.starts.length, end === "printing" ? 1 : 0, `killed after ${delay} ms: ${JSON.stringify(await card(item))}`);
			ends[end] = (ends[end] ?? 0) + 1;
			if (end === "printing") {
				await printer.say({ gcode_state: "FINISH" });
				await status(item, "done");
			}
		}
		assert.ok(ends.printing! >= 8, JSON.stringify(ends));
	});

	it("starts once when the printer's answer is lost", async () => {
		printer.mode = "quiet";
		const item = await queue();
		await approve(item);
		await status(item, "printing", 15);
		assert.equal(printer.starts.length, 1);
	});

	it("doesn't send the command again after the connection was cut", async () => {
		printer.onStart = () => {
			printer.onStart = undefined;
			void printer
				.offline()
				.then(() => wait(300))
				.then(() => printer.online());
		};
		const item = await queue();
		await approve(item);
		await status(item, "printing", 30);
		await wait(1_000);
		assert.equal(printer.starts.length, 1);
	});

	it("asks the person to look when the printer doesn't show the print", async () => {
		printer.mode = "deaf";
		const item = await queue();
		await approve(item);
		await status(item, "done", 20);
		assert.equal((await card(item)).note, "Not clear whether it started");
		assert.equal(await state(item), "nobody knows how it ended");
		assert.equal(await ask<string>("say", { text: `print ${item}` }), "done");
		assert.equal((await card(item)).status, "done", "it can't be put up again");
	});

	it("holds the job again when the printer refuses it", async () => {
		printer.mode = "refuses";
		const item = await queue();
		await approve(item);
		await status(item, "done");
		assert.equal(await state(item), HELD);
		assert.match((await ask<string[]>("events")).join(), /Developer Mode/);
		printer.mode = "prints";
		await approve(item);
		await status(item, "printing");
		assert.equal(printer.starts.length, 1);
	});

	it("takes only the first of two answers, and leaves a declined job alone", async () => {
		const item = await queue();
		const job = await request(item);
		await Promise.all([ask("decide", { job, allow: false }), ask("decide", { job, allow: true })]);
		await status(item, "done");
		assert.match(await ask<string>("outcome", { job, outcome: { result: "worked", note: "" } }), /finished print/);
		assert.equal(await state(item), HELD);
		assert.equal(printer.starts.length, 0);
	});

	it("shows one card for a job, also from two chats", async () => {
		const item = await queue();
		const job = await request(item);
		assert.equal(await request(item), job);
		await ask("say", { chat: "second", text: `print ${item}` });
		assert.deepEqual(Object.keys(await ask<object>("prints")), [job]);
	});

	it("starts only one of two jobs approved for the same printer", async () => {
		const [one, two] = [await queue(), await queue()];
		const jobs = [await request(one), await request(two)];
		await Promise.all(jobs.map((job) => ask("decide", { job, allow: true })));
		await until(
			"both cards settle",
			async () =>
				(await Promise.all([card(one), card(two)]))
					.map(({ status }) => status)
					.sort()
					.join() === "done,printing",
		);
		assert.equal(printer.starts.length, 1);
		assert.deepEqual([await state(one), await state(two)].sort(), ["printing", HELD]);
	});

	it("works two printers at once, each with its own files", async () => {
		const big = await queue();
		const small = await queue({ model: "Bambu Lab A1 mini" }, { printer_id: 2 });
		const id = await ask<number>("file", { name: "mini.gcode.3mf", data: "mini", facts: { ...P1S, model: "Bambu Lab A1 mini" } });
		assert.match((await use("add_to_queue", { library_file_id: id, printer_id: 1 })).text, /sliced for a Bambu Lab A1 mini/);
		assert.match((await use("add_to_queue", { library_file_id: id })).text, /Say which printer/);
		await approve(big);
		await approve(small);
		await Promise.all([status(big, "printing"), status(small, "printing")]);
		assert.deepEqual([printer.starts.length, mini.starts.length], [1, 1]);
		await mini.say({ gcode_state: "FAILED", print_error: 0x0300400c });
		await status(small, "done");
		assert.equal(await state(small), "cancelled");
		assert.equal(await state(big), "printing");
		const outcome = { result: "failed", note: "Detached from the plate" };
		assert.match(await ask<string>("outcome", { job: (await card(small)).job, outcome }), /finished print/);
		assert.ok((await use("inspect_print", { job_id: (await card(small)).job })).isError);
		const job_id = (await card(big)).job;
		assert.ok((await use("inspect_print", { job_id })).isError);
		await printer.say({ gcode_state: "FAILED", print_error: 0x0300800a });
		await status(big, "done");
		const report = JSON.parse((await use("inspect_print", { job_id })).text);
		assert.equal(report.state, "failed");
		assert.match(report.printer_report, /0300800A/);
		assert.equal(report.outcome, undefined);
		assert.equal(report.slice_settings, null);
		await ask("outcome", { job: job_id, outcome });
		const { prints } = JSON.parse((await use("print_history", { result: "failed" })).text);
		assert.deepEqual(
			prints.map((p: { queue_item_id: number }) => p.queue_item_id),
			[big],
		);
	});

	it("compares a bad part with earlier attempts on the same design, even when the printer finished normally", async () => {
		const attempt = async (design: string, version: number) => {
			const item = await queue({ source: { design, version } });
			await approve(item);
			await status(item, "printing");
			await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
			await status(item, "done");
			const { job } = await card(item);
			await ask("outcome", { job, outcome: { result: version === 1 ? "worked" : "failed", note: "" } });
			return job;
		};
		const first = await attempt("hook", 1);
		await attempt("clip", 1);
		const last = await attempt("hook", 2);
		const report = JSON.parse((await use("inspect_print", { job_id: last })).text);
		assert.equal(report.state, "completed");
		assert.equal(report.outcome.result, "failed");
		assert.deepEqual(
			report.earlier.map((item: { job_id: string }) => item.job_id),
			[first],
		);
		assert.equal(report.earlier[0].outcome.result, "worked");
		assert.equal(printer.starts.length, 3);
	});

	it("preflights the last rated attempt only on a matching setup, without starting or sharing the outcome", async () => {
		const source = { design: "hook", version: 2 };
		const item = await queue({ source });
		await approve(item);
		await status(item, "printing");
		await printer.say({ gcode_state: "FINISH" });
		await status(item, "done");
		const { job } = await card(item);
		await ask("outcome", { job, outcome: { result: "change", note: "Bent tab" } });
		const retry = async (facts = {}, args = {}) => {
			const library_file_id = await ask("file", { name: "hook.gcode.3mf", data: `retry ${++files}`, facts: { ...P1S, source, ...facts } });
			const result = await use("add_to_queue", { printer_id: 1, library_file_id, ...args });
			assert.equal(result.isError, false, result.text);
			assert.doesNotMatch(result.text, /Bent tab/);
			return JSON.parse(result.text);
		};
		assert.equal((await retry({ source: { ...source, version: 1 } })).previous_problem_job_id, undefined);
		assert.equal((await retry({ plate: "Cool Plate" })).previous_problem_job_id, undefined);
		assert.equal((await retry({}, { tray_id: 1 })).previous_problem_job_id, undefined);
		assert.equal((await retry({ model: "Bambu Lab A1 mini" }, { printer_id: 2 })).previous_problem_job_id, undefined);
		await ask("memories", { action: "toggle", enabled: false });
		assert.equal((await retry()).previous_problem_job_id, undefined);
		await ask("memories", { action: "toggle", enabled: true });
		const next = await retry();
		assert.equal(next.previous_problem_job_id, job);
		assert.equal(printer.starts.length, 1);
		await approve(next.queue_item_id);
		await status(next.queue_item_id, "printing");
		await printer.say({ gcode_state: "FINISH" });
		await status(next.queue_item_id, "done");
		await ask("outcome", { job: (await card(next.queue_item_id)).job, outcome: { result: "worked", note: "" } });
		assert.equal((await retry()).previous_problem_job_id, undefined);
	});

	it("doesn't start on another spool than the person approved", async () => {
		const item = await queue();
		const job = await request(item);
		printer.report.ams.ams[0].tray[0] = { id: "0", tray_type: "PETG", tray_info_idx: "GFG99", tray_color: "00FF00FF" };
		await ask("decide", { job, allow: true });
		await status(item, "done");
		assert.equal(await state(item), HELD);
		assert.equal(printer.starts.length, 0);
	});

	it("checks the nozzle and spool color again after uploading", async () => {
		const item = await queue();
		printer.onUpload = () => {
			printer.report.ams.ams[0].tray[0]!.tray_color = "00FF00FF";
		};
		await approve(item);
		await status(item, "done");
		assert.equal((await card(item)).note, "Changed after approval");
		printer.onUpload = () => {
			printer.report.nozzle_diameter = "0.6";
		};
		await approve(item);
		await status(item, "done");
		assert.equal((await card(item)).note, "Doesn't fit the printer");
		assert.equal(printer.starts.length, 0);
	});

	it("requires a fresh approval when an upload takes too long", async () => {
		await kill();
		await open({ APPROVAL_VALID_MS: "1000" });
		const item = await queue();
		printer.onUpload = () => wait(1200);
		await approve(item);
		await status(item, "done");
		assert.equal((await card(item)).note, "Approval expired");
		assert.equal(await state(item), HELD);
		assert.equal(printer.starts.length, 0);
	});

	it("doesn't start a file that changed after the approval, or when something else printed during the upload", async () => {
		const item = await queue();
		const job = await request(item);
		printer.onUpload = () => Object.assign(printer.report, { subtask_id: "77", gcode_state: "FINISH" });
		await ask("decide", { job, allow: true });
		await status(item, "done");
		assert.equal((await card(item)).note, "Printer was used");
		printer.onUpload = undefined;

		const again = await request(item);
		const file = JSON.parse((await use("queue_overview")).text)[0].library_file_id;
		writeFileSync(join(studio.data, "library", `${file}.3mf`), "something else");
		await ask("decide", { job: again, allow: true });
		await status(item, "done");
		assert.equal((await card(item)).note, "File is damaged");
		assert.equal(printer.starts.length, 0);
	});

	it("doesn't put up a job for a spool with another filament, unless the user said so", async () => {
		const item = await queue({}, { printer_id: 1, tray_id: 1 });
		assert.match((await use("request_print", { queue_item_id: item })).text, /AMS A2 holds PETG/);
		assert.equal((await card(item)).job, undefined);
		await use("request_print", { queue_item_id: item, ignore_filament_check: true });
		assert.equal((await card(item)).facts.ignoresFilamentCheck, true);
		await ask("decide", { job: (await card(item)).job, allow: true });
		await status(item, "printing");
		assert.deepEqual(printer.starts[0]!.ams_mapping, [1]);
	});

	it("holds a job again when the printer stays away longer than the approval is good for", async () => {
		await kill();
		await open({ APPROVAL_VALID_MS: "1500" });
		const item = await queue();
		const job = await request(item);
		await printer.offline();
		try {
			await ask("decide", { job, allow: true });
			await status(item, "done");
			assert.equal((await card(item)).note, "Approval expired");
			assert.equal(await state(item), HELD);
		} finally {
			await printer.online();
		}
		assert.equal(printer.starts.length, 0);
	});

	it("goes back to Bambuddy's setup when its last printer is removed", async () => {
		assert.ok((await ask<string[]>("tools")).includes("request_print"));
		connect();
		assert.deepEqual(await ask<string[]>("tools"), [
			"list_designs",
			"design",
			"ask_dimensions",
			"remember_preference",
			"search_threads",
			"read_thread",
			"print_history",
			"inspect_print",
			"show_checks",
			"propose_fit_test",
			"ask_fit_test",
			"ask_markup",
			"ask_choice",
			"design_bodies",
			"make_instructions",
			"list_projects",
			"offer_project",
			"save_project",
			"check_assembly",
			"inspect_mesh",
			"preview_remix",
			"save_remix",
		]);
		connect(printer);
		assert.ok((await ask<string[]>("tools")).includes("add_to_queue"));
		writeFileSync(join(studio.data, "printers.json"), "{");
		assert.deepEqual(await ask<string[]>("tools"), [
			"list_designs",
			"design",
			"ask_dimensions",
			"remember_preference",
			"search_threads",
			"read_thread",
			"print_history",
			"inspect_print",
			"show_checks",
			"propose_fit_test",
			"ask_fit_test",
			"ask_markup",
			"ask_choice",
			"design_bodies",
			"make_instructions",
			"list_projects",
			"offer_project",
			"save_project",
			"check_assembly",
			"inspect_mesh",
			"preview_remix",
			"save_remix",
		]);
	});

	it("controls the printer without an approval, but can't start it", async () => {
		for (const [tool, args] of [
			["pause_print", {}],
			["set_chamber_light", { on: true }],
			["set_print_speed", { speed: "sport" }],
			["stop_print", {}],
		] as const) {
			assert.equal((await use(tool, { printer_id: 1, ...args })).isError, false, tool);
		}
		assert.deepEqual(printer.commands, ["pause", "ledctrl", "print_speed", "stop"]);
		assert.equal(printer.starts.length, 0);
	});
});
