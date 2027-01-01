// Filament presets that manufacturers publish for Bambu Studio, added by a person from a downloaded file.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { AddedFilament, FilamentPreset } from "./api.ts";
import { DATA_DIR, writeSecret } from "./auth.ts";
import { Refused } from "./portable.ts";
import { addedPresets, filamentOf, filamentSettings, hasSlicer, ownFilament, type Preset, presetNames, useAdded } from "./profiles.ts";
import { PROFILES } from "./project.ts";
import { unzip, zipEntries } from "./zip.ts";

const FILE = join(DATA_DIR, "filaments.json");
const MOST = 500;
export const MAX_FILAMENTS = 20 * 1024 * 1024;
const MAX_PRESET = 256 * 1024;

type Choice = { profile: string; type: string; name: string };
let defaults: Choice[] = [];

export function readAdded(): void {
	try {
		const stored: Preset[] | { presets: Preset[]; defaults: Choice[] } = JSON.parse(readFileSync(FILE, "utf8"));
		useAdded(Array.isArray(stored) ? stored : stored.presets);
		defaults = Array.isArray(stored) ? [] : stored.defaults;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		useAdded([]);
		defaults = [];
	}
}
readAdded();

/** "eSUN PLA+" of "eSUN PLA+ @BBL X1C". */
const labelOf = (name: string) => name.split(" @")[0]!;
/** The presets to choose from on a printer. Two of one filament keep their full names. */
export function filamentPresets(printer: string): FilamentPreset[] {
	const selected = new Map(defaults.filter(({ profile }) => profile === printer).map(({ type, name }) => [type, name]));
	const all = presetNames("filament", printer).flatMap((name) => {
		const { type, vendor, isSupport } = filamentOf(name);
		return isSupport
			? []
			: [{ name, label: labelOf(name), type, vendor, ...(selected.get(type) === name && { default: true }), ...(!ownFilament(name) && { added: true }) }];
	});
	return all.map((preset) => (all.some((other) => other !== preset && other.label === preset.label) ? { ...preset, label: preset.name } : preset));
}
export const listAdded = (): AddedFilament[] =>
	addedPresets().map(({ name, filament_type, filament_vendor, compatible_printers = [] }) => ({
		name,
		label: labelOf(name),
		type: (filament_type as string[])[0]!,
		vendor: (filament_vendor as string[])[0]!,
		printers: compatible_printers,
	}));

/** Plain text of one line. These end up as comments in the G-code, where a second line would be a command. */
const isText = (value: unknown, most = 200): value is string => typeof value === "string" && value.length <= most && !/[\p{Cc}\u2028\u2029]/u.test(value);
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= 32 && value.every((item) => isText(item));
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Far outside of these, a file is broken. The hottest of Bambu's presets print at 350 °C on a 120 °C plate. */
const LIMITS: [RegExp, number, number][] = [
	[/^nozzle_temperature(?:_initial_layer)?$/, 150, 350],
	[/_plate_temp(?:_initial_layer)?$/, 0, 120],
	[/^filament_flow_ratio$/, 0.5, 1.5],
	[/^filament_max_volumetric_speed$/, 0.1, 100],
];

/** One preset as the slicer takes it: what the file changes, on top of one of the slicer's own. */
function presetFrom(file: Record<string, unknown>): Preset {
	const { name } = file;
	if (!isText(name, 120) || !name.trim()) throw new Refused("A filament profile in this file has no name.");
	const refuse = (why: string) => new Refused(`${name}: ${why}`);
	const parentName = isText(file.inherits) ? file.inherits : "";
	const named = ownFilament(parentName);
	const known = new Set(presetNames("printer", ""));
	// A file that only changes one of the slicer's own may leave out the printers.
	const wanted = file.compatible_printers ?? named?.compatible_printers;
	const printers = (isTexts(wanted) ? wanted : []).filter((printer) => known.has(printer));
	if (!printers.length) throw refuse("it isn’t for a Bambu Lab printer. Download the one for your printer and Bambu Studio.");
	const set = new Map(
		Object.entries(file).flatMap(([key, value]): [string, string[]][] => {
			if (!filamentSettings().has(key)) return [];
			const values = typeof value === "string" ? [value] : value;
			if (!isTexts(values)) throw refuse(`${key} can’t be read.`);
			return [[key, values]];
		}),
	);
	const type = set.get("filament_type")?.[0] ?? (named && filamentOf(parentName).type);
	if (!type) throw refuse("it doesn’t say which material it is for.");
	if (!named && !set.has("nozzle_temperature")) throw refuse(`it only changes ${parentName || "another profile"}, which the slicer doesn’t have.`);
	const inherits = named
		? parentName
		: presetNames("filament", printers[0]!)
				.filter((other) => ownFilament(other) && filamentOf(other).type === type)
				.toSorted((a, b) => Number(filamentOf(b).vendor === "Generic") - Number(filamentOf(a).vendor === "Generic") || a.length - b.length)[0];
	if (!inherits) throw refuse(`the slicer has no ${type} profile for this printer to build on.`);
	const parent = ownFilament(inherits)!;
	for (const [key, values] of set) {
		const before = Array.isArray(parent[key]) ? (parent[key] as string[]) : [];
		// One value counts for every kind of hotend the parent has values for, and Bambu Studio writes nil for the parent's own.
		const all = values.length === 1 && before.length > 1 && !set.has("filament_extruder_variant") ? before.map(() => values[0]!) : values;
		const filled = all.map((value, n) => (value === "nil" ? (before[n] ?? before[0] ?? value) : value));
		const [, low, high] = LIMITS.find(([pattern]) => pattern.test(key)) ?? [];
		if (low !== undefined && filled.some((value) => !(Number(value) >= low && Number(value) <= high!)))
			throw refuse(`${key} is ${filled.join(", ")}, outside ${low} to ${high}.`);
		set.set(key, filled);
	}
	return {
		filament_type: [type],
		filament_vendor: ["Other"],
		...Object.fromEntries(set),
		type: "filament",
		// The slicer's own preset of this name stays.
		name: ownFilament(name) ? name.replace(/^(.*?)( @.*)?$/, "$1 (added)$2") : name,
		inherits,
		from: "system",
		instantiation: "true",
		filament_id: isText(file.filament_id, 40) && file.filament_id ? file.filament_id : String(parent.filament_id),
		compatible_printers: printers,
	};
}

/** The presets to choose from in an upload. What one inherits from another there is filled in, and a base without printers isn't one itself. */
function withBases(files: Record<string, unknown>[]): Record<string, unknown>[] {
	const named = new Map(files.map((file) => [file.name, file]));
	const baseOf = ({ inherits }: Record<string, unknown>) => (typeof inherits === "string" && !ownFilament(inherits) ? named.get(inherits) : undefined);
	const filled = (file: Record<string, unknown>, depth = 0): Record<string, unknown> => {
		const base = baseOf(file);
		if (!base) return file;
		if (depth > 10) throw new Refused(`${String(file.name)} inherits from itself.`);
		const { inherits, ...values } = filled(base, depth + 1);
		return { ...values, ...file, inherits };
	};
	const bases = new Set(files.map(baseOf));
	return files
		.filter((file) => !bases.has(file) || "compatible_printers" in file)
		.map((file) => filled(file))
		.filter((file) => ownFilament(String(file.inherits)) || ["filament_type", "filament_settings_id", "nozzle_temperature"].some((key) => key in file));
}

/** A preset, or a ZIP of them as eSUN, Polymaker and Bambu Studio's export make. Process presets in it are left out. */
function presetsIn(data: Buffer): Preset[] {
	let texts: string[];
	try {
		if (data.readUInt32LE(0) === 0x04034b50) {
			const entries = zipEntries(data).filter(({ name }) => /\.json$/i.test(name) && !/(?:^|\/)(?:\.|__MACOSX)/.test(name));
			if (entries.length > 2 * MOST) throw new Refused("This file has too many profiles.");
			texts = entries.map((entry) => unzip(entry, MAX_PRESET).toString("utf8"));
		} else texts = [data.toString("utf8")];
		const files = texts
			.map((text) => JSON.parse(text.replace(/^\uFEFF/, "")) as unknown)
			.filter((file): file is Record<string, unknown> => isObject(file) && !("layer_height" in file) && (file.type === undefined || file.type === "filament"));
		return withBases(files).map(presetFrom);
	} catch (error) {
		if (error instanceof Refused) throw error;
		throw new Refused("This isn’t a filament profile. Choose a .json or .zip file made for Bambu Studio.");
	}
}

/** Adds the presets of a file, all or none. One that was added before is replaced. */
export async function addFilaments(file: unknown): Promise<{ added: string[] }> {
	if (!hasSlicer()) throw new Refused("The slicer isn’t installed.");
	if (!(file instanceof Blob) || file.size < 4) throw new Refused("Choose a file.");
	if (file.size > MAX_FILAMENTS) throw new Refused("This file is larger than 20 MB.");
	const presets = presetsIn(Buffer.from(await file.arrayBuffer()));
	if (!presets.length) throw new Refused("This file has no filament profile in it.");
	const kept = new Map([...addedPresets(), ...presets].map((preset) => [preset.name, preset]));
	if (kept.size > MOST) throw new Refused(`Brozzle keeps up to ${MOST} added profiles. Remove some first.`);
	save([...kept.values()]);
	return { added: presets.map(({ name }) => name) };
}
export function removeFilament(name: unknown): void {
	save(addedPresets().filter((preset) => preset.name !== name));
}
export function setFilamentDefault(input: unknown): void {
	const { profile, type, name } = isObject(input) ? input : {};
	if (!hasSlicer()) throw new Refused("The slicer isn’t installed.");
	if (
		typeof profile !== "string" ||
		!Object.hasOwn(PROFILES, profile) ||
		typeof type !== "string" ||
		typeof name !== "string" ||
		!filamentPresets(profile).some((preset) => preset.type === type && preset.name === name)
	)
		throw new Refused("Choose a filament profile for this printer and material.");
	const others = defaults.filter((item) => item.profile !== profile || item.type !== type);
	save(addedPresets(), [...others, { profile, type, name }]);
}

function save(presets: readonly Preset[], choices = defaults) {
	// Removing a profile or replacing it with one for another printer or material clears its defaults.
	const kept = choices.filter(
		({ profile, type, name }) =>
			ownFilament(name) ||
			presets.some((preset) => preset.name === name && preset.compatible_printers?.includes(profile) && (preset.filament_type as string[])[0] === type),
	);
	writeSecret(FILE, { presets, defaults: kept });
	defaults = kept;
	useAdded(presets);
}
