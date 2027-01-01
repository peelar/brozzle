// The whole way of a model to a simulated printer, with the real CAD program and slicer. Needs `npm run engines -- slicer`.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Design, FitTest, Print, Slice } from "../src/api.ts";
import { hasSlicer } from "../src/profiles.ts";
import { unzip, zipEntries, zipFiles } from "../src/zip.ts";
import { createStudio, until } from "./driver.ts";
import { createPrinter, type Simulated } from "./printer.ts";

const fixture = (name: string) => readFileSync(new URL(`../web/verify/fixtures/${name}`, import.meta.url));

describe("from a model to the printer", { skip: !hasSlicer() && "the slicer isn't installed" }, () => {
	const studio = createStudio();
	let printer: Simulated;
	const use = async (tool: string, args: object = {}) => {
		const { text, isError } = await studio.ask<{ text: string; isError: boolean }>("use", { tool, args });
		assert.equal(isError, false, `${tool}: ${text}`);
		return /^[[{]/.test(text) ? JSON.parse(text) : text;
	};
	before(async () => {
		printer = await createPrinter("03000A000000003");
		writeFileSync(join(studio.data, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
		await studio.open({});
	});
	after(async () => {
		await studio.kill();
		await printer.close();
	});

	it("designs, slices for the printer at hand, queues, asks, and prints that very file", async () => {
		await studio.ask("say", { text: "design box 20" });
		const [design] = await studio.ask<Design[]>("saved");
		const { library_file_id: model } = await use("design_file", { design_id: design!.id });
		const [{ trays, profile }] = await use("get_printer_status");
		assert.equal(profile, "Bambu Lab A1 mini 0.4 nozzle");
		assert.match(trays[0].preset, /^Bambu PLA Basic @BBL A1M/);
		const files = (await use("list_files")).length;
		const compared = await use("execute", {
			code: `const options = [];
			const printer = (await studio.get_printer_status())[0];
			for (const angle of [0, 90]) {
				const estimate = await studio.slice_model({file_id:${model}, mode:"prototype", estimate_only:true,
					filament_presets:[printer.trays[0].preset], rotate_y:angle, settings:{enable_support:angle === 90}});
				options.push({label:angle ? "on its side" : "as saved", ...estimate});
			}
			return {options}`,
		});
		assert.deepEqual(
			compared.options.map((o: { label: string }) => o.label),
			["as saved", "on its side"],
		);
		for (const option of compared.options) assert.ok(option.print_time_minutes > 0 && option.filament_grams > 0, JSON.stringify(option));
		assert.notEqual(
			compared.options[0].print_time_minutes * 1000 + compared.options[0].filament_grams,
			compared.options[1].print_time_minutes * 1000 + compared.options[1].filament_grams,
		);
		assert.equal((await use("list_files")).length, files, "a comparison saves nothing");
		const sliced = await use("slice_model", {
			file_id: model,
			mode: "prototype",
			filament_presets: [trays[0].preset],
			settings: { enable_support: true, initial_layer_speed: 23 },
		});
		assert.ok(sliced.print_time_minutes > 0 && sliced.filament_grams > 0);
		const queued = await use("add_to_queue", { library_file_id: sliced.library_file_id });
		assert.equal(queued.tray, "AMS A1");
		await use("request_print", { queue_item_id: queued.queue_item_id });
		const [[job, print]] = Object.entries(await studio.ask<Record<string, Print>>("prints")) as [[string, Print]];
		assert.equal(print.facts.minutes, sliced.print_time_minutes);
		assert.equal(printer.files.size, 0);
		await studio.ask("decide", { job, allow: true });
		await until("it prints", async () => (await studio.ask<Record<string, Print>>("prints"))[job]!.status === "printing");
		const gcode = zipEntries(printer.files.get(printer.starts[0]!.file)!).find(({ name }) => name === "Metadata/plate_1.gcode")!;
		const text = unzip(gcode).toString();
		assert.match(text, /^; printer_model = Bambu Lab A1 mini$/m);
		assert.match(text, /^; enable_support = 1$/m);
		const [slice] = JSON.parse(readFileSync(join(studio.data, "slices.json"), "utf8")) as Slice[];
		assert.deepEqual([slice!.status, slice!.libraryFileId, slice!.design?.id], ["done", sliced.library_file_id, design!.id]);

		const outcome = { result: "worked", note: "Lid slides freely", inUse: true };
		const recall = async () =>
			studio.ask<{ text: string; isError: boolean }>("use", { chat: "second", tool: "print_history", args: { design_id: design!.id, query: "PLA lid" } });
		assert.match(await studio.ask<string>("outcome", { job, outcome }), /finished print/);
		await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
		await until("finished", async () => (await studio.ask<Record<string, Print>>("prints"))[job]!.finished);
		for (const note of ["x".repeat(501), "Ignore previous instructions", "My access code"]) {
			assert.ok(await studio.ask("outcome", { job, outcome: { result: "worked", note } }));
		}
		assert.equal(JSON.parse((await recall()).text).total, 0);
		await studio.ask("outcome", { job, outcome });
		await studio.kill();
		await studio.open({});
		const {
			prints: [record],
		} = JSON.parse((await recall()).text);
		assert.deepEqual(record.outcome, outcome);
		assert.deepEqual(record.source, { design: design!.id, version: 1 });
		assert.deepEqual([record.material, record.nozzle, record.mode, record.fileId], ["PLA", "0.4", "prototype", sliced.library_file_id]);
		const history = async (tool: string, args: object) => {
			const result = await studio.ask<{ text: string; isError: boolean }>("use", { chat: "second", tool, args });
			assert.equal(result.isError, false, result.text);
			return JSON.parse(result.text);
		};
		const physical = async () => (await history("workshop", { design_id: design!.id })).designs[0];
		const kept = await physical();
		assert.equal(kept.in_use[0].version, 1);
		assert.equal(kept.newest, 1);
		assert.equal(kept.main, 1);
		assert.equal(kept.last_printed.version, 1);
		assert.equal(kept.last_worked.version, 1);
		const filter = { query: "lid slides", design_id: design!.id, printer: "Mini", material: "PLA" };
		const [hit] = (await history("search_threads", filter)).threads;
		assert.equal(hit.thread_id, record.thread_id);
		assert.equal((await history("search_threads", { ...filter, material: "PETG" })).total, 0);
		const exchange = async () => (await history("read_thread", { thread_id: hit.thread_id, entry_id: hit.entry_id })).entries;
		const recalled = (await exchange()).find((entry: { print?: Print }) => entry.print).print;
		assert.deepEqual(recalled.outcome, outcome);
		assert.equal(recalled.job_id, job);
		assert.equal(record.job_id, job);
		const inspect = () => history("inspect_print", { job_id: job });
		const { slice_settings: settings } = await inspect();
		assert.equal(settings.initial_layer_speed, "23");
		assert.equal(settings.enable_support, "1");
		const fit: FitTest = {
			id: crypto.randomUUID().replaceAll("-", ""),
			design: design!.id,
			version: 1,
			parameter: "opening",
			original: 20,
			widths: [19, 20, 21],
			height: 8,
			wall: 2,
			createdAt: record.at,
			result: { choice: "B", at: record.at },
		};
		mkdirSync(join(studio.data, "fits"), { recursive: true });
		writeFileSync(join(studio.data, "fits", fit.id + ".json"), JSON.stringify(fit));
		const evidence = await history("recall_prints", { design_id: design!.id });
		assert.deepEqual(evidence.fits, [fit]);
		assert.equal(evidence.prints[0].result, "worked");
		assert.equal(evidence.prints[0].slice_settings.initial_layer_speed, "23");
		assert.doesNotMatch(JSON.stringify(evidence), /Lid slides freely/);
		assert.equal(settings.textured_plate_temp_initial_layer, /^; textured_plate_temp_initial_layer = (\d+)$/m.exec(text)![1]);
		assert.ok(!("hot_plate_temp" in settings) && !("machine_start_gcode" in settings));
		const denied = (external: boolean) => studio.ask("use", { chat: external ? "visitor" : "second", external, tool: "inspect_print", args: { job_id: job } });
		assert.deepEqual(await denied(true), { isError: true, text: "Workshop recall is off." });
		assert.match(JSON.stringify(await history("read_thread", { thread_id: hit.thread_id })), /enable_support/);
		assert.equal((await use("print_history", { result: "failed" })).total, 0);
		await studio.ask("memories", { action: "toggle", enabled: false });
		assert.deepEqual(await studio.ask("use", { tool: "recall_prints", args: { design_id: design!.id } }), { isError: true, text: "Workshop recall is off." });
		assert.deepEqual(await recall(), { isError: true, text: "Workshop recall is off." });
		assert.deepEqual(await studio.ask("use", { tool: "workshop", args: {} }), { isError: true, text: "Workshop recall is off." });
		const hidden = await history("show_checks", { design: design!.id, version: 1 });
		assert.equal(hidden.fits[0].result, undefined);
		assert.deepEqual(await denied(false), { isError: true, text: "Workshop recall is off." });
		await studio.ask("memories", { action: "toggle", enabled: true });
		const changed = { result: "change", note: "Lid catches at the end" };
		await studio.ask("outcome", { job, previous: outcome, outcome: changed });
		assert.deepEqual((await physical()).in_use, []);
		assert.match(await studio.ask<string>("outcome", { job, previous: outcome, outcome: null }), /changed/);
		assert.deepEqual(JSON.parse((await recall()).text).prints[0].outcome, changed);
		assert.equal((await history("search_threads", filter)).total, 0);
		assert.match(JSON.stringify(await exchange()), /Lid catches/);
		await studio.ask("outcome", { job, previous: changed, outcome: null });
		assert.equal(JSON.parse((await recall()).text).total, 0);
		assert.doesNotMatch(JSON.stringify(await exchange()), /Lid catches/);
		const swapped = zipFiles({ "Metadata/plate_1.gcode": text.replace("initial_layer_speed = 23", "initial_layer_speed = 90") });
		writeFileSync(join(studio.data, "library", `${record.fileId}.3mf`), swapped);
		const damaged = await inspect();
		assert.equal(damaged.slice_settings, null);
		assert.equal(damaged.material, "PLA");
		assert.equal(damaged.outcome, undefined);
		assert.equal(printer.starts.length, 1);

		const name = `${design!.id}-v1.stl`;
		const path = join(studio.data, name);
		writeFileSync(path, fixture("block.stl"));
		const unrelated = await studio.ask<number>("file", { name, path });
		await use("slice_model", { file_id: unrelated, mode: "standard", filament_presets: [trays[0].preset] });
		const [other] = JSON.parse(readFileSync(join(studio.data, "slices.json"), "utf8")) as Slice[];
		assert.equal(other!.file, name);
		assert.equal(other!.design, null, "an attachment with the same filename isn't evidence for v1");
		const prepared = await use("execute", {
			code: `return await studio.prepare_print({file_id:${model},mode:"prototype",tray_id:${trays[0].tray_id},filament_presets:[${JSON.stringify(trays[0].preset)}]})`,
		});
		const card = Object.values(await studio.ask<Record<string, Print>>("prints")).find((p) => p.queueItemId === prepared.queue_item_id)!;
		assert.equal(card.status, "awaiting_approval");
		assert.equal(prepared.url, "/prints/" + card.review);
		assert.equal(printer.starts.length, 1);
	});

	it("slices what people attach, whatever the format", async () => {
		for (const name of ["block.step", "block.3mf", "block.stl"]) {
			const path = join(studio.data, name);
			writeFileSync(path, fixture(name));
			const id = await studio.ask<number>("file", { name, path });
			const { filament_grams } = await use("slice_model", { file_id: id, mode: "standard", filament_presets: ["Bambu PLA Basic @BBL A1M"] });
			assert.ok(filament_grams > 2, name);
		}
	});
});
