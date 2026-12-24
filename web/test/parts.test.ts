import assert from "node:assert/strict";
import { test } from "node:test";
import type { DesignBody } from "../../src/api.ts";
import { changesSince, groupsOf } from "../../src/bodies.ts";
import { apart, type Box, orderOf, stack } from "../src/apart.ts";

const body = (name: string, mesh: string, volume: number, x = 0): DesignBody => ({ name, triangles: 12, mesh, measures: [volume, 1, 1, 1, 1], at: [x, 0, 0] });

test("a version tells what is new, changed, moved and gone, and a new name alone is nothing", () => {
	const before = [body("Case", "a", 10), body("Lid", "b", 20), body("Foot", "c", 30), body("Clip", "d", 40), body("Knob", "e", 50)];
	const now = [body("Case", "a2", 11), body("Lid", "b2", 20, 5), body("Stand", "c", 30), body("Light bar", "f", 60), body("Knob", "e", 50)];
	assert.deepEqual(changesSince(now, before), { changes: ["changed", "moved", undefined, "new", undefined], gone: ["Clip"] });
});

test("numbered bodies are one kind of part, and a name that ends in a number stays when it is alone", () => {
	assert.deepEqual(groupsOf(["Keycap 1", "switch_plate", "Keycap 2", "Board v2"]), [
		{ name: "Keycap", bodies: [0, 2] },
		{ name: "Switch plate", bodies: [1] },
		{ name: "Board v2", bodies: [3] },
	]);
});

const box = (x: number, y: number, z: number, [w, d, h]: number[]): Box => ({ min: [x, y, z], max: [x + w!, y + d!, z + h!] });
test("stacked parts rise in their order, a bar in the wall comes out, and what lies side by side stays", () => {
	const keyboard = [
		[box(8, 11, 18, [80, 54, 2])],
		[box(0, 0, 3, [96, 76, 25])],
		[box(18, 0, 9, [60, 3, 10])],
		[box(11, 14, 30, [22, 22, 9]), box(61, 39, 30, [22, 22, 9])],
		[box(0, 0, 0, [96, 76, 3])],
	];
	// The case is closed above the plate and open below it.
	const [plate, shell, bar, keys, base] = apart(keyboard, (_outer, _inner, side) => side === "above");
	const bottom = (group: number, move: number[]) => Math.min(...keyboard[group]!.map(({ min }) => min[2])) + move[2]!;
	const top = (group: number, move: number[]) => Math.max(...keyboard[group]!.map(({ max }) => max[2])) + move[2]!;
	assert.deepEqual(base, [0, 0, 0]);
	assert.ok(bottom(0, plate!) > top(4, base!), "the plate is above the base");
	assert.ok(bottom(1, shell!) > top(0, plate!), "the case is above its plate, which leaves it below");
	assert.ok(bottom(3, keys!) > top(1, shell!), "the keys are on top");
	assert.ok(bar![1] < -3 && bar![2] === shell![2], "the bar comes out of the front at the height of the case");
	assert.deepEqual(
		apart([[box(0, 0, 0, [70, 96, 26])], [box(80, 0, 0, [70, 96, 3])]], () => false),
		[
			[0, 0, 0],
			[0, 0, 0],
		],
	);
});

test("labels never lie on each other or leave the view, and lines that would cross change places", () => {
	const at = { x: 232, start: 15, room: 399 };
	const ends = [
		{ x: 143, y: 137 },
		{ x: 165, y: 194 },
		{ x: 187, y: 222 },
		{ x: 76, y: 254 },
		{ x: 157, y: 258 },
	];
	const heights = [26, 45, 45, 26, 26];
	const order = orderOf(ends, heights, at);
	assert.deepEqual(order, [0, 1, 2, 4, 3]);
	const low = ends.map(({ x }) => ({ x, y: 395 }));
	const tops = stack(order, low, heights, at.room);
	for (const [n, i] of order.entries()) {
		assert.ok(tops[i]! >= 0 && tops[i]! + heights[i]! <= at.room);
		if (n) assert.ok(tops[i]! >= tops[order[n - 1]!]! + heights[order[n - 1]!]!);
	}
});
