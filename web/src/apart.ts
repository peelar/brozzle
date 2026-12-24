// Where the parts of a design go when it is pulled apart, where their labels stand, and their colors. Nothing is drawn here.
import type { BodyGroup } from "../../src/bodies.ts";

export type Vec = [number, number, number];
export type Box = { min: Vec; max: Vec };

const span = ({ min, max }: Box, axis: number) => max[axis]! - min[axis]!;
const middle = ({ min, max }: Box, axis: number) => (max[axis]! + min[axis]!) / 2;
const around = (boxes: readonly Box[]): Box => ({
	min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as Vec,
	max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as Vec,
});
/** How far two boxes reach into each other along an axis. Not above 0 when they don't. */
const shared = (a: Box, b: Box, axis: number) => Math.min(a.max[axis]!, b.max[axis]!) - Math.max(a.min[axis]!, b.min[axis]!);
/** One lies over the other, seen from above. Parts that only touch at an edge don't. */
const isOver = (a: Box, b: Box) => [0, 1].every((axis) => shared(a, b, axis) > 0.1 * Math.min(span(a, axis), span(b, axis)));

/** Room between two parts, as a share of the longest side of the design. More with bought parts, which are small and lie under wide ones. */
export const GAP = 0.24;
export const WIDE_GAP = 0.34;

/**
 * How far each group of parts moves. What lies over another part rises above it, in the order they are stacked. A thin
 * part in an outer wall comes out sideways, at the height of the wall. Parts that lie side by side, as for printing,
 * stay where they are. A part inside another leaves it on the side where nothing is in its way: `isClosed` says whether
 * group `outer` covers group `inner` on its upper or lower side.
 */
export function apart(groups: readonly (readonly Box[])[], isClosed: (outer: number, inner: number, side: "above" | "below") => boolean, room = GAP): Vec[] {
	const boxes = groups.map(around);
	const all = around(boxes);
	const longest = Math.max(span(all, 0), span(all, 1), span(all, 2));
	const gap = longest * room;
	const moves: Vec[] = groups.map(() => [0, 0, 0]);

	const aside = boxes.map((box, i) => {
		const axis = span(box, 0) < span(box, 1) ? 0 : 1;
		if (span(box, axis) >= span(box, 2) || span(box, axis) > 0.2 * span(all, axis)) return undefined;
		const off = middle(box, axis) - middle(all, axis);
		if (Math.abs(off) < 0.35 * span(all, axis)) return undefined;
		// The wall it sits in, or against.
		const wall = boxes.findIndex(
			(other, j) =>
				j !== i && [0, 1, 2].every((n) => shared(box, other, n) > (n === axis ? -1 : 0.5 * span(box, n))) && span(other, axis) > span(box, axis) * 2,
		);
		return wall < 0 ? undefined : { axis, side: Math.sign(off), wall };
	});

	const heights = boxes.map((box, i) => {
		const outer = boxes.findIndex((other, j) => j !== i && !aside[j] && [0, 1, 2].every((axis) => shared(box, other, axis) >= span(box, axis) - 0.01));
		return outer >= 0 && isClosed(outer, i, "above") && !isClosed(outer, i, "below") ? boxes[outer]!.min[2] - 0.001 : middle(box, 2);
	});
	const order = [...boxes.keys()].filter((i) => !aside[i]).sort((a, b) => heights[a]! - heights[b]! || boxes[a]!.min[2] - boxes[b]!.min[2]);
	for (const [n, i] of order.entries()) {
		const under = order.slice(0, n).filter((j) => groups[i]!.some((a) => groups[j]!.some((b) => isOver(a, b))));
		if (under.length) moves[i]![2] = Math.max(0, ...under.map((j) => boxes[j]!.max[2] + moves[j]![2] + gap - boxes[i]!.min[2]));
	}
	for (const [i, out] of aside.entries()) {
		if (!out) continue;
		moves[i]![out.axis] = out.side * gap * 1.6;
		moves[i]![2] = moves[out.wall]![2];
	}
	return moves;
}

/** Tops of labels in a column, near where each wants to be, in the `order` given, without touching. `heights` include the space between. */
export function stack(order: readonly number[], ends: readonly Point[], heights: readonly number[], room: number): number[] {
	// Each keeps its turn, however far down its part is.
	const wanted = order.map((i) => ends[i]!.y).sort((a, b) => a - b);
	const tops: number[] = [];
	let least = 0;
	for (const [n, i] of order.entries()) {
		tops[i] = Math.max(least, wanted[n]! - heights[i]! / 2);
		least = tops[i]! + heights[i]!;
	}
	let most = room;
	for (const i of order.toReversed()) {
		tops[i] = Math.max(0, Math.min(tops[i]!, most - heights[i]!));
		most = tops[i]!;
	}
	return tops;
}

export type Point = { x: number; y: number };
const side = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const isCrossing = (a: Point, b: Point, c: Point, d: Point) => side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);

/**
 * The order of a column of labels from the top. Their lines start at `x`, `start` below the top of each, and end at
 * `ends`. Labels whose lines would cross change places.
 */
export function orderOf(ends: readonly Point[], heights: readonly number[], { x, start, room }: { x: number; start: number; room: number }): number[] {
	const order = [...ends.keys()].sort((a, b) => ends[a]!.y - ends[b]!.y);
	// As many swaps as sorting them could take.
	for (let pass = 0; pass < order.length ** 2; pass++) {
		const tops = stack(order, ends, heights, room);
		const n = order.findIndex((b, n) => {
			const a = order[n - 1];
			return a !== undefined && isCrossing(ends[a]!, { x, y: tops[a]! + start }, ends[b]!, { x, y: tops[b]! + start });
		});
		if (n < 0) break;
		[order[n - 1], order[n]] = [order[n]!, order[n - 1]!];
	}
	return order;
}

/** Far enough from each other, and from the yellow that marks what changed, on a screen in daylight and for the color-blind. */
const COLORS = ["#e9dfc6", "#7fb2d6", "#ef8a6b", "#86bd95", "#b59ad6", "#5b6b7d", "#f2a9c4", "#a9835f"];

/** A color for each body: its own, or one that tells its group from the others. */
export function colorsOf(groups: readonly BodyGroup[], given: readonly (string | undefined)[]): string[] {
	const channel = (color: string, n: number) => parseInt(color.slice(1 + n * 2, 3 + n * 2), 16);
	const isClose = (a: string, b: string) => [0, 1, 2].every((n) => Math.abs(channel(a, n) - channel(b, n)) < 40);
	const taken: string[] = [];
	const colors: string[] = [];
	// Two kinds of parts in one color couldn't be told apart, so only the first of them keeps it.
	const own = groups.map(({ bodies }) => {
		const [first] = bodies.flatMap((i) => given[i] ?? []);
		if (!first || taken.some((color) => isClose(color, first))) return undefined;
		taken.push(first);
		return first;
	});
	const free = COLORS.filter((color) => !taken.some((other) => isClose(color, other)));
	let next = 0;
	for (const [n, { bodies }] of groups.entries()) {
		const other = own[n] ?? free[next++ % free.length]!;
		for (const i of bodies) colors[i] = (own[n] && given[i]) || other;
	}
	return colors;
}
