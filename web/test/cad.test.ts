import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { makeShare } from "../../src/portable.ts";
import { readSource } from "../src/cad.ts";
import { readLink, shareLink } from "../src/share.ts";
import { zipFiles } from "../../src/zip.ts";

const fixture = async (name: string) => ({ name, data: new Uint8Array(await readFile(new URL(`../verify/fixtures/${name}`, import.meta.url))) });
Object.assign(globalThis, { location: new URL("http://localhost/designs") });

test("a design is read from SolidCraft's files, and exchange formats have none", async () => {
	for (const name of ["block.sc", "plate.json"]) {
		const source = (await readSource(await fixture(name))) as { format: string };
		assert.equal(source.format, "solidcraft/90", name);
	}
	for (const name of ["block.step", "block.stl", "block.3mf"]) assert.equal(await readSource(await fixture(name)), undefined, name);
	await assert.rejects(readSource({ name: "x.sc", data: new Uint8Array(64) }), /damaged/);
});

test("a design is read with the meshes and STEP files it imported", async () => {
	const mesh = Buffer.alloc(24 + 9 * 8 + 3 * 4);
	mesh.write("SCMESH01");
	mesh.writeBigUInt64LE(9n, 8);
	mesh.writeBigUInt64LE(3n, 16);
	const [positions, triangles] = [
		[0, 0.1, 0, 25.4, 0, -1e-7, 0, 3, 200],
		[2, 0, 1],
	];
	for (const [i, value] of positions.entries()) mesh.writeDoubleLE(value, 24 + i * 8);
	for (const [i, value] of triangles.entries()) mesh.writeUInt32LE(value, 24 + 72 + i * 4);
	const features = [
		{ id: 1, type: "mesh_import", meshes: [{ name: "Lid", positions: [], triangles: [], mesh_blob: "blobs/a.mesh" }] },
		{ id: 2, type: "import", step: "", step_blob: "blobs/b.step" },
	];
	const read = (blob: Uint8Array) =>
		readSource({
			name: "x.sc",
			data: new Uint8Array(
				zipFiles({ "document.json": JSON.stringify({ format: "solidcraft/90", features }), "blobs/a.mesh": blob, "blobs/b.step": "ISO-10303-21;" }),
			),
		});
	assert.deepEqual(await read(mesh), {
		format: "solidcraft/90",
		features: [
			{ id: 1, type: "mesh_import", meshes: [{ name: "Lid", positions, triangles }] },
			{ id: 2, type: "import", step: "ISO-10303-21;" },
		],
	});
	await assert.rejects(read(mesh.subarray(0, -4)), /damaged/);
});

test("a link carries the whole design, and a cut one is refused", async () => {
	const share = makeShare("Wall plate", "one-off", "First shape.", await readSource(await fixture("plate.json")));
	const link = new URL((await shareLink(share, "/open"))!);
	assert.equal(link.pathname, "/open");
	assert.equal(link.search, "");
	assert.deepEqual(await readLink(link.hash), share);
	await assert.rejects(readLink(link.hash.slice(0, -30)), /incomplete/);
});

test("offers only the file when a compressible design exceeds the link reader's byte limit", async () => {
	const plate = await readSource(await fixture("plate.json"));
	const share = makeShare("Plate", "one-off", "", plate);
	share.design.param_comments = { span: "宽".repeat(1_500_000) };
	assert.equal(await shareLink(share, "/open"), undefined);
});
