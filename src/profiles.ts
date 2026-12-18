// Bambu Studio's own presets, from the slicer that `npm run engines` installed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Space } from "./project.ts";
import { ENGINES } from "./web.ts";

export type Kind = "printer" | "process" | "filament";
const FOLDERS: Record<string, Kind> = { machine: "printer", process: "process", filament: "filament" };
type Preset = Record<string, unknown> & { name: string; inherits?: string; instantiation?: string; compatible_printers?: string[] };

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
		const kind = FOLDERS[/^BBL\/(\w+)\/[^/]+\.json$/.exec(`${prefix ? `${prefix}/` : ""}${field(at, 100)}`)?.[1] ?? ""];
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
	const preset = load()[kind].get(name);
	if (!preset) throw new Error(`The slicer has no ${kind} preset "${name}"`);
	return preset.inherits ? { ...resolve(kind, preset.inherits), ...preset } : preset;
}

/** The names of the presets of one kind that fit a printer profile. */
export function presetNames(kind: Kind, printer: string): string[] {
	const usable = [...load()[kind].values()].filter(({ instantiation }) => instantiation === "true");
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

export const filamentOf = (name: string) => {
	const preset = resolve("filament", name);
	return { type: String((preset.filament_type as string[])[0]), id: String(preset.filament_id) };
};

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
