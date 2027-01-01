import type { Html } from "effect/ui/html";
import type { DirectPrinter, FilamentPreset } from "../../src/api.ts";
import { type Filament, PROFILES, FILAMENT_NAMES } from "../../src/project.ts";

export function materialsFor(profile: string, target?: DirectPrinter) {
	const usual: string[] = FILAMENT_NAMES.filter((name) => PROFILES[profile]!.filaments[name]);
	return [...new Set([...usual, ...(target?.filaments ?? []).filter(({ added }) => added).map(({ type }) => type)])];
}

/** The presets for a material by brand: Bambu's first, and the generic ones last. */
function byVendor(presets: readonly FilamentPreset[]): [string, FilamentPreset[]][] {
	const rank = (vendor: string) => (vendor === "Bambu Lab" ? 0 : vendor === "Generic" ? 2 : 1);
	return [...Map.groupBy(presets, ({ vendor }) => vendor)]
		.map(([vendor, own]): [string, FilamentPreset[]] => [vendor, own.toSorted((a, b) => a.label.localeCompare(b.label))])
		.toSorted(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The preset the person picked, else the studio default, then Bambu's own. An added one leads only for a material without one of Bambu's. */
export function presetFor(target: DirectPrinter, material: string, picked: string | null): { preset: FilamentPreset | undefined; presets: FilamentPreset[] } {
	const presets = target.filaments.filter(({ type }) => type === material);
	const find = (wanted: string | null | undefined) => presets.find(({ name }) => name === wanted);
	const preset =
		find(picked) ?? presets.find((p) => p.default) ?? find(PROFILES[target.profile]!.filaments[material as Filament]) ?? presets.find(({ added }) => added);
	return { preset, presets };
}

export const ProfileSelect = <M>(
	h: Html.H<M>,
	key: string,
	preset: FilamentPreset,
	presets: readonly FilamentPreset[],
	pick: (value: string) => M,
	disabled = false,
) =>
	h.select
		.key(key)
		.attr("disabled", disabled ? "" : undefined)
		.value(preset.name)
		.on("change", ({ value }) => pick(value))
		.children(
			byVendor(presets).map(([vendor, own]) =>
				h.optgroup
					.key(vendor)
					.attr("label", vendor)
					.children(
						own.map(({ name, label }) =>
							h.option
								.key(name)
								.attrs({ value: name, selected: name === preset.name ? "" : undefined })
								.children(label),
						),
					),
			),
		);
