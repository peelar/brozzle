import assert from "node:assert/strict";
import { test } from "node:test";
import type { DesignBody, Instructions, PurchasedPart, Reference } from "../../src/api.ts";
import { changesSince, groupsOf } from "../../src/bodies.ts";
import { apart, type Box, orderOf, stack } from "../src/apart.ts";
import { boughtIn } from "../src/bought-parts.ts";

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

test("a bought part shows only where its project places it, and says when its size isn't checked", () => {
	const vouched = (by: "you" | "maker" | "photo") => ["Width", "Depth", "Height"].map((size) => ({ size, by }));
	const at = (x: number, more: Partial<Reference> = {}): Reference => ({
		x,
		y: 0,
		z: 5,
		width: 10,
		depth: 8,
		height: 3,
		holes: [],
		checked: vouched("maker"),
		...more,
	});
	const buy = (name: string, quantity: number, reference?: Reference): PurchasedPart => ({
		id: name,
		name,
		variant: "",
		quantity,
		owned: false,
		source: "",
		url: "",
		...(reference && { reference }),
	});
	const link = (design: string) => ({ design, version: 0, follows: true, requirement: "" });
	const parts = [
		buy("Switch", 6, at(0, { design: "case", also: [{ x: 20, y: 0, z: 5, spin: 90 }] })),
		buy("Board", 1, at(40, { design: "case", checked: vouched("maker").slice(1) })),
		buy("Speaker", 1, at(60, { design: "case", checked: vouched("photo") })),
		buy("Amplifier", 1, at(0, { unplaced: true })),
		buy("Cable", 1),
		buy("Clip screw", 2, at(0, { design: "clip" })),
		// Placed before a part said in which design.
		buy("Magnet", 1, at(80)),
	];
	const project = { designs: [link("case"), link("clip")], parts };
	const stacked = [body("Base", "a", 1), { ...body("Case", "b", 1), at: [0, 0, 3] as [number, number, number] }];
	const own = boughtIn(project, "case", stacked, undefined);
	assert.deepEqual(
		own.bought.map(({ name, bodies, isUnsure }) => [name, bodies.length, isUnsure]),
		[
			["Switch", 2, false],
			["Board", 1, true],
			["Speaker", 1, true],
		],
	);
	const [, turned] = own.bought[0]!.bodies as Reference[][];
	assert.deepEqual([turned![0]!.x, turned![0]!.spin], [20, 90]);
	assert.deepEqual(own.missing, ["4 × Switch", "Amplifier", "Cable", "Magnet"]);
	assert.deepEqual(boughtIn(project, "clip", stacked, undefined).missing, ["Clip screw"]);
	assert.deepEqual(boughtIn(project, "stand", stacked, undefined), { bought: [], missing: [], isAssembled: false });

	// Laid out for printing, the places are those of the instructions. One put together keeps the project's.
	const guide = { id: "g", parts: [{ name: "Base" }, { name: "Case" }, { name: "switch", need: 0 }], resized: ["switch"] } as unknown as Instructions;
	const flat = stacked.map((one) => ({ ...one, at: [0, 0, 0] as [number, number, number] }));
	const assembled = boughtIn(project, "case", flat, guide);
	assert.deepEqual(assembled.bought, [{ name: "Switch", bodies: ["api/instructions/g/2.stl"], isUnsure: true }]);
	assert.equal(assembled.isAssembled, true);
	assert.equal(boughtIn(project, "case", stacked, guide).isAssembled, false);
});
