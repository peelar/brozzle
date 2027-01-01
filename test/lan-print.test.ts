// Printers the studio works by itself, against simulated ones. No real printer is involved.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { Board, BoardItem } from "../src/api.ts";
import type { LibraryFile } from "../src/library.ts";
import { hasSlicer } from "../src/profiles.ts";
import { unzip, zipEntries } from "../src/zip.ts";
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
const camera = (name: string) => readFileSync(new URL(`fixtures/camera/${name}`, import.meta.url));
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe("a print on the studio's own printer needs one approval and starts once", () => {
	let studio: ReturnType<typeof createStudio>;
	let printer: Simulated;
	let mini: Simulated;

	const open = (env: Record<string, string> = {}) => studio.open({ CONFIRM_MS: "3000", ...env });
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
		const prints =
			await ask<Record<string, { queueItemId: number; status: string; note: string; code?: string; camera?: string; facts: Record<string, unknown> }>>(
				"prints",
			);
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
	const WAITING = "Paused as planned. Load the white filament, then Resume";
	const printing = async () => (await ask<{ printing: BoardItem[] }>("board")).printing[0];
	const count = (command: string, one = printer) => one.commands.filter((sent) => sent === command).length;
	/** A print started on the printer itself: 45 layers, and 80 minutes left from layer 5. */
	const outside = () =>
		printer.say({ gcode_state: "RUNNING", subtask_id: "77", subtask_name: "vase", layer_num: 5, total_layer_num: 45, mc_remaining_time: 80 });
	const schedule = async (args: object) => {
		const { text, isError } = await use("pause_print", { printer_id: 1, ...args });
		assert.equal(isError, false, text);
		return JSON.parse(text) as { pause_id: number; layer: number; minutes_from_now?: number; clock?: string; time_zone?: string };
	};
	/** Lets the studio hear of a layer, and gives it time to act on it. */
	const reach = async (layer: number, change: object = {}) => {
		await printer.say({ layer_num: layer, ...change });
		await wait(300);
	};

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
				mc_remaining_time: 0,
				layer_num: 0,
				total_layer_num: 0,
				print_error: 0,
				fun: "0",
				sdcard: true,
				gcode_start_time: "0",
			});
			one.photos = 0;
			one.frame = camera("printing.jpg");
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
		assert.match((await ask<string[]>("events")).join(), /nothing was printed\. It stays in the queue until you approve it/);
		assert.equal((await use("delete_queue_item", { queue_item_id: item })).isError, false);
		assert.match((await review()).error!, /no queue item/i);
		assert.equal(printer.files.size, 0);
		assert.equal(printer.starts.length, 0);
	});

	it("prints what was approved, and says how it ended", async () => {
		const item = await queue();
		const job = await request(item);
		const { status: before, facts, camera } = await card(item);
		assert.equal(before, "awaiting_approval");
		// The card shows the plate live, from the camera of the printer the job goes to.
		assert.equal(camera, "api/printers/1/camera.jpg");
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

	it("follows what the printer says at once, and has a print in one place while it runs, finishes, fails or is stopped", async () => {
		await kill();
		// As long between two looks as in a real studio.
		await open({ POLL_MS: "30000" });
		for (const [end, wanted] of [
			[{ gcode_state: "FINISH", mc_percent: 100 }, "completed"],
			[{ gcode_state: "FAILED", print_error: 0x03004001 }, "failed"],
			[{ gcode_state: "FAILED", print_error: 0x0300400c }, "cancelled"],
		] as const) {
			await printer.say({ print_error: 0 });
			const item = await queue();
			await approve(item);
			await status(item, "printing");
			const id = `queue-${item}`;
			const places = async () => {
				const board = await ask<Board>("board");
				return [...board.printing, ...board.done].filter((one) => one.id === id);
			};
			await printer.say({ mc_percent: 62 });
			await until("the card has the progress", async () => ((await card(item)) as { progress?: number }).progress === 62, 2);
			assert.deepEqual(
				(await places()).map(({ state, progress }) => [state, progress]),
				[["printing", 62]],
			);
			const states = new Set<string>();
			await printer.say(end);
			await until(
				`the card says it is ${wanted}`,
				async () => {
					const found = await places();
					assert.equal(found.length, 1, JSON.stringify(found));
					states.add(found[0]!.state);
					return (await card(item)).status === "done";
				},
				2,
			);
			assert.deepEqual([await state(item), (await places())[0]!.state], [wanted, wanted]);
			for (const state of states) assert.ok(["printing", wanted].includes(state), state);
		}
	});

	const done = async () => (await ask<Board>("board")).done;
	const ended = (id: string) => until(`${id} is done`, async () => (await done()).find((item) => item.id === id && item.picture));
	const record = (item: BoardItem) => item.record!.id;

	it("keeps a print started outside Brozzle in Done when it ends, with the camera's photo, sending the printer nothing", async () => {
		const began = Math.floor(Date.now() / 1000) - 90 * 60;
		await printer.say({ gcode_state: "RUNNING", subtask_id: "8841", subtask_name: "Cable clip", mc_percent: 12, gcode_start_time: String(began) });
		await until("it shows as printing", async () => (await ask<Board>("board")).printing.some(({ title }) => title === "Cable clip"));
		assert.deepEqual(await done(), []);
		// Restarted in the middle of it, the studio goes on with the same record.
		await kill();
		await open();
		await printer.say({ mc_percent: 80 });
		await wait(300);
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		const item = await ended("record-1");
		assert.deepEqual(
			[item.title, item.printer, item.state, item.note, item.record?.outside, item.record?.canReprint, item.record?.startedAt],
			["Cable clip", "Big one", "completed", null, true, false, new Date(began * 1000).toISOString()],
		);
		assert.ok(item.minutes! >= 90 && item.minutes! <= 91, String(item.minutes));
		assert.match(item.picture!, /^api\/photos\/[a-f0-9-]{36}\.jpg$/);
		assert.equal(printer.photos, 1);
		assert.deepEqual(printer.commands, []);
		assert.equal((await done()).length, 1);

		const outcome = { result: "failed", note: "Clip snapped at the hinge" };
		assert.equal(await ask("historyOutcome", { job: "record-1", previous: null, outcome }), undefined);
		assert.match(await ask<string>("historyOutcome", { job: "record-1", previous: null, outcome }), /changed this outcome/);
		assert.deepEqual((await done())[0]!.record?.outcome, outcome);
		assert.match((await ask<{ error: string }>("reprint", { record: 1 })).error, /doesn't have the sliced file/);
	});

	it("records how an outside print failed or was cancelled, and where it stopped", async () => {
		await printer.say({ gcode_state: "RUNNING", subtask_id: "0", subtask_name: "Vase", mc_percent: 5, gcode_start_time: "1700000000" });
		await wait(300);
		await printer.say({ mc_percent: 43 });
		printer.frame = camera("spaghetti.jpg");
		await printer.say({ gcode_state: "FAILED", print_error: 0x07008011 });
		const failed = await ended("record-1");
		assert.deepEqual([failed.state, failed.note], ["failed", "Failed at 43% with printer error 07008011"]);
		// The picture kept is the one the camera showed at the end.
		assert.equal(readFileSync(join(studio.data, failed.picture!.replace(/^api\//, ""))).compare(printer.frame), 0);
		// The agent finds it like a print from a chat, and sees the camera's picture of the end.
		const note = "Spaghetti from the first overhang";
		await ask("historyOutcome", { job: "record-1", previous: null, outcome: { result: "failed", note } });
		const { prints } = JSON.parse((await use("print_history", { result: "failed" })).text);
		assert.deepEqual(
			prints.map(({ job_id, file, started_outside_brozzle }: Record<string, unknown>) => [job_id, file, started_outside_brozzle]),
			[["record-1", "Vase", true]],
		);
		const inspected = await ask<{ text: string; isError: boolean; pictures?: { data: string }[] }>("use", {
			tool: "inspect_print",
			args: { job_id: "record-1" },
		});
		const report = JSON.parse(inspected.text);
		assert.deepEqual([report.state, report.printer_report, report.outcome.note], ["failed", "Failed at 43% with printer error 07008011", note]);
		assert.equal(Buffer.from(inspected.pictures![0]!.data, "base64").compare(camera("spaghetti.jpg")), 0);
		assert.ok((await use("inspect_print", { job_id: "record-9" })).isError);
		await mini.say({ gcode_state: "PREPARE", subtask_id: "0", subtask_name: "Bracket", mc_percent: 0, gcode_start_time: "1700001000" });
		await mini.say({ gcode_state: "RUNNING", mc_percent: 7 });
		await wait(300);
		await mini.say({ gcode_state: "FAILED", print_error: 0x0300400c });
		const cancelled = await until("the cancelled print is done", async () => (await done()).find(({ id }) => id === "record-2"));
		// The A1 mini has a camera, and this one sends a picture too.
		assert.deepEqual([cancelled.state, cancelled.note, cancelled.printer], ["cancelled", "Cancelled on the printer at 7%", "Small one"]);
		// Unrated, it is still there for "why did last night's print stop?"
		const listed = JSON.parse((await use("print_history", { query: "bracket" })).text).prints;
		assert.deepEqual(
			listed.map(({ job_id, state, printer_report }: Record<string, unknown>) => [job_id, state, printer_report]),
			[["record-2", "cancelled", "Cancelled on the printer at 7%"]],
		);
		assert.deepEqual([...printer.commands, ...mini.commands], []);
	});

	it("keeps Brozzle's own print once, and reprints it only after a new approval on its card", async () => {
		const item = await queue();
		await approve(item);
		await status(item, "printing");
		await printer.say({ mc_percent: 60 });
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		await status(item, "done");
		const print = await ended(`queue-${item}`);
		assert.deepEqual(
			[print.title, print.state, print.grams, print.filament, print.record?.outside, print.record?.canReprint],
			[`hook-v${files}.gcode.3mf`, "completed", 3, "PLA", false, true],
		);
		assert.equal((await done()).length, 1);
		// The chat's job is inspected with the picture of its end, and its record isn't listed twice.
		const inspected = await ask<{ text: string; pictures?: unknown[] }>("use", { tool: "inspect_print", args: { job_id: (await card(item)).job } });
		assert.equal(JSON.parse(inspected.text).end_photo, "attached");
		assert.equal(inspected.pictures?.length, 1);
		assert.deepEqual(
			JSON.parse((await use("print_history")).text).prints.map(({ job_id }: { job_id: string }) => job_id),
			[(await card(item)).job],
		);
		const files_ = printer.files.size;

		const first = await ask<{ url: string }>("reprint", { record: record(print) });
		assert.match(first.url, /^\/prints\/[a-f0-9-]{36}$/);
		// A second tap opens the same card, for the same held job.
		assert.deepEqual(await ask("reprint", { record: record(print) }), first);
		const again = JSON.parse((await use("queue_overview")).text).find((job: { state: string }) => job.state === "waits for request_print");
		const card_ = await card(again.queue_item_id);
		assert.equal(card_.status, "awaiting_approval");
		await wait(1_000);
		assert.deepEqual([printer.starts.length, printer.files.size, printer.commands], [1, files_, ["project_file"]]);
		await ask("decide", { job: card_.job, allow: false });
		await status(again.queue_item_id, "done");
		await wait(500);
		assert.deepEqual([printer.starts.length, printer.files.size], [1, files_]);

		const second = await ask<{ url: string }>("reprint", { record: record(print) });
		assert.notEqual(second.url, first.url);
		const next = await until("the new card shows", async () => {
			const prints = await ask<Record<string, { status: string; queueItemId: number }>>("prints");
			return Object.entries(prints).find(([, { status }]) => status === "awaiting_approval");
		});
		assert.equal(printer.starts.length, 1);
		await ask("decide", { job: next[0], allow: true });
		await status(next[1].queueItemId, "printing");
		assert.equal(printer.starts.length, 2);
		assert.equal(printer.starts[1]!.file.endsWith(`hook-v${files}.gcode.3mf`), true);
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
		assert.equal((await card(item)).code, "start-unconfirmed");
		assert.equal(await state(item), "nobody knows how it ended");
		assert.match((await ask<string[]>("events")).join(), /Check the printer/);
		const events = (await ask<string[]>("heard")).join();
		assert.match(events, /LAN Only Mode.*Developer Mode/);
		assert.doesNotMatch(events, /was sent to|Tell the user/);
		assert.equal(count("project_file"), 1);
		assert.equal(await ask<string>("say", { text: `print ${item}` }), "done");
		assert.equal((await card(item)).status, "done", "it can't be put up again");
	});

	it("distinguishes an accepted command from a confirmed start", async () => {
		printer.mode = "accepted";
		const item = await queue();
		await approve(item);
		await status(item, "done");
		assert.match((await ask<string[]>("heard")).join(), /accepted the command but never showed the job/);
		assert.equal(await state(item), "nobody knows how it ended");
		assert.equal(count("project_file"), 1);
	});

	it("keeps a coded refusal on the card and in the queue without guessing the cause", async () => {
		printer.mode = "error-code";
		const item = await queue();
		await approve(item);
		await status(item, "done", 20);
		assert.equal(await state(item), HELD);
		assert.match((await card(item)).note, /05024007/);
		assert.match((await use("queue_overview")).text, /05024007/);
		assert.doesNotMatch((await card(item)).note, /Developer Mode/);
		assert.equal(count("project_file"), 1);
	});

	it("holds the job again when the printer refuses it", async () => {
		printer.mode = "refuses";
		const item = await queue();
		await approve(item);
		await status(item, "done");
		assert.equal(await state(item), HELD);
		assert.match((await ask<string[]>("heard")).join(), /LAN Only Mode.*Developer Mode/);
		assert.match((await card(item)).note, /LAN Only Mode.*Developer Mode/);
		assert.equal((await card(item)).code, "control-blocked");
		// A print from before there were codes gets its own when the studio starts.
		await ask("age", {});
		assert.equal((await card(item)).code, undefined);
		await kill();
		await open();
		assert.equal((await card(item)).code, "control-blocked");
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
		const { prints } = JSON.parse((await use("recall_prints", { design_id: "hook" })).text);
		assert.deepEqual(
			prints.map(({ job_id, result }: { job_id: string; result: string }) => [job_id, result]),
			[
				[last, "failed"],
				[first, "worked"],
			],
		);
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

	it("prints a file in several colors from the spools on the card, and asks again when any of them changed", async () => {
		const spool = (id: number, tray_color: string) => ({ id: String(id), tray_type: "PLA", tray_info_idx: "GFA00", tray_color });
		const { ams } = printer.report.ams;
		const before = ams[0].tray;
		try {
			ams[0].tray = [spool(0, "FF0000FF"), spool(1, "0000FFFF"), spool(2, "FFFFFFFF"), { id: "3" }];
			await printer.say({}, true);
			const filaments = [
				{ tray: 2, color: "#FFFFFF", grams: 2, design: ["#fafafa"] },
				{ tray: 0, color: "#FF0000", grams: 1, design: ["#d8232a", null] },
			];
			const item = await queue({ filaments, colorCost: { minutes: 5, grams: 1 } });
			// The second one, which the file starts without.
			const job = await request(item);
			assert.deepEqual((await card(item)).facts.spools, [
				{ design: "#fafafa", tray: 2, name: "AMS A3", color: "#FFFFFF" },
				{ design: "#d8232a", tray: 0, name: "AMS A1", color: "#FF0000" },
				{ design: null, tray: 0, name: "AMS A1", color: "#FF0000" },
			]);
			printer.onUpload = () => {
				ams[0].tray[0] = spool(0, "00FF00FF");
			};
			await ask("decide", { job, allow: true });
			await status(item, "done");
			assert.equal((await card(item)).note, "Changed after approval");
			assert.equal(printer.starts.length, 0);
			printer.onUpload = undefined;
			ams[0].tray[0] = spool(0, "FF0000FF");
			await printer.say({}, true);
			await until("the studio sees the red spool", async () =>
				JSON.parse((await use("get_printer_status", { printer_id: 1 })).text)[0].trays.some(({ color }: { color: string }) => color === "#FF0000"),
			);
			await approve(item);
			await status(item, "printing");
			assert.deepEqual([printer.starts[0]!.use_ams, printer.starts[0]!.ams_mapping], [true, [2, 0]]);
			assert.deepEqual(printer.starts[0]!.ams_mapping2, [
				{ ams_id: 0, slot_id: 2 },
				{ ams_id: 0, slot_id: 0 },
			]);

			// Nor does it queue a file whose colors aren't loaded.
			filaments[1]!.color = "#123456";
			const id = await ask<number>("file", { name: "other.gcode.3mf", data: "other", facts: { ...P1S, filaments } });
			const { text, isError } = await use("add_to_queue", { library_file_id: id, printer_id: 1 });
			assert.ok(isError && /doesn't have the spools/.test(text), text);
		} finally {
			ams[0].tray = before;
		}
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

	it("takes the printer's tools away when its last printer is removed", async () => {
		const base = [
			"search",
			"execute",
			"find_commands",
			"call_command",
			"batch",
			"inspect_design",
			"measure",
			"body_topology",
			"screenshot",
			"skill_reference",
			"list_designs",
			"new_design",
			"open_design",
			"set_colors",
			"save_version",
			"go_to_version",
			"ask_dimensions",
			"remember_preference",
			"note_project",
			"ask_markup",
			"offer_project",
			"offer_race",
			"suggest_replies",
			"sleep",
			"cancel_sleep",
			"notify_user",
		];
		const connected = [...base, "pause_print", "cancel_pause", "control_printer", "camera_snapshot", "request_print"];
		assert.deepEqual(await ask<string[]>("tools"), connected);
		const methods = await use("search", { query: "api" });
		assert.match(methods.text, /studio.add_to_queue/);
		for (const method of ["assess_print", "optimize_print", "recall_prints", "prepare_print"]) assert.ok(JSON.parse(methods.text).includes("studio." + method));
		assert.doesNotMatch(methods.text, /request_print|control_printer|pause_print|start_print/);
		const schema = await use("search", { query: "studio.slice_model" });
		const [slice] = JSON.parse(schema.text);
		assert.equal(slice.parameters.properties.estimate_only.type, "boolean");
		const invalid = await use("execute", { code: `return await studio.add_to_queue({library_file_id:1, start:true})` });
		assert.equal(invalid.isError, true);
		assert.match(invalid.text, /start/);
		for (const name of ["request_print", "control_printer", "pause_print", "start_print"]) {
			assert.equal((await use("execute", { code: `return await studio.${name}({})` })).isError, true);
		}
		connect();
		assert.deepEqual(await ask<string[]>("tools"), base);
		assert.doesNotMatch((await use("search", { query: "api" })).text, /studio\.(add_to_queue|assess_print|optimize_print|recall_prints|prepare_print)/);
		connect(printer);
		assert.deepEqual(await ask<string[]>("tools"), connected);
		writeFileSync(join(studio.data, "printers.json"), "{");
		assert.deepEqual(await ask<string[]>("tools"), base);
	});

	it(
		"slices a pause in, shows it on the card, and waits at that layer for the person to resume",
		{ skip: !hasSlicer() && "the slicer isn't installed" },
		async () => {
			const model = await ask<number>("file", { name: "tag.stl", path: new URL("../web/verify/fixtures/block.stl", import.meta.url).pathname });
			// 10 mm of 0.2 mm layers: 2.5 mm is first reached by layer 13.
			const sliced = await use("slice_model", {
				file_id: model,
				mode: "standard",
				filament_presets: ["Generic PLA"],
				printer: "Bambu Lab P1S 0.4 nozzle",
				// The reason is kept as one short line, whatever the agent wrote.
				pauses: [{ height_mm: 2.5, reason: " load the white  filament. " }],
			});
			assert.equal(sliced.isError, false, sliced.text);
			const { library_file_id, pauses } = JSON.parse(sliced.text);
			assert.deepEqual(
				pauses.map(({ layer, height_mm, reason }: { layer: number; height_mm: number; reason: string }) => [layer, height_mm, reason]),
				[[13, 2.6, "Load the white filament"]],
			);
			const queued = await use("add_to_queue", { library_file_id, printer_id: 1 });
			const item = JSON.parse(queued.text).queue_item_id;
			const job = await request(item);
			assert.deepEqual((await card(item)).facts.pauses, [{ layer: 13, minutes: pauses[0].minutes_after_start, reason: "Load the white filament" }]);
			await ask("decide", { job, allow: true });
			await status(item, "printing");
			const sent = zipEntries(printer.files.get(printer.starts[0]!.file)!).find(({ name }) => name === "Metadata/plate_1.gcode")!;
			assert.match(unzip(sent).toString(), /^M73 L13\n.*\n; PAUSE_PRINTING\nM400 U1$/m);

			await printer.say({ layer_num: 11, total_layer_num: 50, mc_remaining_time: 9 });
			await until("the Printing page shows the pause ahead", async () => (await printing())?.pauses?.[0]?.layer === 13);
			assert.equal((await printing())!.pauses![0]!.id, undefined, "a sliced pause can't be cancelled");
			assert.match((await ask<{ error: string }>("resume", { printer: 1 })).error, /isn't waiting at a planned pause/);

			// What the printer does at the pause G-code: it has started layer 13 and waits.
			await printer.say({ gcode_state: "PAUSE", layer_num: 13 });
			await until("the card says why it paused", async () => (await card(item)).note === WAITING);
			const waiting = (await printing())!;
			assert.deepEqual([waiting.halted, waiting.note, waiting.printerId, waiting.pauses], ["planned", WAITING, 1, undefined]);
			await until("the chat hears what the pause is for", async () =>
				(await ask<string[]>("events")).some((text) => /before layer 13, as planned: Load the white filament\./.test(text)),
			);
			await wait(500);
			assert.equal(count("resume"), 0, "nothing resumes by itself");
			assert.deepEqual(await ask("resume", { printer: 1 }), {});
			assert.equal(count("resume"), 1);
			assert.equal(count("pause"), 0, "the file paused itself");
			assert.equal(printer.starts.length, 1);
		},
	);

	it("pauses a running print once when it reaches a scheduled layer, and lets the page cancel another", async () => {
		await outside();
		await until("the studio sees the print", async () => (await printing())?.title === "vase");
		const first = await schedule({ layer: 9 });
		const second = await schedule({ layer: 12, reason: "Put the magnets in" });
		assert.equal(first.layer, 9);
		// Without the file, the 80 minutes left are spread over the 40 layers left.
		assert.equal(first.minutes_from_now, 8);
		assert.match(first.clock!, /^\d\d:\d\d$/);
		assert.deepEqual(
			(await printing())!.pauses!.map(({ layer, id, reason }) => [layer, id, reason]),
			[
				[9, first.pause_id, undefined],
				[12, second.pause_id, "Put the magnets in"],
			],
		);
		assert.deepEqual(await ask("cancelPause", { pause: second.pause_id }), {});
		assert.match((await ask<{ error: string }>("cancelPause", { pause: second.pause_id })).error, /isn't waiting/);

		await reach(8);
		assert.equal(count("pause"), 0);
		await reach(9);
		await until("the printer is told to pause", async () => count("pause") === 1);
		// The printer goes on reporting layers before its pause shows, and a person may resume and go on.
		await reach(9);
		await reach(10);
		await reach(12);
		await reach(13);
		assert.equal(count("pause"), 1, "it pauses once, and not for the cancelled one");
		await reach(9, { gcode_state: "PAUSE" });
		await until("the page shows that it waits as planned", async () => (await printing())?.halted === "planned");
		// Nobody said what the pause at layer 9 is for.
		assert.equal((await printing())!.note, "Paused as planned. Resume when you are ready");
		assert.equal(count("resume"), 0);
		assert.equal(printer.starts.length, 0);
	});

	it("turns a time into a layer, and keeps a scheduled pause across a restart without sending it twice", async () => {
		await outside();
		await until("the studio sees the print", async () => (await printing())?.title === "vase");
		// 30 minutes are 15 of the 40 layers left.
		const { layer } = await schedule({ after_minutes: 30 });
		assert.equal(layer, 20);
		assert.match((await use("pause_print", { printer_id: 1, layer: 4 })).text, /on layer 5 already/);
		assert.match((await use("pause_print", { printer_id: 1, layer: 50 })).text, /45 layers/);

		await kill();
		await reach(20);
		await open();
		await until("the restarted studio pauses it", async () => count("pause") === 1);
		await kill();
		await open();
		await reach(21);
		await wait(1_000);
		assert.equal(count("pause"), 1, "a restart doesn't send it again");
		assert.equal(count("resume"), 0);
	});

	it("wakes the chat once, at the time the agent set, with its note and what the printer does then, also after a restart", async () => {
		await kill();
		// A minute of 400 ms.
		const quick = { SLEEP_MINUTE_MS: "400" };
		await open(quick);
		await outside();
		await until("the studio sees the print", async () => (await printing())?.title === "vase");
		const woke = async () => (await ask<string[]>("events")).filter((text) => text.startsWith("Came back"));
		const sleep = async (args: object, chat?: string) => {
			const { text, isError } = await ask<{ text: string; isError: boolean }>("use", { tool: "sleep", args, chat });
			assert.equal(isError, false, text);
			return JSON.parse(text) as { in_minutes: number; note: string; replaced_wake_up?: string; wakes_at: string; time_zone: string };
		};
		assert.match((await use("sleep", { note: "no time" })).text, /one of minutes or at/);
		assert.match((await use("sleep", { minutes: 5, at: "18:30", note: "two times" })).text, /one of minutes or at/);
		assert.match((await use("cancel_sleep")).text, /No wake-up waits/);

		// A chat has one wake-up: the second replaces the first, which then wakes nobody.
		assert.equal((await sleep({ minutes: 4, note: "look at the brim" })).replaced_wake_up, undefined);
		const second = await sleep({ minutes: 9, note: " look at the\n first layer " });
		assert.deepEqual([second.replaced_wake_up, second.note, second.in_minutes], ["look at the brim", "look at the first layer", 9]);
		// Another chat's wake-up is its own.
		await sleep({ minutes: 9, note: "remind them of the spool" }, "other");

		await kill();
		await open(quick);
		await until("the restarted studio wakes the chat", async () => (await woke()).length > 0, 15);
		await until("the other chat woke too", async () => (await ask<string[]>("events", { chat: "other" })).includes("Came back: remind them of the spool"));
		await wait(1_500);
		assert.deepEqual(await woke(), ["Came back: look at the first layer"]);
		// The agent gets its note, and what the printer does at that moment rather than when it went to sleep.
		const [heard] = (await ask<string[]>("heard")).filter((text) => text.includes("You set a wake-up"));
		assert.match(heard!, /^"\[Studio event\] You set a wake-up \d+ min ago, and it is \d\d:\d\d \(.+\) now.*\. Your note: \\"look at the first layer\\"\\n/);
		assert.match(heard!, /\\"printing\\":\\"vase\\",\\"progress\\":\d+,\\"minutes_left\\":80,\\"layer\\":5,\\"layers\\":45/);
		assert.match(heard!, /No other wake-up waits/);
		assert.doesNotMatch(heard!, /trays/);

		// A cancelled one wakes nobody, and waking sent the printer nothing.
		await sleep({ minutes: 2, note: "look once more" });
		assert.match((await use("cancel_sleep")).text, /Cancelled/);
		await wait(1_500);
		assert.deepEqual(await woke(), ["Came back: look at the first layer"]);
		assert.deepEqual(printer.commands, []);
		assert.equal(printer.starts.length, 0);
	});

	it("reads a wake-up's clock time on the clock of the browser the user chats from", async () => {
		const zone = "Pacific/Kiritimati";
		const at = new Date(Date.now() + 90 * 60_000).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
		const set = await ask<{ text: string; isError: boolean }>("use", { tool: "sleep", args: { at, note: "see how far it is" }, zone });
		assert.equal(set.isError, false, set.text);
		const { wakes_at, time_zone, in_minutes } = JSON.parse(set.text);
		assert.deepEqual([wakes_at, time_zone], [at, zone]);
		assert.ok(in_minutes >= 89 && in_minutes <= 91, `${in_minutes} min isn't an hour and a half`);
		assert.match((await use("sleep", { at: "25:00", note: "never" })).text, /HH:MM/);
		assert.match((await use("cancel_sleep")).text, /Cancelled/);
	});

	it("reads a clock time on the clock of the browser the user chats from, and on the studio's without one", async () => {
		await outside();
		await until("the studio sees the print", async () => (await printing())?.title === "vase");
		// Fourteen hours ahead of UTC, so a time read on the wrong clock lands far beyond the print's end.
		const zone = "Pacific/Kiritimati";
		const clock = (minutes: number) =>
			new Date(Date.now() + minutes * 60_000).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
		const at = clock(30);
		const read = await ask<{ text: string; isError: boolean }>("use", { tool: "pause_print", args: { printer_id: 1, at }, zone });
		assert.equal(read.isError, false, read.text);
		const pause = JSON.parse(read.text);
		// 30 minutes are 15 of the 40 layers left, and the answer says when on the user's clock.
		assert.equal(pause.layer, 20);
		assert.equal(pause.time_zone, zone);
		assert.ok([at, clock(31)].includes(pause.clock), `${pause.clock} isn't about ${at}`);

		// A chat without a browser's zone, such as an MCP client's, is on the studio's clock.
		const studioZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		assert.notEqual(studioZone, zone);
		assert.match((await ask<{ text: string }>("use", { tool: "pause_print", args: { printer_id: 1, at }, chat: "mcp" })).text, /45 layers/);
		const fallback = await ask<{ text: string }>("use", { tool: "pause_print", args: { printer_id: 1, layer: 30 }, chat: "mcp" });
		assert.equal(JSON.parse(fallback.text).time_zone, studioZone);
	});

	it("drops a scheduled pause when its print ends, so the next print isn't paused", async () => {
		await outside();
		await until("the studio sees the print", async () => (await printing())?.title === "vase");
		await schedule({ layer: 20 });
		await reach(19, { gcode_state: "FINISH" });
		await printer.say({ gcode_state: "RUNNING", subtask_id: "78", subtask_name: "cup", layer_num: 25 });
		await wait(1_000);
		assert.equal(count("pause"), 0);
		assert.equal((await printing())?.pauses, undefined);
	});

	it("controls the printer without an approval, but can't start it", async () => {
		for (const [tool, args] of [
			["pause_print", {}],
			["control_printer", { command: "light on" }],
			["control_printer", { command: "speed sport" }],
			["control_printer", { command: "resume" }],
			["control_printer", { command: "stop" }],
		] as const) {
			assert.equal((await use(tool, { printer_id: 1, ...args })).isError, false, tool);
		}
		assert.deepEqual(printer.commands, ["pause", "ledctrl", "print_speed", "resume", "stop"]);
		// A command it doesn't have, such as one that would start a print, never reaches the printer.
		assert.equal((await use("control_printer", { printer_id: 1, command: "start" })).isError, true);
		assert.equal(printer.commands.length, 5);
		assert.equal(printer.starts.length, 0);
	});
});
