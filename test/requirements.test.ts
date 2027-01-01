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
	assert.deepEqual(combineRequirements({ trial, toolpaths }, { trial: corrected }), { trial: corrected, toolpaths });
	assert.throws(() => combineRequirements({ trial, toolpaths }, { trial: corrected, toolpaths: [] }), /Keep the original toolpaths/);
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
		const targets = { x: 40, holes: [{ body: "Body1", x: 32, y: 10, diameter: 4 }], tolerance: 0.01 };
		const rejected = await save("Plate", { targets }, true);
		assert.match(rejected, /40\.04/);
		assert.match(rejected, /32\.04/);
		assert.deepEqual(await designs(), []);
		assert.equal((await studio.ask<Draft>("draft")).bodies, 1);
		await studio.kill();
		await studio.open({});
		await save("Plate", { targets: {} }, true);
		await save("Plate", { targets: { x: 40.04, tolerance: 1 } }, true);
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

	it("keeps a shared dimension across edits, including when a sibling changes or goes back", async () => {
		await plate("Base", 40);
		await save("Base");
		await plate("Cover", 39);
		const targets = { matches: [{ name: "span", design: "base", parameter: "span", offset: 0.4 }] };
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
		const targets = { matches: [{ name: "span", design: "base", version: 1, parameter: "span", offset: 0.4 }] };
		await save("Lid", { targets });
		const check = (await designs()).find((d) => d.id === "lid")!.versions[0]!.verification!.checks.find((c) => c.kind === "match")!;
		assert.equal(check.status, "pass");
		assert.match(check.detail, /base v1/);
		await plate("Spare", 40.4);
		assert.match(await save("Spare", { targets: { matches: [{ ...targets.matches[0], version: 99 }] } }, true), /Cannot check/);
	});
	it("reuses the mounting body and detects a moved hole even when the size is unchanged", async () => {
		await plate("Mount", 40);
		await save("Mount");
		const targets = { matches: [{ design: "mount", body: "Body1", source_body: "Body1" }] };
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
		const targets = { support_free: true, wall: 3.2 };
		const rejected = await save("Shelf", { targets }, true);
		assert.match(rejected, /supports/);
		assert.match(rejected, /3.2 mm/);
		await save("Shelf", { targets: { support_free: false } }, true);
		await save("Shelf", { targets: { wall: 2.4, support_free: false }, changed_requirement: "Supports and 2.4 mm walls are now allowed." });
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
		const result = JSON.parse(await save("Tab", { targets: { nozzle: 0.6 } }));
		const wall = result.verification.checks.find((row: { kind: string }) => row.kind === "thickness");
		assert.equal(wall.status, "warning");
		assert.match(wall.detail, /1.8 mm minimum/);
	});

	it("checks required internal space on the actual solid and keeps it on revision", async () => {
		await plate("Frame", 40);
		const targets = { spaces: [{ name: "Plug", at: [38, 4, 0], size: [8, 3, 7] }] };
		assert.match(await save("Frame", { targets }, true), /Plug/);
		await change(36);
		await save("Frame");
		await change(41);
		await save("Frame", { design_id: "frame" }, true);
		assert.equal((await designs())[0]!.current, 1);
	});
});
