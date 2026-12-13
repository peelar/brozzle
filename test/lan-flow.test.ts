// The whole way of a model to a simulated printer, with the real CAD program and slicer. Needs `npm run engines -- slicer`.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Design, Print, Slice } from "../src/api.ts";
import { hasSlicer } from "../src/profiles.ts";
import { unzip, zipEntries } from "../src/zip.ts";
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
		await studio.open({ BAMBUDDY_URL: "", BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "" });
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
		const sliced = await use("slice_model", { file_id: model, mode: "prototype", filament_presets: [trays[0].preset], settings: { enable_support: true } });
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
