// Bambu Studio's own presets, from the slicer that `npm run engines` installed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Space } from "./project.ts";
import { ENGINES } from "./web.ts";

export type Kind = "printer" | "process" | "filament";
const FOLDERS: Record<string, Kind> = { machine: "printer", process: "process", filament: "filament" };
export type Preset = Record<string, unknown> & { name: string; inherits?: string; instantiation?: string; compatible_printers?: string[] };

/** An engine file. Large ones are kept compressed only. */
export function engineFile(name: string): Buffer {
	const path = join(ENGINES, "slicer", name);
	try {
		return readFileSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return gunzipSync(readFileSync(`${path}.gz`));
	}
}

export function hasSlicer(): boolean {
	try {
		return readFileSync(join(ENGINES, "slicer", "pin.json")).length > 0;
	} catch {
		return false;
	}
}

/** Filament presets from a manufacturer's file, by name. They work like the slicer's own. */
let added: ReadonlyMap<string, Preset> = new Map();
export const useAdded = (presets: readonly Preset[]) => void (added = new Map(presets.map((preset) => [preset.name, preset])));
export const addedPresets = (): readonly Preset[] => [...added.values()];

/** The engine's archive of presets with more filaments in it. It finds them by the list in BBL.json, and the last copy of a file counts. */
export function archiveWith(presets: readonly Preset[]): Buffer {
	const tar = engineFile("profiles.tar");
	if (!presets.length) return tar;
	const text = (at: number, length: number) => tar.toString("utf8", at, at + length).split("\0", 1)[0]!;
	let end = 0;
	let list: { filament_list: { name: string; sub_path: string }[] } | undefined;
	while (end + 512 <= tar.length && tar[end]) {
		const size = parseInt(text(end + 124, 12).trim() || "0", 8);
		if (text(end, 100) === "BBL.json") list = JSON.parse(tar.toString("utf8", end + 512, end + 512 + size));
		end += 512 + Math.ceil(size / 512) * 512;
	}
	if (!list) throw new Error("The slicer's presets have no list");
	const entry = (path: string, value: unknown) => {
		const data = Buffer.from(JSON.stringify(value));
		const header = Buffer.alloc(512);
		header.write(path, 0);
		header.write(data.length.toString(8).padStart(11, "0"), 124);
		header.write("0", 156);
		return [header, data, Buffer.alloc(-data.length & 511)];
	};
	const files = presets.map((preset, n) => ({ preset, path: `filament/added-${n}.json` }));
	list.filament_list.push(...files.map(({ preset, path }) => ({ name: preset.name, sub_path: path })));
	return Buffer.concat([
		tar.subarray(0, end),
		...entry("BBL.json", list),
		...files.flatMap(({ preset, path }) => entry(`BBL/${path}`, preset)),
		Buffer.alloc(1024),
	]);
}

let loaded: Record<Kind, Map<string, Preset>> | undefined;
function load() {
	if (loaded) return loaded;
	if (!hasSlicer()) throw new Error("The slicer isn't installed. Run npm run engines where the studio runs.");
	const presets: Record<Kind, Map<string, Preset>> = { printer: new Map(), process: new Map(), filament: new Map() };
	const tar = engineFile("profiles.tar");
	const field = (at: number, length: number) => tar.toString("utf8", at, at + length).split("\0", 1)[0]!;
	for (let at = 0; at + 512 <= tar.length && tar[at];) {
		const size = parseInt(field(at + 124, 12).trim() || "0", 8);
		const prefix = field(at + 345, 155);
		const kind = FOLDERS[/^BBL\/(\w+)\/.+\.json$/.exec(`${prefix ? `${prefix}/` : ""}${field(at, 100)}`)?.[1] ?? ""];
		if (kind) {
			const preset = JSON.parse(tar.toString("utf8", at + 512, at + 512 + size)) as Preset;
			presets[kind].set(preset.name, preset);
		}
		at += 512 + Math.ceil(size / 512) * 512;
	}
	return (loaded = presets);
}

/** A preset with everything it inherits. */
function resolve(kind: Kind, name: string): Preset {
	const preset = load()[kind].get(name) ?? (kind === "filament" ? added.get(name) : undefined);
	if (!preset) throw new Error(`The slicer has no ${kind} preset "${name}"`);
	return preset.inherits ? { ...resolve(kind, preset.inherits), ...preset } : preset;
}

/** An update of the slicer can drop the preset that an added one builds on. */
const usableAdded = () => [...added.values()].filter(({ inherits }) => load().filament.has(inherits!));

/** The names of the presets of one kind that fit a printer profile. */
export function presetNames(kind: Kind, printer: string): string[] {
	const usable = [...load()[kind].values(), ...(kind === "filament" ? usableAdded() : [])].filter(({ instantiation }) => instantiation === "true");
	if (kind === "printer") return usable.map(({ name }) => name);
	pickPreset("printer", printer, printer);
	return usable.filter(({ compatible_printers }) => compatible_printers?.includes(printer)).map(({ name }) => name);
}

/** The exact name back, or an error that says which ones come close. */
export function pickPreset(kind: Kind, name: string, printer: string): string {
	const names = presetNames(kind, printer);
	if (names.includes(name)) return name;
	const words = name.toLowerCase().split(/\s+/);
	const score = (name: string) => words.filter((word) => name.toLowerCase().includes(word)).length;
	const close = names.toSorted((a, b) => score(b) - score(a)).slice(0, 10);
	throw new Error(`There is no ${kind} preset "${name}"${kind === "printer" ? "" : " for this printer"}. Closest: ${close.join("; ") || "none"}`);
}

export type Machine = {
	/** For example `Bambu Lab P1S`. */
	model: string;
	nozzle: string;
	space: Space;
};

export function machineOf(printer: string): Machine {
	const preset = resolve("printer", pickPreset("printer", printer, printer));
	const corners = (preset.printable_area as string[]).map((point) => point.split("x").map(Number));
	return {
		model: String(preset.printer_model),
		nozzle: String((preset.nozzle_diameter as string[])[0]),
		space: [Math.max(...corners.map(([x]) => x!)), Math.max(...corners.map(([, y]) => y!)), Number(preset.printable_height)],
	};
}

/** A filament preset of the slicer itself, with everything it inherits. */
export const ownFilament = (name: string) => (load().filament.has(name) ? resolve("filament", name) : undefined);
const first = (value: unknown) => String(Array.isArray(value) ? value[0] : value);
export const filamentOf = (name: string) => {
	const preset = resolve("filament", name);
	return {
		type: first(preset.filament_type),
		id: String(preset.filament_id),
		vendor: first(preset.filament_vendor),
		isSupport: first(preset.filament_is_support) === "1",
	};
};
/** The preset for the filament a printer says is loaded. Bambu's spools name themselves, and a person can name the others on the printer. */
export function presetOf(filamentId: string | null, printer: string): string | undefined {
	try {
		return filamentId ? presetNames("filament", printer).find((name) => filamentOf(name).id === filamentId) : undefined;
	} catch {
		return undefined;
	}
}
let filamentKeys: Set<string> | undefined;
/** What a manufacturer's preset may set. G-code is left out, as for a process, so the preset it inherits from supplies it. */
export const filamentSettings = () =>
	(filamentKeys ??= new Set(
		[...load().filament.values()]
			.flatMap((preset) => Object.keys(preset))
			.filter(
				(name) =>
					!/gcode|^(?:type|name|from|inherits|include|instantiation|setting_id|description|compatible_\w+|filament_id|filament_settings_id)$/.test(name),
			),
	));

let settings: Set<string> | undefined;
/**
 * The process settings that may be changed for one slicing. The ones that hold G-code or run programs are left out,
 * since they would reach the printer as they are.
 */
export const processSettings = () =>
	(settings ??= new Set(
		["brim_type", ...[...load().process.values()].flatMap((preset) => Object.keys(preset))].filter(
			(name) =>
				!/gcode|post_process|^(?:type|name|from|inherits|instantiation|setting_id|description|compatible_\w+|print_settings_id|printer_\w+)$/.test(name),
		),
	));
