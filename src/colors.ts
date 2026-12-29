// The colors a design is meant to have: of whole bodies, and of bands from one height to another. The design's own file
// keeps both, so they follow it through versions, undo, copies and share links. Nothing here reaches a slice or a print.
import type { Band, DesignBody, Paint } from "./api.ts";
import { stlCorners } from "./project.ts";

/** What SolidCraft keeps for another program has a key like this. */
export const COLORS_KEY = "app.brozzle.colors";
/** Heights are expressions, such as `tray_height - 5 mm`, so that a band moves with the size it depends on. */
export type StoredBand = { color: string; body?: string; from?: string; to?: string };

const isColor = (value: unknown): value is string => typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
const isText = (value: unknown) => value === undefined || (typeof value === "string" && value.length <= 200);

/** What a design's metadata says, with only what this knows. A shared file may hold anything. */
export function storedBands(metadata: unknown): StoredBand[] {
	const value = (metadata as Record<string, { bands?: unknown }> | null | undefined)?.[COLORS_KEY]?.bands;
	if (!Array.isArray(value)) return [];
	return value.slice(0, 100).flatMap((band): StoredBand[] => {
		const { color, body, from, to } = (band ?? {}) as StoredBand;
		if (!isColor(color) || ![body, from, to].every(isText)) return [];
		return [{ color, ...(body !== undefined && { body }), ...(from !== undefined && { from }), ...(to !== undefined && { to }) }];
	});
}

/** Closer than this, in mm, is the same height. */
const SAME = 1e-4;
const at = ({ from = -Infinity, to = Infinity }: Band, height: number) => height >= from && height < to;

/**
 * What a body shows: one color, or bands from the bottom up that don't overlap. `color` is the body's own, and `range`
 * its lowest and highest point. `height` works out an expression in mm. A band whose height can't be worked out is left out.
 */
export function shownColors(
	{ body, color, range: [low, high] }: { body: string; color: string | undefined; range: readonly [number, number] },
	stored: readonly StoredBand[],
	height: (expression: string) => number | undefined,
): Pick<DesignBody, "color" | "bands"> {
	const own = stored.flatMap((band): Band[] => {
		if (band.body !== undefined && band.body !== body) return [];
		const from = band.from === undefined ? -Infinity : height(band.from);
		const to = band.to === undefined ? Infinity : height(band.to);
		return from === undefined || to === undefined || from >= to ? [] : [{ color: band.color, from, to }];
	});
	const ends = own.flatMap(({ from, to }) => [from!, to!]).filter((end) => end > low + SAME && end < high - SAME);
	const heights = [low, ...new Set(ends.sort((a, b) => a - b)), high];
	const bands: (Omit<Band, "color"> & { color: string | undefined })[] = [];
	for (const [i, from] of heights.slice(0, -1).entries()) {
		const to = heights[i + 1]!;
		const shown = own.findLast((band) => at(band, (from + to) / 2))?.color ?? color;
		const last = bands.at(-1);
		if (last?.color === shown && last) last.to = to;
		else bands.push({ color: shown, from, to });
	}
	// The outer ones have no end, so that rounding never leaves a sliver at the top or bottom.
	delete bands[0]!.from;
	delete bands.at(-1)!.to;
	if (bands.length === 1) return bands[0]!.color ? { color: bands[0]!.color } : {};
	return { bands: bands.flatMap(({ color, ...ends }) => (color ? [{ color, ...ends }] : [])) };
}

const hasColor = ({ color, bands }: Pick<DesignBody, "color" | "bands">) => !!color || !!bands;
/** The colors of a mesh, or nothing when none was chosen. */
export const paintOf = (bodies: readonly Paint[] | undefined): Paint[] | undefined =>
	bodies?.some(hasColor) ? bodies.map(({ triangles, color, bands }) => ({ triangles, ...(color && { color }), ...(bands && { bands }) })) : undefined;

/** The colors of a mesh made from a design's file, without the CAD program that wrote it. `bodies` are its names and triangles, in order. */
export function paintIn(
	source: { metadata?: object; appearances?: { bodies?: Record<string, { color?: readonly number[] }> } },
	stl: Uint8Array,
	bodies: readonly (readonly [name: string, triangles: number])[],
	height: (expression: string) => number | undefined,
): Paint[] | undefined {
	const stored = storedBands(source.metadata);
	const looks = source.appearances?.bodies ?? {};
	if (!stored.length && !Object.keys(looks).length) return undefined;
	const corners = stlCorners(stl);
	let next = 0;
	return paintOf(
		bodies.map(([body, triangles]) => {
			const range: [number, number] = [Infinity, -Infinity];
			for (const end = next + triangles * 9; next < end; next += 3) {
				range[0] = Math.min(range[0], corners[next + 2]!);
				range[1] = Math.max(range[1], corners[next + 2]!);
			}
			const rgb = looks[body]?.color;
			const color = rgb && `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
			return { triangles, ...shownColors({ body, color, range }, stored, height) };
		}),
	);
}

/** The colors of the bodies that have some, as the agent reads them. */
export const describeColors = (bodies: readonly DesignBody[] | undefined) => {
	const colored = (bodies ?? []).filter(hasColor);
	return colored.length
		? colored.map(({ name, color, bands }) => ({ body: name, ...(bands ? { by_height_mm: bands } : { color }) }))
		: "None chosen, so the user sees it in one plain color.";
};

type Corner = readonly [x: number, y: number, z: number, height: number];

/** SolidCraft shows the colors of whole bodies itself, but none by height. */
export const hasBands = (paint: readonly Paint[] | undefined) => !!paint?.some(({ bands }) => bands);

/** The part of a face on one side of a height. */
function cut(face: readonly Corner[], height: number, side: 1 | -1): Corner[] {
	const kept: Corner[] = [];
	for (const [i, corner] of face.entries()) {
		const next = face[(i + 1) % face.length]!;
		const [a, b] = [(corner[3] - height) * side, (next[3] - height) * side];
		if (a >= -SAME) kept.push(corner);
		if ((a > SAME && b < -SAME) || (a < -SAME && b > SAME)) {
			// From the lower one, so that the face across the edge gets the very same point.
			const [low, high] = corner[3] < next[3] ? [corner, next] : [next, corner];
			const share = (height - low[3]) / (high[3] - low[3]);
			const mix = (axis: 0 | 1 | 2) => low[axis] + (high[axis] - low[axis]) * share;
			kept.push([mix(0), mix(1), mix(2), height]);
		}
	}
	return kept;
}

/**
 * Cuts the triangles of a mesh where a band begins or ends, and says the color of each. `rest` is that of what has none.
 * A flat face at the height where two bands meet has the color of the layer it belongs to: a top that of the band below.
 */
export function painted(corners: Float32Array, paints: readonly Paint[], rest: string): { corners: Float32Array; colors: string[] } {
	const out: number[] = [];
	const colors: string[] = [];
	let next = 0;
	for (const { triangles, color = rest, bands = [], up: [ux, uy, uz] = [0, 0, 1], base = 0 } of paints) {
		const cuts = [...new Set(bands.flatMap(({ from, to }) => [from, to].filter((end) => end !== undefined)))].sort((a, b) => a - b);
		for (const end = next + triangles * 9; next < end; next += 9) {
			if (!cuts.length) {
				for (let n = 0; n < 9; n++) out.push(corners[next + n]!);
				colors.push(color);
				continue;
			}
			const face = [0, 3, 6].map((n): Corner => {
				const [x, y, z] = [corners[next + n]!, corners[next + n + 1]!, corners[next + n + 2]!];
				return [x, y, z, x * ux + y * uy + z * uz + base];
			});
			const [low, high] = [Math.min(...face.map(([, , , h]) => h)), Math.max(...face.map(([, , , h]) => h))];
			let left: Corner[] = face;
			const pieces: Corner[][] = [];
			for (const height of cuts) {
				if (height <= low + SAME || height >= high - SAME) continue;
				pieces.push(cut(left, height, -1));
				left = cut(left, height, 1);
			}
			pieces.push(left);
			for (const piece of pieces) {
				if (piece.length < 3) continue;
				const heights = piece.map(([, , , h]) => h);
				let middle = (Math.min(...heights) + Math.max(...heights)) / 2;
				if (high - low <= SAME) {
					const [a, b, c] = face as [Corner, Corner, Corner];
					const [p, q] = [[0, 1, 2].map((n) => b[n]! - a[n]!), [0, 1, 2].map((n) => c[n]! - a[n]!)] as [number[], number[]];
					const facing = (p[1]! * q[2]! - p[2]! * q[1]!) * ux + (p[2]! * q[0]! - p[0]! * q[2]!) * uy + (p[0]! * q[1]! - p[1]! * q[0]!) * uz;
					middle += facing > 0 ? -2 * SAME : 2 * SAME;
				}
				const own = bands.find((band) => at(band, middle))?.color ?? rest;
				for (let n = 1; n < piece.length - 1; n++) {
					for (const [x, y, z] of [piece[0]!, piece[n]!, piece[n + 1]!]) out.push(x, y, z);
					colors.push(own);
				}
			}
		}
	}
	return { corners: new Float32Array(out), colors };
}
