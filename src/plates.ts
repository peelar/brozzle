// Bambu Studio and OrcaSlicer save a project with several plates as one space with the plates side by side. A design
// keeps that layout, so it stays one model, and each plate is cut out of its mesh by where it lies.
import type { Paint, Plate, PlateArea } from "./api.ts";
import { paintOf } from "./colors.ts";
import { cleanText } from "./portable.ts";
import { stlCorners } from "./project.ts";

/** The parts of a 3MF that name its plates and give the size of the printer's bed. */
export const PLATES_FILE = "Metadata/model_settings.config";
export const BED_FILE = "Metadata/project_settings.config";

/** Between two plates, as a share of the bed. */
const GAP = 1 / 5;
/** As many as Bambu Studio allows in a project. */
const MOST = 36;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string) =>
	text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, hex?: string, digits?: string, name?: string) => {
		if (name) return ENTITIES[name.toLowerCase()]!;
		const code = hex ? parseInt(hex, 16) : Number(digits);
		return code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});

/** The bed's lower corner, width and depth in mm. */
function bedOf(project: string): [number, number, number, number] | undefined {
	try {
		const corners = (JSON.parse(project).printable_area as string[]).map((corner) => corner.split("x").map(Number));
		const [xs, ys] = [corners.map(([x]) => x!), corners.map(([, y]) => y!)];
		const [x, y] = [Math.min(...xs), Math.min(...ys)];
		const [width, depth] = [Math.max(...xs) - x, Math.max(...ys) - y];
		return width > 0 && depth > 0 && Number.isFinite(width + depth) ? [x, y, width, depth] : undefined;
	} catch {
		return undefined;
	}
}

/** The plates of a 3MF that have something on them, from the text of `PLATES_FILE` and `BED_FILE`. None unless there are several. */
export function readPlates(settings: string | undefined, project: string | undefined): PlateArea[] {
	const all = [...(settings ?? "").matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map(([, text]) => text!);
	const bed = project === undefined ? undefined : bedOf(project);
	if (!bed || all.length < 2 || all.length > MOST) return [];
	const [x, y, width, depth] = bed;
	const columns = Math.ceil(Math.sqrt(all.length));
	const plates = all.flatMap((text, index): PlateArea[] => {
		if (!text.includes("<model_instance>")) return [];
		const [, name = ""] = /<metadata key="plater_name" value="([^"]*)"/.exec(text) ?? [];
		const left = x + (index % columns) * width * (1 + GAP);
		const front = y - Math.floor(index / columns) * depth * (1 + GAP);
		// Each plate has half of the gap around it, since a part may hang over the edge a little.
		const [aside, before] = [(width * GAP) / 2, (depth * GAP) / 2];
		return [
			{
				number: index + 1,
				name: cleanText(decode(name), 80) || `Plate ${index + 1}`,
				area: [left - aside, front - before, left + width + aside, front + depth + before],
			},
		];
	});
	if (plates.length < 2) return [];
	// Two plates with one name are told apart by their numbers.
	const isShared = (name: string) => plates.filter((other) => other.name === name).length > 1;
	return plates.map((plate) => (isShared(plate.name) ? { ...plate, name: `${plate.name} (plate ${plate.number})` } : plate));
}

/** Left, front, right and back in mm, seen from above. */
type Area = readonly [number, number, number, number];
const plateAt = (areas: readonly Area[], x: number, y: number) =>
	areas.findIndex(([left, front, right, back]) => x >= left && x < right && y >= front && y < back);
const around = (boxes: readonly Area[]): Area => [
	Math.min(...boxes.map(([left]) => left)),
	Math.min(...boxes.map(([, front]) => front)),
	Math.max(...boxes.map(([, , right]) => right)),
	Math.max(...boxes.map(([, , , back]) => back)),
];

/** Between two plates shown together, as a share of the longest side, and at least this many mm. */
const SPACE = 0.08;
const LEAST_SPACE = 4;

/**
 * How far to move each part so that the plates lie close together, for showing the whole design: on their beds they are
 * a third of a metre apart, and small parts would be specks. What lies on one plate keeps its places there. The plates
 * stay in their order, in as many rows as take the least room, around the origin.
 */
export function movesTogether(areas: readonly Area[], parts: readonly Area[]): [number, number][] {
	const plates = parts.map(([left, front, right, back]) => plateAt(areas, (left + right) / 2, (front + back) / 2));
	// What lies beside every plate comes last, as one more.
	const shown = [...new Set(plates)].sort((a, b) => (a < 0 ? Infinity : a) - (b < 0 ? Infinity : b));
	if (shown.length < 2) return parts.map(() => [0, 0]);
	const boxes = shown.map((plate) => around(parts.filter((_, i) => plates[i] === plate)));
	const sizes = boxes.map(([left, front, right, back]) => [right - left, back - front] as const);
	const space = Math.max(LEAST_SPACE, SPACE * Math.max(...sizes.flat()));
	const sum = (sides: number[]) => sides.reduce((all, side) => all + side + space, -space);
	const layouts = shown.map((_, last) => {
		const rows: number[][] = [];
		for (let at = 0; at < shown.length; at += last + 1) rows.push(shown.map((_, i) => i).slice(at, at + last + 1));
		const widths = rows.map((row) => sum(row.map((i) => sizes[i]![0])));
		const depths = rows.map((row) => Math.max(...row.map((i) => sizes[i]![1])));
		return { rows, widths, depths, across: Math.hypot(Math.max(...widths), sum(depths)) };
	});
	const { rows, widths, depths } = layouts.reduce((best, layout) => (layout.across < best.across ? layout : best));
	const moves: [number, number][] = [];
	let back = sum(depths) / 2;
	for (const [n, row] of rows.entries()) {
		let left = -widths[n]! / 2;
		for (const i of row) {
			const [width, depth] = sizes[i]!;
			moves[i] = [left - boxes[i]![0], back - (depths[n]! + depth) / 2 - boxes[i]![1]];
			left += width + space;
		}
		back -= depths[n]! + space;
	}
	return plates.map((plate) => moves[shown.indexOf(plate)]!);
}

/** Where the plates lie, without the parts on them. */
export const areasOf = (plates: readonly PlateArea[] = []): PlateArea[] => plates.map(({ number, name, area }) => ({ number, name, area }));

/** Plates from a browser or a shared file, with only what this knows. */
export function checkPlates(value: unknown): PlateArea[] {
	if (!Array.isArray(value) || value.length > MOST) return [];
	const plates = value.flatMap((plate): PlateArea[] => {
		const { number, name, area } = (plate ?? {}) as Partial<PlateArea>;
		if (!Number.isInteger(number) || number! < 1 || number! > MOST || !Array.isArray(area) || area.length !== 4 || !area.every(Number.isFinite)) return [];
		return [{ number: number!, name: cleanText(name, 100) || `Plate ${number}`, area: [area[0], area[1], area[2], area[3]] }];
	});
	return new Set(plates.map(({ number }) => number)).size === value.length ? plates : [];
}

/** The plate each triangle lies on, -1 beside them all. Nothing when a part spans two plates. */
function platesUnder(corners: Float32Array, areas: readonly Area[]): Int32Array | undefined {
	const plates = new Int32Array(corners.length / 9);
	for (let at = 0; at < corners.length; at += 9) {
		const plate = plateAt(areas, corners[at]!, corners[at + 1]!);
		if (plateAt(areas, corners[at + 3]!, corners[at + 4]!) !== plate || plateAt(areas, corners[at + 6]!, corners[at + 7]!) !== plate) return undefined;
		plates[at / 9] = plate;
	}
	return plates;
}

/**
 * The mesh of each plate, from the binary STL of the whole design. What lies beside the plates is on none, as in Bambu
 * Studio. Gives nothing when a part spans two plates or fewer than two have parts: the design then prints as one.
 * `paint` has the colors of the whole.
 */
export function splitPlates(
	stl: Uint8Array,
	plates: readonly PlateArea[],
	paint: readonly Paint[] = [],
): (PlateArea & Pick<Plate, "size" | "paint"> & { mesh: Uint8Array<ArrayBuffer> })[] {
	if (plates.length < 2) return [];
	const corners = stlCorners(stl);
	const under = platesUnder(
		corners,
		plates.map(({ area }) => area),
	);
	if (!under) return [];
	const triangles = plates.map((): number[] => []);
	under.forEach((plate, triangle) => triangles[plate]?.push(triangle));
	const filled = plates.flatMap((plate, index) => {
		const own = triangles[index]!;
		if (!own.length) return [];
		const mesh = new Uint8Array(84 + own.length * 50);
		new DataView(mesh.buffer).setUint32(80, own.length, true);
		const [low, high] = [
			[Infinity, Infinity, Infinity],
			[-Infinity, -Infinity, -Infinity],
		];
		own.forEach((triangle, n) => {
			mesh.set(stl.subarray(84 + triangle * 50, 134 + triangle * 50), 84 + n * 50);
			for (let k = 0; k < 9; k++) {
				const value = corners[triangle * 9 + k]!;
				low[k % 3] = Math.min(low[k % 3]!, value);
				high[k % 3] = Math.max(high[k % 3]!, value);
			}
		});
		let first = 0;
		const runs = paint.flatMap(({ triangles, ...colors }) => {
			first += triangles;
			const count = own.filter((triangle) => triangle >= first - triangles && triangle < first).length;
			return count ? [{ ...colors, triangles: count }] : [];
		});
		const colors = paintOf(runs);
		return [{ ...plate, mesh, ...(colors && { paint: colors }), size: high.map((side, axis) => Number((side - low[axis]!).toFixed(1))) as Plate["size"] }];
	});
	return filled.length < 2 ? [] : filled;
}

/** The mesh of a whole design with its plates close together, to look at, and where a point of the design is in it. */
export function together(stl: Uint8Array, areas: readonly Area[]): { stl: Uint8Array; moved: (point: readonly number[]) => readonly number[] } {
	const apart = { stl, moved: (point: readonly number[]) => point };
	if (areas.length < 2) return apart;
	const corners = stlCorners(stl);
	const under = platesUnder(corners, areas);
	if (!under) return apart;
	const boxes = new Map<number, [number, number, number, number]>();
	under.forEach((plate, triangle) => {
		const box = boxes.get(plate) ?? [Infinity, Infinity, -Infinity, -Infinity];
		boxes.set(plate, box);
		for (let at = triangle * 9; at < triangle * 9 + 9; at += 3) {
			box[0] = Math.min(box[0], corners[at]!);
			box[1] = Math.min(box[1], corners[at + 1]!);
			box[2] = Math.max(box[2], corners[at]!);
			box[3] = Math.max(box[3], corners[at + 1]!);
		}
	});
	const found = [...boxes.keys()];
	const list = movesTogether(areas, [...boxes.values()]);
	const moves = new Map(found.map((plate, i) => [plate, list[i]!]));
	const close = stl.slice();
	const view = new DataView(close.buffer);
	under.forEach((plate, triangle) => {
		const [x, y] = moves.get(plate)!;
		for (let corner = 0; corner < 3; corner++) {
			const at = 84 + triangle * 50 + 12 + corner * 12;
			view.setFloat32(at, corners[triangle * 9 + corner * 3]! + x, true);
			view.setFloat32(at + 4, corners[triangle * 9 + corner * 3 + 1]! + y, true);
		}
	});
	return {
		stl: close,
		moved: ([x = 0, y = 0, z = 0]) => {
			const [dx, dy] = moves.get(plateAt(areas, x, y)) ?? [0, 0];
			return [x + dx, y + dy, z];
		},
	};
}
