import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { compile, obj } from "@earendil-works/pi-schema";
import type { Verification } from "../src/api.ts";
import { PRINTER } from "../src/presets.ts";
import { hasSlicer } from "../src/profiles.ts";
import { slice, type SliceJob } from "../src/slicer.ts";
import { checkToolpaths } from "../src/check-slice.ts";
import { toolpathFields, type ToolpathTargets } from "../src/toolpaths.ts";

const block = readFileSync(new URL("../web/verify/fixtures/block.stl", import.meta.url));
const job: SliceJob = { printer: PRINTER, mode: "standard", filament: "Generic PLA", plate: "Textured PEI Plate" };
const verification = (toolpaths: NonNullable<ToolpathTargets["toolpaths"]>): Verification => ({ engine: "SolidCraft", checks: [], targets: { toolpaths } });
const walls = { name: "Clip root", kind: "walls" as const, at: [2, 0, 1], size: [16, 1.3, 7], lines: 2, along: "x" as const };

it("accepts bounded named model regions and requires wall direction", () => {
	const schema = compile(obj(toolpathFields));
	assert.ok(schema.check({ toolpaths: [walls] }));
	assert.ok(!schema.check({ toolpaths: [{ ...walls, along: "?" }] }));
	assert.ok(!schema.check({ toolpaths: [{ ...walls, lines: 0 }] }));
	assert.ok(!schema.check({ toolpaths: [{ ...walls, size: [1, -1, 1] }] }));
	assert.ok(!schema.check({ toolpaths: Array(13).fill(walls) }));
});

it("counts continuous walls once even if they are split into several moves or retraced", () => {
	const check = (extrusion: string) => {
		const gcode = Buffer.from(["M83", "; CHANGE_LAYER", "; Z_HEIGHT: 0.2", "; FEATURE: Inner wall", "; LINE_WIDTH: 0.4", "G1 X1 Y0.2", extrusion].join("\n"));
		return checkToolpaths(gcode, block, { space: [30, 20, 10] }, undefined, new Map([["extruder_offset", "0x0"]]), [
			{ ...walls, at: [2, 0, 0], size: [16, 1.3, 0.2] },
		])[0];
	};
	const first = "G1 X4 E1\nG1 X9 E1\nG1 X20 E1\n";
	assert.equal(check(first + "G1 Y0.7 E1\nG1 X1 E1").status, "pass");
	assert.equal(check(first + "G1 X1 E1").status, "warning");
	assert.equal(check(first + "G1 Y0.7 E1\nG1 X13 E1\nG1 X9\nG1 X1 E1").status, "warning");
	assert.equal(check(first + "G1 Y0.7 E1\nG1 X13 E1\nG1 E-0.3\nG1 E0.3\nG1 X1 E1").status, "warning");
	assert.equal(check(first + "G1 Y0.7\n; FEATURE: Sparse infill\nG1 X1 E1").status, "warning");
});

function box(at: number[], size = [30, 20, 10]) {
	const moved = Buffer.from(block);
	for (let i = 84; i < moved.length; i += 50)
		for (let corner = i + 12; corner < i + 48; corner += 12)
			for (const axis of [0, 1, 2]) {
				const offset = corner + axis * 4;
				moved.writeFloatLE(at[axis] + (size[axis] * moved.readFloatLE(offset)) / [30, 20, 10][axis], offset);
			}
	return moved;
}

const moved = box([20, -5, 50]);
function withPart(part: Buffer) {
	const together = Buffer.concat([moved, part.subarray(84)]);
	together.writeUInt32LE((together.length - 84) / 50, 80);
	return together;
}

describe("the actual Bambu toolpaths", { skip: !hasSlicer() && "the slicer isn't installed" }, () => {
	it("checks the original region after moving and turning twice on a printer with nozzle offset", async () => {
		const { toolpaths } = await slice(moved, "clip", {
			...job,
			rotation: [90, 0, 90],
			verification: verification([
				{ ...walls, at: [22, 1, 50], size: [16, 7, 1.3] },
				{ name: "Slide", kind: "clear", at: [21, -5, 48], size: [28, 5, 1.8] },
				{ name: "Tab", kind: "material", at: [22, 0, 59.7], size: [16, 7, 0.3] },
			]),
		});
		assert.deepEqual(
			toolpaths?.map((c) => c.status),
			["pass", "pass", "pass"],
		);
		assert.match(toolpaths![0].detail, /2 continuous wall lines across 35 layers/);
	});

	it("refuses a filled clearance even when the centreline stays outside the box", async () => {
		const gap = { name: "Lid gap", at: [6, 0.02, 1], size: [8, 0.05, 5], kind: "clear" as const };
		await assert.rejects(slice(block, "block", { ...job, verification: verification([gap]) }), /Lid gap.*layer/i);
	});

	it("distinguishes a dropped tab and a fused gap from a printable gap", async () => {
		const tab = { name: "Tab", kind: "material" as const, at: [52, 0.7, 50], size: [4, 0.6, 4] };
		await assert.rejects(slice(withPart(box([51, 1, 50], [6, 0.06, 5])), "clip", { ...job, verification: verification([tab]) }), /Tab.*no model extrusion/);
		const gap = { name: "Pivot", kind: "clear" as const, at: [50.001, 1, 51], size: [0.018, 6, 3] };
		await assert.rejects(slice(withPart(box([50.02, -5, 50], [6, 20, 5])), "hinge", { ...job, verification: verification([gap]) }), /Pivot.*plastic enters/);
		const { toolpaths } = await slice(withPart(box([50.6, -5, 50], [6, 20, 5])), "hinge", {
			...job,
			verification: verification([{ ...gap, at: [50.1, 1, 51], size: [0.4, 6, 3] }]),
		});
		assert.equal(toolpaths?.[0].status, "pass");
	});

	it("locates generated support in an inaccessible channel at a 20 degree tilt", async () => {
		const supports: SliceJob = { ...job, rotation: [0, 20, 0], settings: { enable_support: "1" } };
		const channel = { name: "Cable channel", kind: "no_support" as const, at: [0, 0, -12], size: [30, 20, 11.8] };
		await assert.rejects(slice(block, "block", { ...supports, verification: verification([channel]) }), /Cable channel.*support enters/);
		await assert.rejects(
			slice(block, "block", { ...supports, verification: { engine: "SolidCraft", checks: [], targets: { support_free: true } } }),
			/support-free/,
		);
	});

	it("slices a version saved without meeting a requirement, and warns of it", async () => {
		const lacking = (kind: "toolpath" | "overhang", detail: string, targets: Verification["targets"]): Verification => ({
			engine: "SolidCraft",
			checks: [{ kind, status: kind === "toolpath" ? "unknown" : "warning", detail, unmet: true }],
			targets,
		});
		const root = await slice(block, "block", { ...job, verification: lacking("toolpath", "Too few walls.", { toolpaths: [{ ...walls, lines: 3 }] }) });
		assert.match(root.facts.warnings!.join(), /Clip root.*2 continuous wall lines/);
		const supports: SliceJob = { ...job, rotation: [0, 20, 0], settings: { enable_support: "1" } };
		await slice(block, "block", { ...supports, verification: lacking("overhang", "2 faces beyond 45°.", { support_free: true }) });
		// Another requirement than the known one still stops it.
		await assert.rejects(
			slice(block, "block", { ...job, verification: lacking("overhang", "2 faces beyond 45°.", { toolpaths: [{ ...walls, lines: 3 }] }) }),
			/Clip root/,
		);
	});

	it("refuses too few walls and an uncheckable wall axis", async () => {
		await assert.rejects(slice(block, "block", { ...job, verification: verification([{ ...walls, lines: 3 }]) }), /Clip root.*2 continuous wall lines.*3/);
		await assert.rejects(slice(block, "block", { ...job, rotation: [0, 90, 0], verification: verification([walls]) }), /Clip root.*flat/);
	});

	it("rechecks the loaded material and orientation even when the CAD check passed", async () => {
		const saved: Verification = {
			engine: "SolidCraft",
			checks: [{ kind: "mechanics", status: "pass", detail: "Original orientation in PETG." }],
			mechanicalParameters: [
				{ name: "arm", value: 20 },
				{ name: "wall", value: 2 },
				{ name: "catch", value: 1.3 },
			],
			targets: {
				mechanics: [{ kind: "snap", name: "Catch", axis: "x", length: "arm", thickness: "wall", travel: "catch", material: "PETG", repeated: false }],
			},
		};
		await assert.rejects(slice(block, "block", { ...job, verification: saved }), /Catch.*PLA.*lengthen/);
		await assert.rejects(slice(block, "block", { ...job, rotation: [0, 90, 0], verification: saved }), /Catch.*layers/);
	});
});
