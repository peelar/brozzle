import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { command, openCad, run } from "../src/cad.ts";
import { printability } from "../src/printability.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const check = (stl: Uint8Array, nozzle = 0.4) => Object.fromEntries(printability(stl, nozzle).map((finding) => [finding.kind, finding]));

async function model(...steps: [string, object][]) {
	const folder = await mkdtemp(join(tmpdir(), "brozzle-bed-"));
	const client = await openCad([folder]);
	try {
		for (const [commandName, params] of steps) await command(client, commandName, params);
		const path = join(folder, "part.stl");
		await run(client, "export", { path });
		return await readFile(path);
	} finally {
		await client.close();
		await rm(folder, { recursive: true, force: true });
	}
}

it("leaves unmeasurable surfaces unchecked", async () => {
	const block = await readFile(new URL("../web/verify/fixtures/block.stl", import.meta.url));
	const open = block.subarray(0, 134);
	open.writeUInt32LE(1, 80);
	for (const stl of [new Uint8Array(), open, new Uint8Array(8 * 1024 * 1024)]) {
		assert.deepEqual(
			printability(stl, 0.4).map(({ status }) => status),
			["unknown", "unknown", "unknown"],
		);
	}
});

describe("Bed checks on real CAD exports", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	it("stands each part on the same plane, even far from the origin, without treating a pocket floor as a start", async () => {
		const tray = await model(
			["solid.box", { length: 40, width: 30, height: 10, corner: [500, -140, -3] }],
			["solid.box", { length: 36, width: 26, height: 10, corner: [502, -138, -1], operation: "cut" }],
			["solid.box", { length: 40, width: 30, height: 2, corner: [610, -140, -3] }],
		);
		assert.deepEqual(
			printability(tray, 0.4).map(({ status }) => status),
			["pass", "pass", "pass"],
		);
	});

	it("ignores the sloping facets that meet the floor of a round pocket", async () => {
		const tray = await model(
			["solid.box", { length: 140, width: 80, height: 55 }],
			["solid.cylinder", { radius: 30, base: [32, 35, 3.8], height: 62, operation: "cut" }],
		);
		assert.equal(check(tray).floating.status, "pass");
	});

	it("doesn't call a piece sitting on another one unsupported", async () => {
		const stacked = await model(["solid.box", { length: 30, width: 20, height: 10 }], ["solid.box", { length: 15, width: 12, height: 8, corner: [6, 5, 10] }]);
		assert.equal(check(stacked).floating.status, "unknown");
	});

	it("finds a separate start and a hanging feature, but not the underside of an attached shelf", async () => {
		const leg: [string, object] = ["solid.box", { length: 10, width: 15, height: 20 }];
		const shelf: [string, object] = ["solid.box", { length: 40, width: 15, height: 4, corner: [0, 0, 20], operation: "join" }];
		const separate = check(await model(leg, ["solid.box", { length: 10, width: 10, height: 5, corner: [16, 0, 4] }]));
		assert.equal(separate.floating.status, "warning");
		assert.equal(separate.floating.point![2], 4);
		const attached = check(await model(leg, shelf));
		assert.equal(attached.floating.status, "pass");
		assert.equal(attached.stability.status, "warning");
		const hook = check(await model(leg, shelf, ["solid.box", { length: 10, width: 15, height: 9, corner: [30, 0, 11], operation: "join" }]));
		assert.equal(hook.floating.status, "warning");
		assert.equal(hook.floating.point![2], 11);
	});

	it("checks each part's own footing, including thin walls and tall, narrow parts", async () => {
		const two = check(await model(["solid.box", { length: 40, width: 30, height: 3 }], ["solid.cylinder", { base: [60, 10, 0], radius: 2, height: 80 }]));
		assert.equal(two.stability.status, "warning");
		assert.ok(two.stability.point![0] > 50);
		const strip = await model(["solid.box", { length: 12, width: 1.2, height: 2 }]);
		assert.equal(check(strip).stability.status, "pass");
		assert.equal(check(strip, 0.8).stability.status, "warning");
	});

	it("distinguishes a broad sheet with sharp corners from a round base", async () => {
		const sheet = check(await model(["solid.box", { length: 100, width: 80, height: 3 }]));
		assert.equal(sheet.warping.status, "warning");
		assert.match(sheet.warping.detail, /8000/);
		assert.equal(sheet.warping.point![2], 0);
		const round = check(await model(["solid.cylinder", { radius: 50, height: 3 }]));
		assert.equal(round.warping.status, "pass");
	});
});
