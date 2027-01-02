import type { DesignTargets, Verification } from "./api.ts";
import { grade } from "./mechanical-checks.ts";
import { hasSlicer } from "./profiles.ts";
import { PRINTER } from "./presets.ts";
import { PROFILES } from "./project.ts";
import { unmet } from "./requirements.ts";
import { slice } from "./slicer.ts";

/** Without a selected printer, the studio's standard profile is a reference, never a promise about the owner's setup. */
function referenceSetup(targets: DesignTargets): NonNullable<DesignTargets["trial"]> {
	const materials = new Set(targets.mechanics?.flatMap((part) => ("material" in part ? [grade(part.material)] : [])));
	const [material = "PLA"] = materials;
	const filament = Object.entries(PROFILES[PRINTER]!.filaments).find(([name]) => name === material)?.[1];
	if (!filament || materials.size > 1) throw new Error("Specify trial with a compatible printer and filament preset for this material.");
	return { printer: PRINTER, filament, mode: "standard" };
}

/** Check the same STL before publishing it. A trial never becomes a library file or an approval. */
export async function checkTrial(report: Verification, stl: Uint8Array, multiPlate: boolean) {
	const { targets, checks } = report;
	if (!targets || (!targets.toolpaths?.length && !targets.trial && !(targets.mechanics?.length && hasSlicer()))) return;
	if (multiPlate || unmet(report).length) {
		checks.push({
			kind: "toolpath",
			status: "unknown",
			detail: multiPlate
				? "Check toolpaths on a single plate at a time."
				: "The layers weren’t checked, because the design doesn’t meet another requirement yet.",
		});
		return;
	}
	try {
		const { printer, filament, mode, supports } = targets.trial ?? referenceSetup(targets);
		const result = await slice(stl, "Design check", {
			printer,
			filament,
			mode,
			plate: "Textured PEI Plate",
			verification: report,
			settings: { enable_support: supports ? "1" : "0" },
		});
		const { facts } = result;
		if (targets.nozzle !== undefined && Math.abs(Number(facts.nozzle) - targets.nozzle) > 1e-6)
			throw new Error("Use a printer profile matching the required nozzle.");
		checks.push(
			{
				kind: "toolpath",
				status: "pass",
				detail: `${targets.trial ? "" : "Reference slice · "}${printer} · ${filament.split(" @")[0]} · ${mode} · ${facts.minutes} min · ${Number(facts.grams.toFixed(1))} g estimated.`,
			},
			...(result.toolpaths ?? []),
		);
	} catch (error) {
		checks.push({ kind: "toolpath", status: "unknown", detail: error instanceof Error ? error.message : "Could not check the sliced layers." });
	}
}
