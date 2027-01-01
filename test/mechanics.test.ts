import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { compile, obj } from "@earendil-works/pi-schema";
import { command, inspect, measurePrintable } from "../src/cad.ts";
import type { Verification } from "../src/api.ts";
import { PRINTER } from "../src/presets.ts";
import { hasSlicer } from "../src/profiles.ts";
import { unmet } from "../src/requirements.ts";
import { slice } from "../src/slicer.ts";
import { checkMechanics, mechanicalFields, type MechanicalTargets, snapCoverage } from "../src/mechanics.ts";

const clip = {
	kind: "snap",
	name: "Lid clip",
	axis: "x",
	length: "arm",
	thickness: "wall",
	travel: "catch_depth",
	material: "PLA",
	repeated: false,
} as const;
const parameters = (values: Record<string, number>) => Object.entries(values).map(([name, value]) => ({ name, value }));
const arm = parameters({ arm: 20, wall: 2, catch_depth: 1.3 });

it("checks a cantilever against the chosen filament, duty and orientation of the slice", () => {
	const targets = { mechanics: [clip] };
	const [pla] = checkMechanics(targets, arm);
	assert.equal(pla.status, "warning");
	assert.match(pla.detail, /0.98%/);
	assert.match(pla.detail, /20.58 mm/);
	assert.equal(checkMechanics(targets, arm, "Generic PETG @BBL P1S")[0].status, "pass");
	assert.equal(checkMechanics(targets, arm, "Bambu PETG Basic @BBL P1S")[0].status, "pass");
	assert.equal(checkMechanics({ mechanics: [{ ...clip, axis: [1, 1, 0] }] }, arm, "PETG")[0].status, "pass");
	assert.equal(checkMechanics({ mechanics: [{ ...clip, axis: [0, 0, 0] }] }, arm, "PETG")[0].status, "unknown");
	assert.equal(checkMechanics({ mechanics: [{ ...clip, repeated: true }] }, arm, "PETG")[0].status, "warning");
	assert.equal(checkMechanics(targets, arm, "PETG", [90, 0, 45])[0].status, "pass");
	assert.match(checkMechanics(targets, arm, "PETG", [0, 90, 0])[0].detail, /layers/);
	assert.equal(checkMechanics(targets, arm, "PETG", [0, 180, 90])[0].status, "pass");
	assert.equal(checkMechanics(targets, arm, "PETG-CF")[0].status, "unknown");
	assert.equal(checkMechanics(targets, arm, "PA")[0].status, "unknown");
	assert.equal(checkMechanics({ mechanics: [{ ...clip, kind: "flexure", material: "PA", strain_percent: 1 }] }, arm)[0].status, "pass");
	assert.equal(checkMechanics({ mechanics: [{ ...clip, material: "PA", strain_percent: 1 }] }, arm, "TPU")[0].status, "unknown");
});

it("never substitutes a missing dimension or applies a thin beam approximation to a stub", () => {
	for (const arm of [undefined, 0, Infinity, NaN]) {
		const [result] = checkMechanics({ mechanics: [clip] }, parameters({ wall: 2, catch_depth: 1, ...(arm === undefined ? {} : { arm }) }));
		assert.equal(result.status, "unknown");
		assert.match(result.detail, /arm/);
	}
	const [short] = checkMechanics({ mechanics: [clip] }, parameters({ arm: 12, wall: 2, catch_depth: 0.1 }));
	assert.equal(short.status, "warning");
	assert.match(short.detail, /20 mm/);
});

it("checks radial play and counterbored hardware against the actual CAD dimensions", () => {
	const pivot = { kind: "hinge", name: "Pivot", pin: "pin", bore: "hole", clearance: 0.2, max_clearance: 0.25 } as const;
	const screw = {
		kind: "fastener",
		name: "Screw",
		shank: "pin",
		bore: "hole",
		clearance: 0.2,
		seat: { head: "head", height: "head_height", diameter: "seat", depth: "seat_depth" },
	} as const;
	const sizes = { pin: 3, hole: 3.4, head: 6, head_height: 3, seat: 6.4, seat_depth: 3 };
	const test = (change: Partial<typeof sizes>) => checkMechanics({ mechanics: [pivot, screw] }, parameters({ ...sizes, ...change }));
	assert.deepEqual(
		test({}).map((c) => c.status),
		["pass", "pass"],
	);
	assert.deepEqual(
		test({ hole: 3.2 }).map((c) => c.status),
		["warning", "warning"],
	);
	assert.deepEqual(
		test({ hole: 3.6 }).map((c) => c.status),
		["warning", "pass"],
	);
	assert.match(test({ seat: 6.3 })[1].detail, /6.4 mm/);
	assert.match(test({ seat_depth: 2 })[1].detail, /3 mm/);
	assert.equal(test({ hole: 6 })[1].status, "warning");
});

it("checks shaft spacing and tooth size, compression and available gland volume", () => {
	const mechanics: MechanicalTargets["mechanics"] = [
		{ kind: "gear", name: "Spur pair", module: "module", driver: 20, driven: 30, spacing: "centres", backlash: "play" },
		{ kind: "seal", name: "Lid", cord: "section", depth: "gap", width: "groove", min_squeeze: 15, max_squeeze: 25, max_fill: 85 },
	];
	const sizes = { module: 1, centres: 25, play: 0.2, section: 2, gap: 1.6, groove: 2.5 };
	const test = (change: Partial<typeof sizes>) => checkMechanics({ mechanics }, parameters({ ...sizes, ...change }));
	assert.deepEqual(
		test({}).map((c) => c.status),
		["pass", "pass"],
	);
	assert.match(test({ centres: 30 })[0].detail, /25 mm/);
	assert.equal(test({ module: 0.3, centres: 7.5 })[0].status, "warning");
	assert.equal(test({ gap: 1.4 })[1].status, "warning");
	assert.equal(test({ gap: 1.8 })[1].status, "warning");
	assert.equal(test({ groove: 2 })[1].status, "warning");
	const schema = compile(obj(mechanicalFields));
	assert.ok(schema.check({ mechanics: [clip, ...mechanics] }));
	assert.ok(!schema.check({ mechanics: [{ ...clip, length: 30 }] }));
	assert.ok(!schema.check({ mechanics: [{ ...clip, axis: "?" }] }));
});

const data = (process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "brozzle-mechanics-")));
after(() => rm(data, { recursive: true, force: true }));
const { oneAtATime, withCad, writeVersion, DESIGNS, versionNumbers } = await import("../src/designs.ts");
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
it("recomputes the snap from a SolidCraft rebuild, keeping the required hook travel", { skip: !hasCad && "No SolidCraft" }, async () => {
	await oneAtATime(() =>
		withCad(async (client) => {
			for (const [name, value] of Object.entries({ arm: 20, wall: 2, catch_depth: 2 }))
				await command(client, "parameters.add", { name, expression: value + " mm" });
			await command(client, "solid.box", { length: 5, width: 14, height: 6, corner: [0, 0, 0] });
			await command(client, "plastic.snap_fit", {
				position: [5, 7, 3],
				direction: [1, 0, 0],
				hook: [0, 1, 0],
				length: "arm",
				thickness: "wall",
				width: 6,
				catch_depth: "catch_depth",
				catch_length: 4,
			});
			const { snapIds } = await inspect(client);
			assert.equal(snapIds.length, 1);
			assert.match((await snapCoverage(client, snapIds))[0].detail, /snap check/);
			assert.equal((await snapCoverage(client, snapIds, { mechanics: [{ ...clip, axis: "y" }] }))[0].status, "warning");
			assert.equal((await snapCoverage(client, snapIds, { mechanics: [{ ...clip, travel: "arm" }] }))[0].status, "warning");
			assert.deepEqual(await snapCoverage(client, snapIds, { mechanics: [{ ...clip, axis: [-1, 0, 0] }] }), []);
			const review = async (report: Verification) => {
				const errors = unmet(report);
				if (errors.length) throw Error(errors.map((c) => c.detail).join(" "));
			};
			const part = { name: "Latch", kind: "one-off" as const, note: "", design: null, review };
			const targets = { mechanics: [clip] };
			await assert.rejects(writeVersion(client, part), /snap check/);
			await assert.rejects(writeVersion(client, { ...part, targets }), /strain/);
			assert.deepEqual(await versionNumbers("latch"), []);
			assert.deepEqual(await measurePrintable(client), [25, 14, 6]);
			await command(client, "parameters.change", { changes: { arm: "26 mm" } });
			assert.deepEqual(await measurePrintable(client), [31, 14, 6]);
			const { design, verification } = await writeVersion(client, { ...part, targets });
			assert.equal(verification.checks.find((c) => c.kind === "mechanics")?.status, "pass");
			if (hasSlicer()) {
				assert.match(verification.checks.find((c) => c.kind === "toolpath")!.detail, /Reference slice.*PLA/);
				const stl = await readFile(join(DESIGNS, design, "v1", "model.stl"));
				const job = { printer: PRINTER, mode: "standard" as const, filament: "Generic PLA", plate: "Textured PEI Plate", verification };
				assert.equal((await slice(stl, "Latch", job)).facts.filamentType, "PLA");
				await assert.rejects(slice(stl, "Latch", { ...job, rotation: [0, 90, 0] }), /arm crosses layers/);
			}
			await command(client, "timeline.suppress", { feature: snapIds[0], suppressed: true });
			assert.deepEqual((await inspect(client)).snapIds, []);
		}),
	);
});
