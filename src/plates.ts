// Bambu Studio and OrcaSlicer save a project with several plates as one space with the plates side by side. A design
// keeps that layout, so it stays one model, and each plate is cut out of its mesh by where it lies.
import type { Plate, PlateArea } from "./api.ts";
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

/**
 * The mesh of each plate, from the binary STL of the whole design. What lies beside the plates is on none, as in Bambu
 * Studio. Gives nothing when a part spans two plates or fewer than two have parts: the design then prints as one.
 */
export function splitPlates(stl: Uint8Array, plates: readonly PlateArea[]): (PlateArea & Pick<Plate, "size"> & { mesh: Uint8Array<ArrayBuffer> })[] {
	if (plates.length < 2) return [];
	const corners = stlCorners(stl);
	const plateAt = (at: number) => {
		const [x, y] = [corners[at]!, corners[at + 1]!];
		return plates.findIndex(({ area: [left, front, right, back] }) => x >= left && x < right && y >= front && y < back);
	};
	const triangles = plates.map((): number[] => []);
	for (let at = 0; at < corners.length; at += 9) {
		const plate = plateAt(at);
		if (plateAt(at + 3) !== plate || plateAt(at + 6) !== plate) return [];
		triangles[plate]?.push(at / 9);
	}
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
		return [{ ...plate, mesh, size: high.map((side, axis) => Number((side - low[axis]!).toFixed(1))) as Plate["size"] }];
	});
	return filled.length < 2 ? [] : filled;
}
