import assert from "node:assert/strict";
import { test } from "node:test";
import { movesTogether, readPlates, splitPlates, together } from "../../src/plates.ts";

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

/** The least and the most of each axis over the corners of a binary STL's triangles. */
function extent(stl: Uint8Array, from: number, to: number) {
	const view = new DataView(stl.buffer, stl.byteOffset);
	const along = (axis: number) =>
		Array.from({ length: (to - from) * 3 }, (_, i) => view.getFloat32(84 + (from + Math.floor(i / 3)) * 50 + 12 + (i % 3) * 12 + axis * 4, true));
	return [0, 1, 2].map((axis) => [Math.min(...along(axis)), Math.max(...along(axis))].map((mm) => +mm.toFixed(3)));
}

test("the whole design shows its plates close together, each as it is", () => {
	const plates = readPlates(settings(plate("A"), plate("B")), bed);
	const areas = plates.map(({ area }) => area);
	// Two parts on the first plate, 40 mm apart, and one on the second.
	const apart = mesh(...part(0, 0), ...part(50, 0), ...part(300, 60));
	const { stl, moved } = together(apart, areas);
	const [first, second, other] = [extent(stl, 0, 1), extent(stl, 1, 2), extent(stl, 2, 3)];
	assert.equal(second[0]![0]! - first[0]![0]!, 50);
	assert.deepEqual(
		[first[2], other[2]],
		[
			[0, 5],
			[0, 5],
		],
	);
	// The plates are 60 × 20 and 10 × 20 mm, and in two rows they take less room across than in one.
	assert.equal(+(first[1]![0]! - other[1]![1]!).toFixed(3), 4.8);
	// A marked point goes along with its plate.
	assert.deepEqual(
		moved([300, 60, 5]).map((mm) => +mm.toFixed(3)),
		[other[0]![0], other[1]![0], 5],
	);
	// What is printed and downloaded stays as it was.
	assert.deepEqual(extent(apart, 2, 3)[0], [300, 310]);
	assert.equal(together(apart, []).stl, apart);
	assert.equal(together(mesh(...part(0, 0), ...part(240, 0), ...part(215, 0)), areas).stl.length, 84 + 150);
});

test("plates of any size never overlap once they are close together", () => {
	const areas = Array.from({ length: 7 }, (_, i) => [i * 300, 0, i * 300 + 256, 256] as const);
	const sizes = [
		[200, 20],
		[10, 180],
		[30, 30],
		[250, 250],
		[5, 5],
		[90, 40],
		[40, 90],
	] as const;
	const parts = sizes.map(([width, depth], i) => [i * 300 + 3, 2, i * 300 + 3 + width, 2 + depth] as const);
	const boxes = movesTogether(areas, parts).map(([x, y], i) => [parts[i]![0] + x, parts[i]![1] + y, parts[i]![2] + x, parts[i]![3] + y] as const);
	for (const [i, a] of boxes.entries())
		for (const b of boxes.slice(i + 1)) assert.ok(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1], `${a.join()} and ${b.join()}`);
	const across = Math.max(...boxes.map((box) => box[2])) - Math.min(...boxes.map((box) => box[0]));
	assert.ok(across < 700, `${across} mm wide`);
});
