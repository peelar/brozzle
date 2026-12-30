import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseSpools, colorsIn, painted, piecesOf, shownColors, spoolsFor, storedBands } from "../../src/colors.ts";

const [RED, BLUE, GREEN] = ["#ff0000", "#0000ff", "#00ff00"];

/** The corners of a box from 0 to `size`, two triangles for each side, facing outwards. */
function box([x, y, z]: [number, number, number]): Float32Array {
	const at = (corner: number) => [corner & 1 ? x : 0, corner & 2 ? y : 0, corner & 4 ? z : 0];
	const sides = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
	return new Float32Array(sides.flatMap(at));
}
/** The area of each color in mm². */
function areas({ corners, colors }: ReturnType<typeof painted>) {
	const sums: Record<string, number> = {};
	for (const [i, color] of colors.entries()) {
		const own = corners.subarray(i * 9, i * 9 + 9);
		const [u, v] = [3, 6].map((to) => [0, 1, 2].map((axis) => own[to + axis]! - own[axis]!)) as [number[], number[]];
		const cross = [0, 1, 2].map((n) => u[(n + 1) % 3]! * v[(n + 2) % 3]! - u[(n + 2) % 3]! * v[(n + 1) % 3]!);
		sums[color] = (sums[color] ?? 0) + Math.hypot(...cross) / 2;
	}
	return Object.fromEntries(Object.entries(sums).map(([color, area]) => [color, Number(area.toFixed(2))]));
}

test("bands become one color for each height, and the later one counts where two overlap", () => {
	const heights: Record<string, number> = { "2 mm": 2, "h - 4 mm": 6, "h - 1 mm": 9, "30 mm": 30 };
	const shown = shownColors(
		{ body: "Tray", color: BLUE, range: [0, 10] },
		[
			{ color: RED, from: "2 mm", to: "h - 1 mm" },
			{ color: GREEN, from: "h - 4 mm", to: "30 mm" },
			{ color: RED, body: "Lid" },
			{ color: RED, from: "gone" },
		],
		(expression) => heights[expression],
	);
	assert.deepEqual(shown, {
		bands: [
			{ color: BLUE, to: 2 },
			{ color: RED, from: 2, to: 6 },
			{ color: GREEN, from: 6 },
		],
	});
	// A band over the whole height is just the color, and one that misses the body changes nothing.
	assert.deepEqual(
		shownColors({ body: "Tray", color: undefined, range: [0, 10] }, [{ color: RED, to: "30 mm" }], (e) => heights[e]),
		{ color: RED },
	);
	assert.deepEqual(
		shownColors({ body: "Tray", color: undefined, range: [0, 10] }, [{ color: RED, from: "30 mm" }], (e) => heights[e]),
		{},
	);
});

test("triangles are cut where the color changes, also in a body that was turned over", () => {
	const paint = { triangles: 12, bands: [{ color: RED, to: 4 }] };
	const whole = box([10, 20, 10]);
	// The bottom is 200 mm², and each millimetre of height has 60 mm² of walls.
	assert.deepEqual(areas(painted(whole, [paint], BLUE)), { [RED]: 440, [BLUE]: 560 });
	assert.deepEqual(areas(painted(whole, [{ ...paint, bands: [{ color: RED, to: 3 }], up: [0, 0, -1], base: 10 }], BLUE)), { [RED]: 380, [BLUE]: 620 });
	// A top right at the edge between two colors was printed with the layer below it.
	assert.deepEqual(areas(painted(box([10, 20, 4]), [paint], BLUE)), { [RED]: 640 });
});

test("a shared file can't bring anything but colors and heights", () => {
	const key = "app.brozzle.colors";
	const bands = [{ color: RED, to: "2 mm", script: "x" }, { color: "url(x)" }, { color: RED, from: 3 }, null];
	assert.deepEqual(storedBands({ [key]: { bands } }), [{ color: RED, to: "2 mm" }]);
	assert.deepEqual(storedBands({ [key]: { bands: "all" } }), []);
	assert.deepEqual(storedBands(undefined), []);
});

/** The volume a mesh encloses in mm³, and how far its faces are from closing it. */
function solid(corners: Float32Array) {
	let volume = 0;
	const open = [0, 0, 0];
	for (let n = 0; n < corners.length; n += 9) {
		const [a, b, c] = [0, 3, 6].map((at) => corners.subarray(n + at, n + at + 3)) as [Float32Array, Float32Array, Float32Array];
		const cross = (p: Float32Array, q: Float32Array) => [0, 1, 2].map((i) => p[(i + 1) % 3]! * q[(i + 2) % 3]! - p[(i + 2) % 3]! * q[(i + 1) % 3]!);
		const normal = [cross(a, b), cross(b, c), cross(c, a)].reduce((sum, part) => sum.map((value, i) => value + part[i]!), [0, 0, 0]);
		normal.forEach((value, i) => (open[i]! += value));
		volume += cross(b, c).reduce((sum, value, i) => sum + value * a[i]!, 0) / 6;
	}
	return { volume: Number(volume.toFixed(2)), open: Number(Math.hypot(...open).toFixed(3)) };
}

test("each filament gets closed pieces of the bodies and stripes in its colors", () => {
	const [first, second] = [box([10, 20, 10]), box([4, 4, 8])];
	const corners = new Float32Array([...first, ...second]);
	const paint = [
		{
			triangles: 12,
			bands: [
				{ color: RED, from: 2, to: 4 },
				{ color: BLUE, from: 6 },
			],
		},
		{ triangles: 12, color: BLUE },
	];
	assert.deepEqual(colorsIn(paint), [null, RED, BLUE]);
	const pieces = piecesOf(corners, paint, (color) => [null, RED, BLUE].indexOf(color));
	assert.deepEqual(
		pieces.map(({ filament, corners }) => [filament, solid(corners)]),
		[
			[0, { volume: 400, open: 0 }],
			[1, { volume: 400, open: 0 }],
			[0, { volume: 400, open: 0 }],
			[2, { volume: 800, open: 0 }],
			[2, { volume: 128, open: 0 }],
		],
	);
	// Stripes from one spool stay one piece, as they are.
	assert.deepEqual(
		piecesOf(corners, paint, () => 0).map(({ corners }) => corners),
		[first, second],
	);
	assert.throws(() => piecesOf(corners, paint.slice(1), () => 0), /don't belong/);
});

test("each color gets the loaded spool that looks most like it, unless another was picked", () => {
	const spool = (id: number, color: string | null, type = "PLA") => ({ id, name: `Spool ${id}`, type, color });
	const trays = [spool(0, "#101010"), spool(1, "#C12E1F"), spool(2, "#0A2989"), spool(3, "#D8232A", "PETG"), spool(4, null), spool(254, "#D8232A")];
	const loaded = spoolsFor("PLA", 2, trays);
	// The holder outside the AMS prints only a design in one color, and PETG doesn't go with PLA.
	assert.deepEqual(
		loaded.map(({ id }) => id),
		[0, 1, 2, 4],
	);
	assert.ok(spoolsFor("PLA", 1, trays).some(({ id }) => id === 254));
	const pick = (chosen: Record<string, number>) =>
		chooseSpools(["#d8232a", "#1d5fd0"], loaded, (color) => chosen[color!]).map(({ design, tray }) => [design, tray]);
	assert.deepEqual(pick({}), [
		["#d8232a", 1],
		["#1d5fd0", 2],
	]);
	assert.deepEqual(pick({ "#1d5fd0": 0 }), [
		["#d8232a", 1],
		["#1d5fd0", 0],
	]);
	// A picked spool that was taken out counts no more.
	assert.deepEqual(pick({ "#1d5fd0": 9 }), pick({}));
});
