import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Design, Draft } from "../src/api.ts";
import { combineRequirements } from "../src/requirements.ts";
import { createStudio } from "./driver.ts";

it("can fix a trial preset without dropping the critical region", () => {
	const trial = { printer: "Printer", filament: "Unknown", mode: "standard" as const };
	const toolpaths = [{ name: "Gasket channel", kind: "clear" as const, at: [0, 0, 0], size: [2, 2, 2] }];
	const corrected = { ...trial, filament: "Generic PLA" };
	const old = { trial, toolpaths, stated: ["toolpaths"] };
	assert.deepEqual(combineRequirements(old, { trial: corrected }), { targets: { ...old, trial: corrected }, kept: [] });
	assert.deepEqual(combineRequirements(old, { trial: corrected, toolpaths: [] }), {
		targets: { ...old, trial: corrected },
		kept: ["toolpaths Gasket channel"],
	});
});

describe("Correcting targets between saves", () => {
	const hinge = { body: "Lid", against: ["Box"], kind: "hinge" as const, pivot: [0, 0, 4], axis: "x" as const, degrees: 180 };
	const old = { x: 40, y: 51, motions: [hinge], stated: ["x", "Lid"] };

	it("lets the agent correct its own target and keeps what the person gave", () => {
		const { targets, kept } = combineRequirements(old, { x: 45, y: 111, stated: [] });
		assert.equal(targets!.x, 40);
		assert.equal(targets!.y, 111);
		assert.deepEqual(kept, ["x 40"]);
		assert.deepEqual(targets!.stated, ["x", "Lid"]);
	});
	it("lets it move the pivot of a lid that has to open, but not open it less, the other way or past fewer parts", () => {
		const moved = { ...hinge, pivot: [0, 0, 4.15] };
		const { targets, kept } = combineRequirements(old, { motions: [moved] });
		assert.deepEqual(targets!.motions, [moved]);
		assert.deepEqual(kept, []);
		for (const less of [
			{ ...moved, degrees: 90 },
			{ ...moved, degrees: -180 },
			{ ...moved, axis: "y" as const },
			{ ...moved, against: ["Foot"] },
		])
			assert.deepEqual(combineRequirements(old, { motions: [less] }), { targets: old, kept: ["motions Lid"] });
	});
	it("keeps one length the person gave while others change", () => {
		const before = { lengths: ["reach", "wall"].map((name) => ({ name, value: 30 })), stated: ["reach"] };
		const lengths = [
			{ name: "reach", value: 20 },
			{ name: "wall", value: 2 },
		];
		assert.deepEqual(combineRequirements(before, { lengths }), {
			targets: { ...before, lengths: [lengths[1], before.lengths[0]] },
			kept: ["lengths reach"],
		});
	});
	it("lets a given length take the name it has in the CAD program", () => {
		const before = { lengths: [{ name: "Leaf thickness", value: 4 }], stated: ["Leaf thickness"] };
		const lengths = [{ name: "leaf_thickness", value: 4 }];
		assert.deepEqual(combineRequirements(before, { lengths }), { targets: { lengths, stated: ["leaf_thickness"] }, kept: [] });
	});
	it("refuses sentences instead of names, which would hold nothing in place", () => {
		assert.throws(() => combineRequirements(undefined, { x: 15, stated: ["Clip 15 mm long"] }), /exactly as in these targets.*: x\. Unknown: Clip 15 mm long/);
		assert.throws(() => combineRequirements(old, { stated: ["wall"] }), /Unknown: wall/);
	});
	it("keeps every hole where the person put it, and doesn't loosen the tolerance of a given size", () => {
		const holes = [{ body: "Plate", x: 8, y: 10, diameter: 4 }];
		const before = { holes, stated: ["holes"] };
		const { targets, kept } = combineRequirements(before, { holes: [{ ...holes[0]!, x: 9 }], tolerance: 1 });
		assert.deepEqual(targets!.holes, holes);
		assert.equal(targets!.tolerance, undefined);
		assert.deepEqual(kept, ["holes Plate", "tolerance"]);
	});
	it("keeps all targets of a version from before it was written down who gave them", () => {
		const { targets, kept } = combineRequirements({ x: 40, wall: 2 }, { x: 41, wall: 1, stated: [] });
		assert.deepEqual([targets!.x, targets!.wall, kept], [40, 2, ["x 40", "wall 2"]]);
	});
	it("replaces everything when the person changes the brief", () => {
		const next = { x: 45, stated: ["x"] };
		assert.deepEqual(combineRequirements(old, next, "45 mm now"), { targets: next, kept: [] });
	});
});

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
describe("Checking a design before handing it over", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	let studio: ReturnType<typeof createStudio>;
	beforeEach(async () => {
		studio = createStudio();
		await studio.open({});
	});
	afterEach(async () => {
		await studio.kill();
		await rm(studio.data, { recursive: true, force: true });
	});
	async function use(tool: string, args: object, failure = false) {
		const result = await studio.ask<{ isError: boolean; text: string }>("use", { tool, args });
		assert.equal(result.isError, failure, tool + " " + result.text);
		return result.text;
	}
	const designs = () => studio.ask<Design[]>("saved");
	const save = (name: string, extra: object = {}, failure = false) => use("save_version", { name, note: "Plate", kind: "ongoing", ...extra }, failure);
	const command = (id: string, params: object) => use("call_command", { id, params });
	const change = (mm: number) => command("parameters.change", { name: "span", value: mm + " mm" });
	async function plate(name: string, mm: number) {
		await use("new_design", { name });
		await change(mm);
		await command("solid.box", { length: "span", width: 20, height: 12 });
		await command("solid.cylinder", { radius: 2, base: ["span - 8", 10, 0], height: 12, operation: "cut" });
	}

	it("gives the agent measured errors, keeps the draft even across restart, and publishes only the corrected version", async () => {
		await plate("Plate", 40.04);
		const targets = { x: 40, holes: [{ body: "Body1", x: 32, y: 10, diameter: 4 }], tolerance: 0.01, stated: ["x", "holes"] };
		const rejected = await save("Plate", { targets }, true);
		assert.match(rejected, /40\.04/);
		assert.match(rejected, /32\.04/);
		assert.deepEqual(await designs(), []);
		assert.equal((await studio.ask<Draft>("draft")).bodies, 1);
		await studio.kill();
		await studio.open({});
		await save("Plate", { targets: { stated: [] } }, true);
		await save("Plate", { targets: { x: 40.04, tolerance: 1, stated: [] } }, true);
		await use("new_design", { name: "Other" }, true);
		await change(40);
		await save("Plate");
		const [design] = await designs();
		assert.equal(design!.current, 1);
		assert.equal(design!.versions.length, 1);
		assert.deepEqual(design!.versions[0]!.verification!.targets, targets);
		await change(41);
		await save("Plate", { design_id: "plate" }, true);
		assert.equal((await designs())[0]!.versions.length, 1);
		await change(40);
		const revision = JSON.parse(await save("Plate"));
		assert.equal(revision.design_id, "plate");
		assert.equal(revision.version, 2);
	});

	it("saves the fourth try with what is still not met, and the next version is held to it again", async () => {
		await plate("Plate", 41);
		const targets = { x: 40, y: 20, stated: ["x"] };
		for (let tries = 1; tries < 4; tries++) assert.match(await save("Plate", { targets }, true), new RegExp(`Try ${tries} of 4.*41`, "s"));
		assert.deepEqual(await designs(), []);
		const saved = JSON.parse(await save("Plate", { targets }));
		assert.match(saved.not_met.join(), /41/);
		const [design] = await designs();
		assert.deepEqual(
			design!.versions[0]!.verification!.checks.filter((c) => c.unmet).map((c) => c.kind),
			["dimensions"],
		);
		await change(42);
		assert.match(await save("Plate", { design_id: "plate" }, true), /Try 1 of 4/);
		await change(40);
		assert.equal(JSON.parse(await save("Plate", { design_id: "plate" })).not_met, undefined);
	});

	it("lets the agent correct a size it worked out itself, but not one the person gave", async () => {
		await plate("Plate", 40);
		await save("Plate", { targets: { x: 40, y: 25, stated: ["x"] } }, true);
		assert.equal(JSON.parse(await save("Plate", { targets: { y: 20, stated: [] } })).not_met, undefined);
		await change(41);
		assert.match(await save("Plate", { design_id: "plate", targets: { x: 41, stated: [] } }, true), /Kept what the user gave: x 40/);
	});

	it("keeps a shared dimension across edits, including when a sibling changes or goes back", async () => {
		await plate("Base", 40);
		await save("Base");
		await plate("Cover", 39);
		const targets = { matches: [{ name: "span", design: "base", parameter: "span", offset: 0.4 }], stated: [] };
		assert.match(await save("Cover", { targets }, true), /40\.4/);
		await change(40.4);
		await save("Cover");
		const linked = async () => (await designs()).find((d) => d.id === "cover")!.versions[0]!.verification!.checks.find((c) => c.kind === "match")!;
		assert.equal((await linked()).status, "pass");
		await use("open_design", { design_id: "base" });
		await change(42);
		const response = await save("Base", { design_id: "base" });
		assert.match(response, /cover/i);
		assert.equal((await linked()).status, "warning");
		assert.match((await linked()).detail, /42\.4/);
		await use("go_to_version", { design_id: "base", step: "back" });
		assert.equal((await linked()).status, "pass");
	});

	it("fits replacements to the version the owner kept even after the main version changes", async () => {
		await plate("Base", 40);
		await save("Base");
		await change(42);
		await save("Base", { design_id: "base" });
		await plate("Lid", 40.4);
		const targets = { matches: [{ name: "span", design: "base", version: 1, parameter: "span", offset: 0.4 }], stated: [] };
		await save("Lid", { targets });
		const check = (await designs()).find((d) => d.id === "lid")!.versions[0]!.verification!.checks.find((c) => c.kind === "match")!;
		assert.equal(check.status, "pass");
		assert.match(check.detail, /base v1/);
		await plate("Spare", 40.4);
		assert.match(await save("Spare", { targets: { matches: [{ ...targets.matches[0], version: 99 }], stated: [] } }, true), /Cannot check/);
	});
	it("reuses the mounting body and detects a moved hole even when the size is unchanged", async () => {
		await plate("Mount", 40);
		await save("Mount");
		const targets = { matches: [{ design: "mount", body: "Body1", source_body: "Body1" }], stated: [] };
		await command("solid.box", { length: 12, width: 12, height: 10, corner: [46, 0, 0], body_name: "Holder", operation: "new" });
		await save("Accessory", { targets });
		await use("open_design", { design_id: "mount" });
		await command("solid.cylinder", { radius: 2, base: [32, 10, 0], height: 12, operation: "join" });
		await command("solid.cylinder", { radius: 2, base: [34, 10, 0], height: 12, operation: "cut" });
		const revision = JSON.parse(await save("Mount", { design_id: "mount" }));
		assert.equal(revision.related[0].design, "accessory");
		assert.equal(revision.related[0].checks[0].status, "warning");
		assert.deepEqual(revision.size_mm, [40, 20, 12]);
	});
	it("enforces an explicit wall and support requirement, while allowing a deliberate change of brief", async () => {
		await use("new_design", { name: "Shelf" });
		await command("solid.box", { length: 5, width: 15, height: 15 });
		await command("solid.box", { length: 30, width: 15, height: 3, corner: [0, 0, 15], operation: "join" });
		const targets = { support_free: true, wall: 3.2, stated: ["support_free", "wall"] };
		const rejected = await save("Shelf", { targets }, true);
		assert.match(rejected, /supports/);
		assert.match(rejected, /3.2 mm/);
		await save("Shelf", { targets: { support_free: false, stated: [] } }, true);
		await save("Shelf", {
			targets: { wall: 2.4, support_free: false, stated: ["wall", "support_free"] },
			changed_requirement: "Supports and 2.4 mm walls are now allowed.",
		});
		const shelf = (await designs())[0]!;
		assert.equal(shelf.current, 1);
		assert.match(shelf.versions[0]!.note, /2.4 mm walls/);
	});
	it("rejects a revision that would cut into a project part placed beside the old version", async () => {
		await plate("Frame", 40);
		const { project } = JSON.parse(await save("Frame"));
		await use("save_part", { project: project.id, name: "Switch", width: 6, depth: 5, height: 7, at: [{ x: 41, y: 4, z: 0 }] });
		await change(45);
		assert.match(await save("Frame", { design_id: "frame" }, true), /Switch/);
		await change(39);
		const corrected = JSON.parse(await save("Frame", { design_id: "frame" }));
		assert.equal(corrected.version, 2);
		assert.equal(corrected.assembly[0].status, "pass");
		assert.doesNotMatch(JSON.stringify(await designs()), /Switch/);
	});
	it("uses three nozzle widths for the default wall guidance", async () => {
		await use("new_design", { name: "Tab" });
		await command("solid.box", { length: 12, width: 8, height: 1.6 });
		const result = JSON.parse(await save("Tab", { targets: { nozzle: 0.6, stated: [] } }));
		const wall = result.verification.checks.find((row: { kind: string }) => row.kind === "thickness");
		assert.equal(wall.status, "warning");
		assert.match(wall.detail, /1.8 mm minimum/);
	});

	it("checks required internal space on the actual solid and keeps it on revision", async () => {
		await plate("Frame", 40);
		const targets = { spaces: [{ name: "Plug", at: [38, 4, 0], size: [8, 3, 7] }], stated: ["Plug"] };
		assert.match(await save("Frame", { targets }, true), /Plug/);
		await change(36);
		await save("Frame");
		await change(41);
		await save("Frame", { design_id: "frame" }, true);
		assert.equal((await designs())[0]!.current, 1);
	});
});
