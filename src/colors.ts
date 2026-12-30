// The colors a design is meant to have: of whole bodies, and of bands from one height to another. The design's own file
// keeps both, so they follow it through versions, undo, copies and share links. Also which loaded spools print them.
import type { Band, DesignBody, DirectPrinter, Paint, SpoolUse } from "./api.ts";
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

/** The color of a body from this height up to the next stripe, in mm. The first one begins at the bottom. */
type Stripe = { color: string | null; from: number };
function stripesOf({ color, bands }: Paint): Stripe[] {
	const stripes: Stripe[] = [];
	let top = -Infinity;
	for (const { color: own, from = -Infinity, to = Infinity } of bands ?? [{ color: color ?? null }]) {
		if (from > top) stripes.push({ color: null, from: top });
		stripes.push({ color: own, from });
		top = to;
	}
	if (top < Infinity) stripes.push({ color: null, from: top });
	return stripes;
}
/** Every color of a mesh that has some. Null stands for what has none of its own. */
export const colorsIn = (paint: readonly Paint[]) => [...new Set(paint.flatMap(stripesOf).map(({ color }) => color))];

/** What one filament prints of one body: a closed mesh. */
export type Piece = { filament: number; corners: Float32Array; color: string | null };
/**
 * Takes a mesh apart by what prints it. A striped body is cut where its filament changes, and what lies beyond a cut is
 * laid flat onto it. That closes each piece: seen from above, the flattened faces cover the cut exactly.
 */
export function piecesOf(corners: Float32Array, paints: readonly Paint[], filamentOf: (color: string | null) => number): Piece[] {
	if (paints.reduce((sum, { triangles }) => sum + triangles, 0) * 9 !== corners.length) throw new Error("The colors don't belong to this model");
	let next = 0;
	return paints.flatMap((paint) => {
		const body = corners.subarray(next, (next += paint.triangles * 9));
		let [bottom, top] = [Infinity, -Infinity];
		for (let n = 2; n < body.length; n += 3) [bottom, top] = [Math.min(bottom, body[n]!), Math.max(top, body[n]!)];
		const stripes = stripesOf(paint)
			.map(({ color, from }) => ({ color, from, filament: filamentOf(color) }))
			.filter(({ filament }, n, all) => filament !== all[n - 1]?.filament);
		if (stripes.length === 1) return [{ filament: stripes[0]!.filament, corners: body, color: stripes[0]!.color }];
		const cuts = stripes.slice(1).map(({ from }) => from);
		const faces: Corner[][] = [];
		for (let at = 0; at < body.length; at += 9) {
			let left = [0, 3, 6].map((n): Corner => [body[at + n]!, body[at + n + 1]!, body[at + n + 2]!, body[at + n + 2]!]);
			for (const height of cuts) {
				if (left.every(([, , , h]) => h >= height - SAME) || left.every(([, , , h]) => h <= height + SAME)) continue;
				faces.push(cut(left, height, -1));
				left = cut(left, height, 1);
			}
			faces.push(left);
		}
		return stripes.map(({ color, from, filament }, n) => {
			const [low, high] = [Math.max(from, bottom), Math.min(cuts[n] ?? top, top)];
			const piece: number[] = [];
			for (const face of faces)
				for (let n = 1; n < face.length - 1; n++)
					for (const [x, y, z] of [face[0]!, face[n]!, face[n + 1]!]) piece.push(x, y, Math.min(high, Math.max(low, z)));
			return { filament, corners: new Float32Array(piece), color };
		});
	});
}

/** Lightness and hue as the eye tells them apart, so that the distance of two colors says how different they look. */
function lab(color: string): [number, number, number] {
	const [r, g, b] = [1, 3, 5].map((at) => {
		const value = parseInt(color.slice(at, at + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089].map(
		(value) => (value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116),
	) as [number, number, number];
	return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
function closest<T extends { color: string | null }>(color: string, all: readonly T[]): T | undefined {
	const wanted = lab(color);
	const far = ({ color }: T) => (color ? Math.hypot(...lab(color).map((value, n) => value - wanted[n]!)) : Infinity);
	return all.toSorted((a, b) => far(a) - far(b))[0];
}

const NAMES = Object.entries({
	white: "#ffffff",
	"light gray": "#c4c4c4",
	gray: "#808080",
	black: "#111111",
	red: "#d8232a",
	orange: "#ff7a1a",
	yellow: "#ffd21f",
	green: "#1f9d4d",
	"light green": "#8fd14f",
	teal: "#12a5a0",
	"light blue": "#6cb8ee",
	blue: "#1d5fd0",
	"dark blue": "#152a6b",
	purple: "#7a3fb8",
	pink: "#f28ab5",
	brown: "#7a4a28",
	beige: "#e8d6b0",
}).map(([name, color]) => ({ name, color }));
export const colorName = (color: string | null) => (color ? closest(color, NAMES)!.name : "unknown color");

/** The spool holder outside the AMS. A print can't change to or from it by itself. */
export const EXTERNAL = 254;
type Spool = DirectPrinter["trays"][number];
/** The loaded spools of a material that so many colors can print from. */
export const spoolsFor = <T extends Spool>(material: string, colors: number, trays: readonly T[]): T[] =>
	trays.filter(({ id, type }) => type?.toUpperCase() === material.toUpperCase() && (colors === 1 || id !== EXTERNAL));

/** What the design shows where no color was chosen. */
export const PLAIN = "#ffd21f";
/** The spool for each color: the chosen one while it is loaded, else the one that looks most like it. */
export function chooseSpools(colors: readonly (string | null)[], spools: readonly Spool[], chosen: (color: string | null) => number | undefined): SpoolUse[] {
	return colors.flatMap((design) => {
		const wanted = chosen(design);
		const spool = spools.find(({ id }) => id === wanted) ?? closest(design ?? PLAIN, spools);
		return spool ? [{ design, tray: spool.id, name: spool.name, color: spool.color }] : [];
	});
}
