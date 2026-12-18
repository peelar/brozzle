import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PRINTER } from "../../src/presets.ts";
import { parseGcode } from "../src/slicing/gcode.ts";
import { project, type SliceSettings, stlCorners } from "../../src/project.ts";

const block = await readFile(new URL("../verify/fixtures/block.stl", import.meta.url));
const settings: SliceSettings = { profile: PRINTER, mode: "standard", filament: "PLA", supports: false };
const parse = (...lines: string[]) => parseGcode(new TextEncoder().encode(lines.join("\n")));

test("layers hold printed lines only, with their kind and height", () => {
	const layers = parse(
		"M83",
		"; FEATURE: Outer wall",
		"G1 X5 Y5 E9", // Priming, before the first layer.
		"; CHANGE_LAYER",
		"; Z_HEIGHT: 0.2",
		"G1 X0 Y0",
		"; FEATURE: Outer wall",
		"G1 X10 Y0 E1",
		"G1 X10 Y10 E-1",
		"; FEATURE: Sparse infill",
		"G1 X0 Y0 E1",
		"; CHANGE_LAYER",
		"; Z_HEIGHT: 0.4",
		"G1 X1 Y1 E1",
	);
	assert.deepEqual(
		layers.map(({ z }) => z),
		[0.2, 0.4],
	);
	assert.deepEqual([...layers[0]!.lines], [0, 0, 10, 0, 10, 10, 0, 0]);
	assert.deepEqual([...layers[0]!.kinds], [0, 2]);
});

test("arcs go around their centre to where they end", () => {
	const [layer] = parse("M83", "; CHANGE_LAYER", "; Z_HEIGHT: 0.2", "; FEATURE: Inner wall", "G1 X10 Y0", "G3 X-10 Y0 I-10 J0 E1");
	const { lines } = layer!;
	assert.deepEqual(Array.from(lines.subarray(-2)), [-10, 0]);
	for (let at = 0; at < lines.length; at += 2) assert.ok(Math.abs(Math.hypot(lines[at]!, lines[at + 1]!) - 10) < 1e-4);
	assert.ok(Math.max(...lines.filter((_, at) => at % 2 === 1)) > 9.9, "the arc goes over the top");
});

test("a project names the profile and presets it is sliced with", () => {
	const text = Buffer.from(project(block, { ...settings, mode: "production", filament: "PETG", supports: true })).toString();
	const config = JSON.parse(/\{"printer_model".*?\}(?=PK)/s.exec(text)![0]) as Record<string, unknown>;
	assert.equal(config.printer_settings_id, PRINTER);
	assert.equal(config.print_settings_id, "0.08mm High Quality @BBL X1C");
	assert.deepEqual(config.filament_type, ["PETG"]);
	assert.equal(config.wall_loops, "4");
	assert.equal(config.enable_support, "1");
	assert.equal(stlCorners(block).length / 9, 116);
});

test("what doesn't fit or isn't known is refused before the slicer starts", () => {
	const huge = Buffer.from(block);
	huge.writeFloatLE(400, 84 + 12);
	assert.throws(() => project(huge, settings), /larger than the 256 x 256 x 250 mm/);
	assert.throws(() => project(block, { ...settings, profile: "Some other printer" }), /can't slice for Some other printer/);
	assert.throws(() => project(block.subarray(0, 100), settings), /no triangles/);
});
