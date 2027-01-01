// The eval's grader, on parts made from formulas: one that does what the brief asks passes, and each common mistake fails its own check.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSolid, type Point, unprintable } from "./solid.ts";
import { grade, TASKS } from "./tasks.ts";

/** The distance to a surface in mm, negative inside. */
type Shape = (p: Point) => number;
const any =
	(...shapes: Shape[]): Shape =>
	(p) =>
		Math.min(...shapes.map((shape) => shape(p)));
const all =
	(...shapes: Shape[]): Shape =>
	(p) =>
		Math.max(...shapes.map((shape) => shape(p)));
const cut =
	(shape: Shape, ...holes: Shape[]): Shape =>
	(p) =>
		Math.max(shape(p), ...holes.map((hole) => -hole(p)));
/** Its flat faces are on grid lines, so their distance is stretched to leave the round ones beside them exact. */
const box =
	(low: Point, high: Point): Shape =>
	(p) =>
		50 * Math.max(...p.map((value, k) => Math.max(low[k]! - value, value - high[k]!)));
/** A cylinder or cone about a line along an axis; its radius grows by `slope` for each mm along. */
const round =
	(axis: "x" | "y" | "z", [u, v]: [number, number], radius: number, slope = 0): Shape =>
	([x, y, z]) => {
		const [a, b, along] = axis === "x" ? [y, z, x] : axis === "y" ? [x, z, y] : [x, y, z];
		return Math.hypot(a - u, b - v) - (radius + slope * along);
	};
/** Grid lines at every one of these places and just beside it, at most `step` mm apart. Flat faces there keep their sharp edges. */
const lines = (step: number, ...marks: number[]) => {
	const places = [...new Set(marks.flatMap((mark) => [mark - 0.01, mark, mark + 0.01]))].toSorted((a, b) => a - b);
	return places.flatMap((from, n) => {
		const gap = (places[n + 1] ?? from) - from;
		const count = Math.max(1, Math.ceil(gap / step - 1e-9));
		return Array.from({ length: gap ? count : 1 }, (_, k) => from + (gap * k) / count);
	});
};
const both = (...marks: number[]) => marks.flatMap((mark) => [-mark, mark]);

/** The surface of a shape as triangles, from six tetrahedra in each cell of a grid. */
function mesh(shape: Shape, xs: number[], ys: number[], zs: number[]): Float32Array {
	const values = new Float64Array(xs.length * ys.length * zs.length);
	const id = (i: number, j: number, k: number) => i + xs.length * (j + ys.length * k);
	for (const [k, z] of zs.entries()) for (const [j, y] of ys.entries()) for (const [i, x] of xs.entries()) values[id(i, j, k)] = shape([x, y, z]) || 1e-9;
	const corners: number[] = [];
	const routes = [
		[1, 2, 4],
		[1, 4, 2],
		[2, 1, 4],
		[2, 4, 1],
		[4, 1, 2],
		[4, 2, 1],
	];
	for (let k = 0; k + 1 < zs.length; k++)
		for (let j = 0; j + 1 < ys.length; j++)
			for (let i = 0; i + 1 < xs.length; i++) {
				const at = (bits: number) => id(i + (bits & 1), j + ((bits >> 1) & 1), k + (bits >> 2));
				let inside = 0;
				for (let bits = 0; bits < 8; bits++) if (values[at(bits)]! < 0) inside++;
				if (inside === 0 || inside === 8) continue;
				const place = (bits: number): Point => [xs[i + (bits & 1)]!, ys[j + ((bits >> 1) & 1)]!, zs[k + (bits >> 2)]!];
				for (const [a, b] of routes) {
					const four = [0, a!, a! + b!, 7];
					const [within, without] = [four.filter((bits) => values[at(bits)]! < 0), four.filter((bits) => values[at(bits)]! >= 0)];
					if (!within.length || !without.length) continue;
					const edge = (one: number, other: number): Point => {
						// From the same end for every cell, so that neighbors agree to the last bit.
						const [p, q] = at(one) < at(other) ? [one, other] : [other, one];
						const share = values[at(p)]! / (values[at(p)]! - values[at(q)]!);
						const [from, to] = [place(p), place(q)];
						return from.map((value, n) => value + share * (to[n]! - value)) as Point;
					};
					const points =
						within.length === 2
							? [edge(within[0]!, without[0]!), edge(within[0]!, without[1]!), edge(within[1]!, without[1]!), edge(within[1]!, without[0]!)]
							: within.length === 1
								? without.map((other) => edge(within[0]!, other))
								: within.map((one) => edge(one, without[0]!));
					const [o, n] = [place(within[0]!), place(without[0]!)];
					for (let t = 1; t + 1 < points.length; t++) {
						const [p, q, r] = [points[0]!, points[t]!, points[t + 1]!];
						const u = q.map((value, m) => value - p[m]!);
						const v = r.map((value, m) => value - p[m]!);
						const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
						const outward = normal.reduce((sum, value, m) => sum + value * (n[m]! - o[m]!), 0) > 0;
						corners.push(...p, ...(outward ? [...q, ...r] : [...r, ...q]));
					}
				}
			}
	return new Float32Array(corners);
}

const failures = (id: string, corners: Float32Array) => {
	const task = TASKS.find((one) => one.id === id)!;
	return grade(task, corners).flatMap(({ name, passed }) => (passed ? [] : [name]));
};

describe("adapter plate", () => {
	const made = ({ screw = 2.25, pocket = 3, corner = 6 } = {}) => {
		const screws = [-35, 35].flatMap((x) => [-20, 20].map((y): [number, number] => [x, y]));
		const outline: Shape = ([x, y]) => {
			const [a, b] = [Math.abs(x) - 45 + corner, Math.abs(y) - 30 + corner];
			return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - corner;
		};
		return mesh(
			cut(
				all(outline, box([-50, -50, 0], [50, 50, 6])),
				...screws.flatMap((at) => [round("z", at, screw), round("z", at, -1.5, 1)]),
				round("z", [0, 0], 11),
				all(round("z", [0, 0], 16), box([-50, -50, 6 - pocket], [50, 50, 9])),
			),
			lines(0.6, ...both(45, 46)),
			lines(0.6, ...both(30, 31)),
			lines(0.5, -1, 0, 6 - pocket, 6, 7),
		);
	};
	it("passes as asked", () => assert.deepEqual(failures("adapter-plate", made()), []));
	it("fails with narrow screw holes", () => assert.deepEqual(failures("adapter-plate", made({ screw: 2 })), ["screw holes"]));
	it("fails with a shallow pocket", () => assert.deepEqual(failures("adapter-plate", made({ pocket: 2 })), ["pocket"]));
	it("fails with square corners", () => assert.deepEqual(failures("adapter-plate", made({ corner: 0.01 })), ["round corners"]));
});

describe("board box", () => {
	const made = ({ play = 0.25, space = 1, port = 3, lip = 3, tongue = 0 } = {}) => {
		const [x, y] = [(65 + space) / 2, (45 + space) / 2];
		const body = cut(
			box([-x - 2, -y - 2, 0], [x + 2, y + 2, 22]),
			box([-x, -y, 2], [x, y, 30]),
			box([x - 1, -5, 2 + port], [x + 3, 5, tongue ? 30 : 7 + port]),
		);
		const far = 2 * y + 10;
		const lid = any(
			box([-x - 2, far - y - 2, 0], [x + 2, far + y + 2, 2]),
			cut(
				box([-x + play, far - y + play, 1], [x - play, far + y - play, 2 + lip]),
				box([-x + play + 1.6, far - y + play + 1.6, 2], [x - play - 1.6, far + y - play - 1.6, 9]),
			),
			...(tongue ? [box([x, far - 4.75, 1], [x + 2, far + 4.75, tongue])] : []),
		);
		return mesh(
			any(body, lid),
			lines(3, ...both(x - play - 1.6, x - play, x, x + 2, x + 3)),
			lines(3, ...both(5, y, y + 2, y + 3), ...both(4.75, y - play - 1.6, y - play, y + 2, y + 3).map((mark) => far + mark)),
			lines(2, -1, 0, 1, 2, 2 + lip, 2 + port, 7 + port, tongue, 22, 23),
		);
	};
	it("passes as asked", () => assert.deepEqual(failures("board-box", made()), []));
	it("fails when the lid has no play", () => assert.deepEqual(failures("board-box", made({ play: 0 })), ["play of the lid"]));
	it("fails when the lid is loose", () => assert.deepEqual(failures("board-box", made({ play: 0.9 })), ["play of the lid"]));
	it("fails when the board has no room", () => assert.ok(failures("board-box", made({ space: -0.6 })).includes("board fits")));
	it("fails when the opening is too high", () => assert.deepEqual(failures("board-box", made({ port: 5 })), ["USB opening"]));
	it("passes when the lid closes the top of the opening", () => assert.deepEqual(failures("board-box", made({ tongue: 14 })), []));
	it("fails when the opening stays open to the top", () => assert.deepEqual(failures("board-box", made({ tongue: 6 })), ["USB opening"]));
});

describe("pipe clip", () => {
	const made = ({ mouth = 8, bore = 10.2, head = 4, hole = 2.25, pointed = false } = {}) => {
		const roof: Shape = ([x, , z]) => (pointed && z > 7.5 ? (Math.abs(x) + z - 7.5) / Math.SQRT2 - hole : 1);
		const y = 16;
		return mesh(
			cut(
				all(any(round("z", [0, y], bore + 2.4), box([-12, 0, 0], [12, 10, 15])), box([-20, 0, 0], [20, 40, 15])),
				round("z", [0, y], bore),
				box([-mouth, y, -1], [mouth, 40, 16]),
				round("y", [0, 7.5], hole),
				roof,
				// Widest where the head ends, 0.6 mm behind the pipe.
				all(round("y", [0, 7.5], head - 5.2, 1), box([-9, 0, -9], [9, 5.2, 20])),
				all(round("y", [0, 7.5], head), box([-9, 5.2, -9], [9, 16, 20])),
			),
			lines(0.4, ...both(mouth, 12, bore + 3)),
			lines(0.4, -1, 0, 5.2, y, y + bore + 3),
			lines(0.5, -1, 0, 15, 16),
		);
	};
	it("passes as asked", () => assert.deepEqual(failures("pipe-clip", made()), []));
	it("fails when the pipe can fall out", () => assert.ok(failures("pipe-clip", made({ mouth: 10.1 })).includes("mouth")));
	it("fails when the pipe doesn't fit", () => assert.ok(failures("pipe-clip", made({ bore: 9.7 })).includes("pipe fits")));
	it("fails without room for the screw head", () => assert.deepEqual(failures("pipe-clip", made({ head: 3.6 })), ["countersink"]));
	it("passes with a pointed top on the hole", () => assert.deepEqual(failures("pipe-clip", made({ pointed: true })), []));
	it("fails with a wide hole", () => assert.ok(failures("pipe-clip", made({ hole: 2.9 })).includes("screw hole")));
});

describe("phone stand", () => {
	const made = ({ tilt = 70, slot = 9, lift = 36, back = 90, room = 11.6 } = {}) => {
		const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
		const turned =
			(shape: Shape): Shape =>
			([x, y, z]) =>
				shape([x, (y - 60) * cos + z * sin - lift, -(y - 60) * sin + z * cos]);
		const sides = (shape: Shape) => cut(shape, box([-slot, -500, -500], [slot, 500, 500]));
		return mesh(
			all(
				any(
					turned(box([-40, -60, -6], [40, back, 0])),
					sides(turned(any(box([-40, -60, -6], [40, 0, 17]), box([-40, -60, room], [40, 7, 17])))),
					sides(box([-40, 15, 0], [40, 110, 5])),
					box([-40, 60, 0], [40, 110, 5]),
				),
				box([-60, 0, 0], [60, 110.5, 200]),
			),
			lines(4, ...both(slot, 40, 41)),
			lines(0.8, 0, 15, 110, 111),
			lines(0.8, -1, 0, 5, 130),
		);
	};
	it("passes as asked", () => assert.deepEqual(failures("phone-stand", made()), []));
	it("passes with a slot of exactly the phone's thickness", () => assert.deepEqual(failures("phone-stand", made({ room: 11.05 })), []));
	it("fails with a slot that is too narrow", () => assert.ok(failures("phone-stand", made({ room: 10 })).includes("holds the phone")));
	it("fails without room for the plug", () => assert.deepEqual(failures("phone-stand", made({ slot: 4 })), ["room for the plug"]));
	it("fails when the phone is too low for the plug", () => assert.deepEqual(failures("phone-stand", made({ lift: 15 })), ["room for the plug"]));
	it("fails when the back is too short", () => assert.ok(failures("phone-stand", made({ back: 45 })).includes("holds the phone")));
});

describe("folding hinge", () => {
	const made = ({ gap = 0.4, pin = 2 } = {}) => {
		const axis: [number, number] = [0, 4.5];
		const barrel = round("x", axis, 4.5);
		const [from, to] = [12 + gap, 28 - gap];
		const near = 4.5 + gap;
		const sides = any(box([0, -50, -1], [12, 50, 20]), box([28, -50, -1], [40, 50, 20]));
		const center = box([from, -50, -1], [to, 50, 20]);
		const a = any(
			all(any(barrel, box([0, -30, 0], [40, 0, 4])), sides),
			box([0, -30, 0], [40, -near, 4]),
			all(round("x", axis, pin), box([5, -9, 0], [35, 9, 9])),
		);
		const b = any(cut(all(any(barrel, box([0, 0, 0], [40, 30, 4])), center), round("x", axis, pin + gap)), box([0, near, 0], [40, 30, 4]));
		return mesh(
			any(a, b),
			lines(3, -1, 0, 5, 12, from, to, 28, 35, 40, 41),
			[...lines(5, -31, -30, -near), ...lines(0.2, -4.4, 0, 4.4), ...lines(5, near, 30, 31)],
			lines(0.2, -1, 0, 4, 9, 10),
		);
	};
	it("passes as asked", () => assert.deepEqual(failures("folding-hinge", made()), []));
	it("fails when the gap fuses", () => assert.ok(failures("folding-hinge", made({ gap: 0.16 })).includes("gap")));
	it("fails without a pin", () => assert.ok(failures("folding-hinge", made({ pin: -1 })).includes("stays together")));
});

describe("printing without supports", () => {
	/** Two posts with a beam behind them, whose underside slopes up from a line between the posts. */
	const made = (posts: number[], width = 44) =>
		createSolid(
			mesh(
				any(
					...posts.map((x) => box([x, 0, 0], [x + 10, 10, 30])),
					all(box([0, 10, 0], [width, 16, 30]), ([, y, z]) => (20 + (y - 10) - z) / Math.SQRT2),
				),
				lines(1, -1, 0, 10, 34, 44, 45),
				lines(1, -1, 0, 10, 16, 17),
				lines(1, -1, 0, 30, 31),
			),
		);
	it("allows a bridge that starts at the side of its posts", () => assert.equal(unprintable(made([0, 34])), undefined));
	it("finds an arm that hangs out from one post", () => assert.match(unprintable(made([0]))!, /sticks out/));
	it("finds a beam that stands on its edge", () => assert.match(unprintable(made([]))!, /in the air/));
});
