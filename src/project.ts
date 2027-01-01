// Packs a model as the project file Bambu Studio's engine slices. The engine looks the named presets up in its own
// profiles, and takes the other settings from here.
import { MODES, PRINTER } from "./presets.ts";
import type { Mode } from "./api.ts";

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
	return n;
});
const crc32 = (data: Uint8Array) => {
	let crc = -1;
	for (const byte of data) crc = CRC[(crc ^ byte) & 255]! ^ (crc >>> 8);
	return ~crc >>> 0;
};

/** A ZIP archive without compression. It only goes to the engine. */
export function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
	const entries = Object.entries(files).map(([name, text]) => {
		const data = new TextEncoder().encode(text);
		return { name: new TextEncoder().encode(name), data, crc: crc32(data) };
	});
	const size = entries.reduce((sum, { name, data }) => sum + 76 + 2 * name.length + data.length, 22);
	const bytes = new Uint8Array(size);
	const view = new DataView(bytes.buffer);
	let at = 0;
	const starts: number[] = [];
	for (const { name, data, crc } of entries) {
		starts.push(at);
		view.setUint32(at, 0x04034b50, true);
		view.setUint16(at + 4, 20, true);
		view.setUint32(at + 14, crc, true);
		view.setUint32(at + 18, data.length, true);
		view.setUint32(at + 22, data.length, true);
		view.setUint16(at + 26, name.length, true);
		bytes.set(name, at + 30);
		bytes.set(data, at + 30 + name.length);
		at += 30 + name.length + data.length;
	}
	const directory = at;
	entries.forEach(({ name, data, crc }, index) => {
		view.setUint32(at, 0x02014b50, true);
		view.setUint16(at + 4, 20, true);
		view.setUint16(at + 6, 20, true);
		view.setUint32(at + 16, crc, true);
		view.setUint32(at + 20, data.length, true);
		view.setUint32(at + 24, data.length, true);
		view.setUint16(at + 28, name.length, true);
		view.setUint32(at + 42, starts[index]!, true);
		bytes.set(name, at + 46);
		at += 46 + name.length;
	});
	view.setUint32(at, 0x06054b50, true);
	view.setUint16(at + 8, entries.length, true);
	view.setUint16(at + 10, entries.length, true);
	view.setUint32(at + 12, at - directory, true);
	view.setUint32(at + 16, directory, true);
	return bytes;
}

/** The corners of a binary STL's triangles, nine numbers each. */
export function stlCorners(stl: Uint8Array): Float32Array {
	const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
	const count = stl.byteLength >= 84 ? view.getUint32(80, true) : 0;
	if (!count || stl.byteLength !== 84 + count * 50) throw new Error("The model has no triangles");
	const corners = new Float32Array(count * 9);
	for (let triangle = 0; triangle < count; triangle++) {
		for (let n = 0; n < 9; n++) corners[triangle * 9 + n] = view.getFloat32(84 + triangle * 50 + 12 + n * 4, true);
	}
	return corners;
}

/** Width, depth and height a printer can print, in mm. */
export type Space = [number, number, number];

/** Degrees about X, then Y, then Z. The saved model stays as it is; only the copy on the plate turns. */
export type Rotation = [number, number, number];

export function rotate(corners: Float32Array, [x, y, z]: Rotation): Float32Array {
	if (!x && !y && !z) return corners;
	const [cx, sx, cy, sy, cz, sz] = [x, y, z].flatMap((degrees) => {
		const radians = (degrees * Math.PI) / 180;
		// Quarter turns are exact, so a part laid on a flat face stays flat on the plate.
		return [Math.round(Math.cos(radians) * 1e12) / 1e12, Math.round(Math.sin(radians) * 1e12) / 1e12];
	}) as [number, number, number, number, number, number];
	const turned = new Float32Array(corners.length);
	for (let at = 0; at < corners.length; at += 3) {
		const [a, b, c] = [corners[at]!, corners[at + 1]!, corners[at + 2]!];
		const [b1, c1] = [b * cx - c * sx, b * sx + c * cx];
		const [a2, c2] = [a * cy + c1 * sy, -a * sy + c1 * cy];
		turned[at] = a2 * cz - b1 * sz;
		turned[at + 1] = a2 * sz + b1 * cz;
		turned[at + 2] = c2;
	}
	return turned;
}

function boundsOf(corners: Float32Array) {
	const low: Space = [Infinity, Infinity, Infinity];
	const high: Space = [-Infinity, -Infinity, -Infinity];
	corners.forEach((value, n) => {
		low[n % 3] = Math.min(low[n % 3]!, value);
		high[n % 3] = Math.max(high[n % 3]!, value);
	});
	return { low, high, size: high.map((value, axis) => value - low[axis]!) as Space };
}
/** How large a mesh is once turned, and the heights it reaches from and to. */
export function standingOf(corners: Float32Array, rotation: Rotation = [0, 0, 0]) {
	const { low, high, size } = boundsOf(rotate(corners, rotation));
	return { size, low: low[2], high: high[2] };
}

/**
 * Room for the tower a print with several filaments wipes the nozzle on, from how often it changes them in one layer.
 * Each change takes 45 mm³ of it. Measured with the engine, it is 26 mm wide for one change in 0.2 mm layers, and 52 mm
 * for three in 0.08 mm ones.
 */
export const towerSize = (changes: number, layer: number) => Math.ceil(Math.sqrt((45 * changes) / layer) + 14);
const GAP = 8;
const EDGE = 4;
export type Place = { part: [x: number, y: number]; tower: [x: number, y: number] };
/**
 * Where the tower fits next to a part: behind, to the right, in front or to the left of it. The part stays in the middle
 * unless it has to make room. `part` is the middle of the part and `tower` the lower corner of the tower, in mm on the plate.
 */
export function towerPlaces([width, depth]: Space, [plateWidth, plateDepth]: Space, size: number): Place[] {
	/** Along one axis: the middle of the part, and the tower on its far side. */
	const beside = (part: number, plate: number) => {
		if (part + GAP + size + 2 * EDGE > plate) return undefined;
		const at = Math.min(plate / 2 + part / 2 + GAP, plate - EDGE - size);
		return { part: Math.min(plate / 2, at - GAP - part / 2), tower: at };
	};
	const [x, y] = [beside(width, plateWidth), beside(depth, plateDepth)];
	const middle: Place["part"] = [plateWidth / 2, plateDepth / 2];
	const [towerX, towerY] = middle.map((value) => value - size / 2) as Place["tower"];
	return [
		...(y ? [{ part: [middle[0], y.part], tower: [towerX, y.tower] } satisfies Place] : []),
		...(x ? [{ part: [x.part, middle[1]], tower: [x.tower, towerY] } satisfies Place] : []),
		...(y ? [{ part: [middle[0], plateDepth - y.part], tower: [towerX, plateDepth - y.tower - size] } satisfies Place] : []),
		...(x ? [{ part: [plateWidth - x.part, middle[1]], tower: [plateWidth - x.tower - size, towerY] } satisfies Place] : []),
	];
}

/** How to move the model so that it stands on the plate with its middle at `center`. */
export function moveTo(corners: Float32Array, space: Space, center: Place["part"]): Space {
	const { low, high, size } = boundsOf(corners);
	if (size.some((side, axis) => side > space[axis]!))
		throw new Error(`The model is larger than the ${space.every((side) => side === space[0]) ? space[0] : space.join(" x ")} mm build space`);
	return [center[0] - (low[0] + high[0]) / 2, center[1] - (low[1] + high[1]) / 2, -low[2]];
}
function mesh(corners: Float32Array, move: Space): string {
	const indexes = new Map<string, number>();
	const vertices: string[] = [];
	const triangles: string[] = [];
	for (let at = 0; at < corners.length; at += 9) {
		const [a, b, c] = [0, 3, 6].map((offset) => {
			const [x, y, z] = [0, 1, 2].map((axis) => (corners[at + offset + axis]! + move[axis]!).toFixed(5));
			const vertex = `<vertex x="${x}" y="${y}" z="${z}"/>`;
			const known = indexes.get(vertex);
			if (known !== undefined) return known;
			indexes.set(vertex, vertices.length);
			return vertices.push(vertex) - 1;
		});
		if (a !== b && b !== c && a !== c) triangles.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
	}
	return `<mesh><vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh>`;
}

export const FILAMENT_NAMES = ["PLA", "PETG", "ABS", "TPU"] as const;
export type Filament = (typeof FILAMENT_NAMES)[number];

// A small index of the installed slicer's presets. Keep the full profiles.tar out of onboarding.
type Profile = { space: Space; process: string; filaments: Partial<Record<Filament, string>>; draft?: string };
const x1: Space = [256, 256, 250];
const cube: Space = [256, 256, 256];
const draft = "0.24mm Standard";
const materials = (id: string) => ({
	PLA: `Bambu PLA Basic @BBL ${id}`,
	PETG: `Bambu PETG Basic @BBL ${id}`,
	ABS: `Bambu ABS @BBL ${id}`,
	TPU: `Bambu TPU 95A @BBL ${id}`,
});
const standard = materials("X1C");
export const PROFILES: Record<string, Profile> = {
	[PRINTER]: { space: x1, process: "X1C", filaments: { ...standard, PLA: "Bambu PLA Basic @BBL P1S 0.4 nozzle", ABS: "Bambu ABS @BBL P1S 0.4 nozzle" } },
	"Bambu Lab P1P 0.4 nozzle": {
		space: x1,
		process: "P1P",
		filaments: { PLA: "Bambu PLA Lite @BBL P1P", PETG: standard.PETG, TPU: "Bambu TPU 95A HF @BBL P1P" },
	},
	"Bambu Lab P2S 0.4 nozzle": { space: cube, process: "P2S", draft, filaments: { ...materials("P2S"), PETG: "Bambu PETG Basic @BBL P2S 0.4 nozzle" } },
	"Bambu Lab A1 0.4 nozzle": { space: cube, process: "A1", filaments: materials("A1") },
	"Bambu Lab A1 mini 0.4 nozzle": {
		space: [180, 180, 180],
		process: "A1M",
		filaments: { PLA: "Bambu PLA Basic @BBL A1M", PETG: "Bambu PETG Basic @BBL A1M 0.4 nozzle", TPU: "Bambu TPU 95A @BBL A1M" },
	},
	"Bambu Lab A2L 0.4 nozzle": {
		space: [330, 320, 325],
		process: "A2L",
		draft,
		filaments: { PLA: "Bambu PLA Basic @BBL A2L 0.4 nozzle", PETG: "Bambu PETG Basic @BBL A2L 0.4 nozzle", TPU: "Bambu TPU 95A @BBL A2L" },
	},
	"Bambu Lab X1 Carbon 0.4 nozzle": { space: x1, process: "X1C", filaments: standard },
	"Bambu Lab X1 0.4 nozzle": { space: x1, process: "X1C", filaments: { ...standard, PLA: "Bambu PLA Basic @BBL X1", TPU: "Bambu TPU 95A @BBL X1" } },
	"Bambu Lab X1E 0.4 nozzle": { space: x1, process: "X1C", filaments: { ...standard, ABS: "Bambu ABS @BBL X1E" } },
	"Bambu Lab H2S 0.4 nozzle": { space: [340, 320, 340], process: "H2S", draft, filaments: materials("H2S") },
};

export type SliceSettings = { profile: string; mode: Mode; filament: Filament; supports: boolean };

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';

/** The names of the presets to slice with, and settings that differ from them. */
export type Presets = {
	printer: string;
	model: string;
	nozzle: string;
	space: Space;
	process: string;
	/** What it prints with, in the order the G-code numbers them. The first one starts. */
	filaments: { preset: string; type: string; color?: string }[];
	plate: string;
	settings: Record<string, string>;
	/** How to turn the model on the plate. */
	rotation?: Rotation;
	/** Heights in mm to pause at, before the layer there, as Bambu Studio's "Add pause" does. The engine writes the printer's pause G-code. */
	pauses?: number[];
	/** The model in one mesh for each of the filaments. Without it, the first one prints it all. */
	parts?: Float32Array[] | undefined;
	/** Where the part and the tower stand. Without it, the part is in the middle. */
	place?: Place | undefined;
};

export function pack(
	stl: Uint8Array,
	{ printer, model, nozzle, space, process, filaments, plate, settings, pauses = [], parts, place, rotation = [0, 0, 0] }: Presets,
): Uint8Array<ArrayBuffer> {
	const whole = rotate(stlCorners(stl), rotation);
	const move = moveTo(whole, space, place?.part ?? [space[0] / 2, space[1] / 2]);
	const meshes = parts ? parts.map((part) => mesh(rotate(part, rotation), move)) : [mesh(whole, move)];
	const object = meshes.length + 1;
	const config = {
		printer_model: model,
		printer_settings_id: printer,
		print_settings_id: process,
		filament_settings_id: filaments.map(({ preset }) => preset),
		filament_type: filaments.map(({ type }) => type),
		filament_colour: filaments.map(({ color = "#FF6A13" }) => color),
		nozzle_diameter: [nozzle],
		curr_bed_type: plate,
		...settings,
		// The tower's own corner is a little inside the room it takes.
		...(place && { wipe_tower_x: [String(place.tower[0] + 3)], wipe_tower_y: [String(place.tower[1] + 5)] }),
	};
	return zip({
		"[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="text/xml"/></Types>`,
		"_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
		"3D/3dmodel.model": `${XML}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"><metadata name="Application">BambuStudio-02.08.02.61</metadata><metadata name="BambuStudio:3mfVersion">1</metadata><resources>${meshes.map((mesh, n) => `<object id="${n + 1}" type="model">${mesh}</object>`).join("")}<object id="${object}" type="model"><components>${meshes.map((_, n) => `<component objectid="${n + 1}"/>`).join("")}</components></object></resources><build><item objectid="${object}" printable="1"/></build></model>`,
		"Metadata/model_settings.config": `${XML}<config><object id="${object}"><metadata key="name" value="Part"/><metadata key="extruder" value="1"/>${meshes.map((_, n) => `<part id="${n + 1}" subtype="normal_part"><metadata key="name" value="Part"/>${meshes.length > 1 ? `<metadata key="extruder" value="${n + 1}"/>` : ""}</part>`).join("")}</object><plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value=""/><metadata key="locked" value="false"/><model_instance><metadata key="object_id" value="${object}"/><metadata key="instance_id" value="0"/></model_instance></plate></config>`,
		"Metadata/project_settings.config": JSON.stringify(config),
		// Type 1 is a pause. Bambu Studio writes the same, and the engine puts the printer profile's pause G-code there.
		...(pauses.length && {
			"Metadata/custom_gcode_per_layer.xml": `${XML}<custom_gcodes_per_layer><plate><plate_info id="1"/>${pauses
				.map((z) => `<layer top_z="${z}" type="1" extruder="1" color="" extra="" gcode=""/>`)
				.join("")}<mode value="${filaments.length > 1 ? "MultiExtruder" : "SingleExtruder"}"/></plate></custom_gcodes_per_layer>`,
		}),
	});
}

export function project(stl: Uint8Array, { profile, mode, filament, supports }: SliceSettings): Uint8Array<ArrayBuffer> {
	const printer = PROFILES[profile];
	if (!printer) throw new Error(`The browser can't slice for ${profile}`);
	const material = printer.filaments[filament];
	if (!material) throw new Error(`No ${filament} preset for ${profile}`);
	const { process, settings } = MODES[mode];
	return pack(stl, {
		printer: profile,
		model: profile.replace(/ [\d.]+ nozzle$/, ""),
		nozzle: "0.4",
		space: printer.space,
		process: `${(mode === "prototype" && printer.draft) || process} @BBL ${printer.process}`,
		filaments: [{ preset: material, type: filament }],
		plate: "Textured PEI Plate",
		settings: { enable_support: supports ? "1" : "0", ...Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, String(value)])) },
	});
}
