import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { Refused } from "../src/portable.ts";
import { analyse } from "../src/remix-geometry.ts";

const data = (process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "brozzle-remix-")));
process.env.BAMBUDDY_KEY = "";
after(() => rm(data, { force: true, recursive: true }));
const { inspectRemix, previewRemix, saveRemix } = await import("../src/remix.ts");
const { command, run } = await import("../src/cad.ts");
const { listDesigns, oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
const block = await readFile(new URL("../web/verify/fixtures/block.stl", import.meta.url));
const raw = (stl: Buffer) => ({ stl: stl.toString("base64") });
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const cad = { skip: !hasCad && "solidcraft-cli is not installed", timeout: 60000 };

function dirtyBlock() {
	const dirty = Buffer.concat([block, block.subarray(84, 134), Buffer.alloc(50)]);
	dirty.writeUInt32LE(block.readUInt32LE(80) + 2, 80);
	const a = 134 + 12;
	const first = Buffer.from(dirty.subarray(a, a + 12));
	dirty.copy(dirty, a, a + 12, a + 24);
	first.copy(dirty, a + 12);
	return dirty;
}

it("validates binary STL input, workspace paths and operation bounds", async () => {
	const invalid = Buffer.from(block);
	invalid.writeFloatLE(NaN, 96);
	for (const source of [
		null,
		{ design: "../workspace", version: 1 },
		{ design: "missing", version: 1 },
		{ ...raw(block), design: "other", version: 1 },
		raw(block.subarray(0, 100)),
		raw(invalid),
		raw(Buffer.from("solid broken")),
	])
		await assert.rejects(inspectRemix(source), Refused);
	for (const percent of [0, -50, 100, 1001, "110"]) await assert.rejects(previewRemix({ ...raw(block), operation: "scale", percent }), Refused);
	await assert.rejects(previewRemix({ ...raw(block), operation: "repair", x: 2 }), Refused);
	await assert.rejects(previewRemix({ ...raw(block), operation: "repair" }), /No duplicate/);
	await assert.rejects(previewRemix({ ...raw(dirtyBlock()), operation: "scale", percent: 90 }), /Repair/);
	await assert.rejects(saveRemix({ ...raw(block), operation: "repair", name: "Part", request: "one-request" }), Refused);
});

it("reports open and non-manifold edges without guessing a missing surface", async () => {
	const open = Buffer.from(block.subarray(0, -50));
	open.writeUInt32LE(block.readUInt32LE(80) - 1, 80);
	const broken = Buffer.concat([block, block.subarray(84, 134)]);
	broken.writeUInt32LE(block.readUInt32LE(80) + 1, 80);
	broken.writeFloatLE(24, block.length + 12);
	broken.writeFloatLE(35, block.length + 16);
	broken.writeFloatLE(18, block.length + 20);
	assert.equal(analyse(open).report.openEdges, 3);
	assert.equal(analyse(broken).report.nonManifold, 1);
	for (const stl of [open, broken]) {
		const report = await inspectRemix(raw(stl));
		assert.equal(report.closed, false);
		assert.equal(report.canRepair, false);
		await assert.rejects(previewRemix({ ...raw(stl), operation: "repair" }), /closed/);
	}
});

it("cleans reversed, duplicate and degenerate facets, then scales a saved copy", cad, async () => {
	const dirty = raw(dirtyBlock());
	const report = await inspectRemix(dirty);
	assert.equal(report.canRepair, true);
	assert.deepEqual([report.duplicates, report.degenerate, report.flipped], [1, 1, 1]);
	const repair = { ...dirty, operation: "repair" };
	const preview = await previewRemix(repair);
	assert.deepEqual(preview.report, analyse(block).report);
	const before = await listDesigns();
	const input = { ...repair, hash: preview.hash, name: "Repaired", request: "repair-block" };
	await assert.rejects(saveRemix({ ...input, hash: "a".repeat(64) }), /differs from the preview/);
	assert.deepEqual(await listDesigns(), before);
	const saved = await saveRemix(input);
	assert.deepEqual(await saveRemix(input), saved);
	assert.equal((await listDesigns()).length, before.length + 1);
	const scale = { ...saved, operation: "scale", percent: 120 };
	const scaled = await previewRemix(scale);
	assert.deepEqual(scaled.report.size, [36, 24, 12]);
	await assert.rejects(saveRemix({ ...input, ...saved, operation: "scale", percent: 120, stl: undefined }), Refused);
	const output = await saveRemix({ ...scale, hash: scaled.hash, name: "Larger", request: "larger-block" });
	assert.notEqual(output.design, saved.design);
	assert.deepEqual((await inspectRemix(output)).size, [36, 24, 12]);
	assert.deepEqual((await inspectRemix(saved)).size, [30, 20, 10]);
});

it("recognises an imported two-hole plate, preserves the other hole and refuses lossy rebuilds", cad, async () => {
	const original = await oneAtATime(() =>
		withCad(async (client, folder) => {
			await command(client, "solid.box", { corner: [-10, 5, 1], length: 40, width: 20, height: 3 });
			for (const x of [-2, 22]) await command(client, "solid.cylinder", { base: [x, 15, 1], height: 3, radius: 2, operation: "cut" });
			const path = join(folder, "plate.stl");
			await run(client, "export", { path });
			const plate = await readFile(path);
			await command(client, "solid.box", { corner: [12, 12, 3], length: 2, width: 4, height: 2, operation: "cut" });
			await run(client, "export", { path });
			const pocket = analyse(await readFile(path)).report;
			assert.equal(pocket.closed, true);
			assert.equal(pocket.plate, undefined);
			assert.deepEqual(pocket.holes, []);
			await writeFile(path, plate);
			await run(client, "open", { path });
			const { design, version } = await writeVersion(client, { design: null, kind: "ongoing", name: "Imported plate", note: "Original" });
			return { design, version };
		}),
	);
	const source = join(data, "designs", original.design, "v1", "model.stl");
	const before = await readFile(source);
	const originalHoles = [
		{ x: -2, y: 15, diameter: 4 },
		{ x: 22, y: 15, diameter: 4 },
	];
	const report = await inspectRemix(original);
	assert.deepEqual(report.holes, originalHoles);
	const change = { ...original, operation: "hole", hole: 1, x: 24, y: 16, diameter: 5 };
	for (const wrong of [{ hole: 3 }, { x: 29 }, { x: -1 }, { percent: 75 }, { diameter: -4 }])
		await assert.rejects(previewRemix({ ...change, ...wrong }), Refused);
	const preview = await previewRemix(change);
	assert.deepEqual(preview.report.plate, report.plate);
	assert.deepEqual(preview.report.holes, [originalHoles[0], { x: 24, y: 16, diameter: 5 }]);
	const copy = { ...change, hash: preview.hash, name: "Moved port", request: "move-hole-1" };
	await assert.rejects(saveRemix({ ...copy, x: 23 }), /differs from the preview/);
	const output = await saveRemix(copy);
	const all = await listDesigns();
	assert.equal(all.find((d) => d.id === original.design)?.versions.length, 1);
	assert.equal(all.find((d) => d.id === output.design)?.versions[0].parameters?.find((p) => p.name === "hole2X")?.value, 24);
	assert.deepEqual(await readFile(source), before);
	assert.deepEqual(await inspectRemix(output), preview.report);
});
