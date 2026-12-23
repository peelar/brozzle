import assert from "node:assert/strict";
import { test } from "node:test";
import { readPlates, splitPlates } from "../../src/plates.ts";

const plate = (name: string, isEmpty = false) =>
	`<plate><metadata key="plater_name" value="${name}"/>${isEmpty ? "" : `<model_instance><metadata key="object_id" value="2"/></model_instance>`}</plate>`;
const settings = (...plates: string[]) => `<config>${plates.join("")}</config>`;
// 200 mm wide and 100 mm deep, so the plates start 240 mm apart sideways and 120 mm apart towards the front.
const bed = JSON.stringify({ printable_area: ["0x0", "200x0", "200x100", "0x100"] });

/** One triangle for each three corners, as a binary STL. */
function mesh(...corners: [number, number, number][]) {
	const stl = new Uint8Array(84 + (corners.length / 3) * 50);
	const view = new DataView(stl.buffer);
	view.setUint32(80, corners.length / 3, true);
	corners.flat().forEach((value, at) => view.setFloat32(84 + Math.floor(at / 9) * 50 + 12 + (at % 9) * 4, value, true));
	return stl;
}
/** Leans over 10 × 20 × 5 mm from the corner at `x` and `y`. */
const part = (x: number, y: number): [number, number, number][] => [
	[x, y, 0],
	[x + 10, y, 0],
	[x, y + 20, 5],
];

test("each plate gets the parts on it, in rows towards the front, and an empty one still takes its place", () => {
	const plates = readPlates(settings(plate("Tray &amp; lid"), plate("Spare", true), plate(""), plate("Tray &amp; lid"), plate("Wicks")), bed);
	assert.deepEqual(
		plates.map(({ number, name }) => [number, name]),
		[
			[1, "Tray & lid (plate 1)"],
			[3, "Plate 3"],
			[4, "Tray & lid (plate 4)"],
			[5, "Wicks"],
		],
	);
	// Five plates lie three to a row. Nothing is on the fifth, and the last part lies beside them all.
	const split = splitPlates(mesh(...part(0, 0), ...part(490, 30), ...part(20, -110), ...part(150, 70), ...part(900, 0)), plates);
	assert.deepEqual(
		split.map(({ number, size, mesh }) => [number, size, new DataView(mesh.buffer).getUint32(80, true)]),
		[
			[1, [160, 90, 5], 2],
			[3, [10, 20, 5], 1],
			[4, [10, 20, 5], 1],
		],
	);
	// Unmoved, so a plate's picture and checks point at the same places as the design's.
	assert.equal(new DataView(split[1]!.mesh.buffer).getFloat32(84 + 12, true), 490);
});

test("a design stays whole with one plate, a part across two, or nothing that says where the plates are", () => {
	assert.deepEqual(readPlates(settings(plate("Only")), bed), []);
	assert.deepEqual(readPlates(settings(plate("Only"), plate("Empty", true)), bed), []);
	assert.deepEqual(readPlates(settings(plate("A"), plate("B")), undefined), []);
	assert.deepEqual(readPlates(undefined, bed), []);
	const plates = readPlates(settings(plate("A"), plate("B")), bed);
	assert.equal(splitPlates(mesh(...part(0, 0), ...part(240, 0)), plates).length, 2);
	assert.deepEqual(splitPlates(mesh(...part(0, 0), ...part(240, 0), ...part(215, 0)), plates), []);
	assert.deepEqual(splitPlates(mesh(...part(0, 0)), plates), []);
});
