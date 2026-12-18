import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { PurchasedPart, Reference } from "../../src/api.ts";
import { accessBox, checkAssembly } from "../../src/assembly.ts";
import { pack, stlCorners, type Presets } from "../../src/project.ts";

// A real 30 × 20 × 10 mm SolidCraft block, from the origin.
const block = await readFile(new URL("../verify/fixtures/block.stl", import.meta.url));
const box = (change: Partial<Reference> = {}): Reference => ({ x: 2, y: 3, z: 10, width: 7, depth: 8, height: 2, holes: [], ...change });
const part = (id: string, reference: Reference): PurchasedPart => ({
	id,
	reference,
	name: id,
	quantity: 1,
	owned: false,
	variant: "",
	source: "",
	url: "",
});
const checks = (change: Partial<Reference>, mesh: Uint8Array = block) => checkAssembly(mesh, [part("board", box(change))]);

test("an enclosure wall can touch, cut through, surround or be surrounded by the reference", () => {
	assert.equal(checks({})[0].status, "pass");
	assert.equal(checks({ x: -7, z: 2 })[0].status, "pass");
	assert.equal(checks({ z: 9.99 })[0].status, "warning");
	assert.equal(checks({ x: 6, y: 4, z: 4, width: 0.1, height: 0.1, depth: 0.1 })[0].status, "warning");
	assert.equal(checks({ x: -2, y: -2, z: -2, width: 35, depth: 25, height: 15 })[0].status, "warning");
	assert.equal(checks({ z: 3, x: -1, width: 0.99 })[0].status, "pass");
	assert.equal(checks({ z: 3, x: -1, width: 1.01 })[0].status, "warning");
});

test("insertion uses the model axes and flags a wall encountered only along the path", () => {
	const expected = {
		left: { x: -5, width: 7 },
		right: { x: 9, width: 7 },
		front: { y: -4, depth: 7 },
		back: { y: 11, depth: 7 },
		top: { z: 12, height: 7 },
		bottom: { z: 3, height: 7 },
	};
	for (const face of Object.keys(expected) as (keyof typeof expected)[]) {
		assert.deepEqual(accessBox(box({ access: { face, distance: 7 } })), box(expected[face]));
	}
	const plug = { y: 22, z: 5 };
	assert.deepEqual(
		checks({ ...plug, access: { face: "front", distance: 2 } }).map((c) => c.status),
		["pass", "pass"],
	);
	assert.deepEqual(
		checks({ ...plug, access: { face: "front", distance: 3 } }).map((c) => c.status),
		["pass", "warning"],
	);
});

test("a second component can block insertion without intersecting the print or the seated component", () => {
	const plug = part("plug", box({ access: { face: "front", distance: 4 } }));
	const cable = part("cable", box({ y: 1, depth: 2 }));
	const results = checkAssembly(block, [plug, cable]);
	assert.deepEqual(
		results.map((r) => r.status),
		["pass", "warning", "pass"],
	);
	assert.match(results[1].detail, /cable/);
	cable.reference!.depth = 3;
	assert.equal(checkAssembly(block, [plug, cable])[0].status, "warning");
});

// Scale and translate the same closed mesh to build a fixture with a square opening.
function solid(...boxes: Reference[]) {
	const mesh = Buffer.alloc(84 + boxes.length * (block.length - 84));
	mesh.writeUInt32LE((mesh.length - 84) / 50, 80);
	let at = 84;
	for (const ref of boxes) {
		const vertices = stlCorners(block);
		for (let i = 0; i < vertices.length; i += 9) {
			for (let j = 0; j < 9; j += 3) {
				mesh.writeFloatLE(ref.x + (vertices[i + j] * ref.width) / 30, at + 12 + j * 4);
				mesh.writeFloatLE(ref.y + (vertices[i + j + 1] * ref.depth) / 20, at + 16 + j * 4);
				mesh.writeFloatLE(ref.z + (vertices[i + j + 2] * ref.height) / 10, at + 20 + j * 4);
			}
			at += 50;
		}
	}
	return mesh;
}

test("vertical bores distinguish clear, obstructed off-centre and unconfirmed paths", () => {
	const floor = { x: 0, y: 0, z: 0, width: 10, depth: 10 };
	const plate = solid(
		box({ ...floor, width: 4 }),
		box({ ...floor, x: 6, width: 4 }),
		box({ ...floor, x: 4, width: 2, depth: 4 }),
		box({ ...floor, x: 4, y: 6, width: 2, depth: 4 }),
	);
	const board = { ...floor, z: 2, holes: [{ x: 5, y: 5, diameter: 2 }] };
	assert.deepEqual(
		checks(board, plate).map((c) => c.status),
		["pass", "pass"],
	);
	assert.equal(checks({ ...board, x: 0.1 }, plate)[1].status, "warning");
	assert.equal(checks({ ...board, x: 20 }, plate)[1].status, "unknown");
	assert.equal(checks({ ...board, z: 10 })[1].status, "warning");
	assert.equal(checks({ x: 4, y: 4, z: 0, width: 2, depth: 2 }, plate)[0].status, "pass");
});

test("a stud fits inside a board bore but intersects the board when displaced", () => {
	const board = { holes: [{ x: 3, y: 3, diameter: 3 }] };
	const stud = box({ width: 1, depth: 1, height: 4, x: 4.5, y: 5.5, z: 9 });
	assert.equal(checks(board, solid(stud))[0].status, "pass");
	assert.equal(checks({ ...board, y: 2 }, solid(stud))[0].status, "warning");
});

test("damaged mesh data never gives a clean bill of health", () => {
	assert.equal(checks({}, block.subarray(0, 100))[0].status, "unknown");
	const broken = Buffer.from(block);
	broken.writeFloatLE(NaN, 96);
	assert.equal(checks({}, broken)[0].status, "unknown");
});

test("assembly inspection leaves the original triangles and the slicer project byte-for-byte unchanged", () => {
	const input = Buffer.from(block);
	const presets: Presets = {
		printer: "P1S",
		model: "P1S",
		nozzle: "0.4",
		process: "Standard",
		plate: "PEI",
		filament: "PLA",
		filamentType: "PLA",
		space: [256, 256, 256],
		settings: {},
	};
	const before = pack(input, presets);
	checks({ access: { face: "left", distance: 50 }, holes: [{ x: 3, y: 3, diameter: 1 }] }, input);
	assert.deepEqual(input, block);
	assert.deepEqual(pack(input, presets), before);
});
