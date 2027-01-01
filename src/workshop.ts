import type { FitEvidence, FitTest, Print } from "./api.ts";
import { printsOf } from "./pieces.ts";

/** Match the exact sample through the slice and approval. A similar filename is never evidence. */
export function fitJobs(prints: Readonly<Record<string, Print>>) {
	const jobs = new Map<string, FitEvidence[]>();
	for (const [job, { local, facts, finished }] of Object.entries(prints)) {
		if (!local?.fit || !local.material || finished?.state !== "completed" || facts.ignoresFilamentCheck) continue;
		const { printerId } = local.fit;
		const { printer, layer, plate, rotation } = facts;
		const list = jobs.get(local.fit.id) ?? [];
		list.push({
			job,
			at: finished.at,
			printerId,
			printer,
			layer,
			plate,
			rotation: rotation ?? [0, 0, 0],
			filament: local.fit.filament,
			nozzle: local.nozzle,
			material: local.material,
		});
		jobs.set(local.fit.id, list);
	}
	for (const list of jobs.values()) list.sort((a, b) => b.at.localeCompare(a.at));
	return jobs;
}

/** Never turn a nominal measurement, machine completion or copied test into a new vote. */
export function calibratedFits(fits: FitTest[]) {
	const seen = new Set<string>();
	const groups = new Map<string, { fit: FitTest; setup: FitEvidence; tested: (number | null)[]; designs: Set<string> }>();
	for (const fit of fits) {
		const { result, sampleKey, label, parameter, original, sample, height, wall } = fit;
		const setup = result?.evidence;
		if (!setup || !result || seen.has(setup.job) || (sample && !sampleKey)) continue;
		seen.add(setup.job);
		const { printerId, material, nozzle, layer, plate, rotation, filament } = setup;
		// A generic strip only identifies a named opening within that design. A cut sample has a geometry fingerprint too.
		const key = JSON.stringify([
			sampleKey ?? [fit.design, height, wall],
			label,
			parameter,
			original,
			printerId,
			material,
			nozzle,
			layer,
			plate,
			rotation,
			filament,
		]);
		const group = groups.get(key) ?? { fit, setup, tested: [], designs: new Set<string>() };
		group.designs.add(fit.design);
		group.tested.push(fit.widths[["A", "B", "C"].indexOf(result.choice)] ?? null);
		groups.set(key, group);
	}
	return Array.from(groups.values(), ({ fit, setup, tested, designs }) => {
		const [first] = tested;
		const confirmed = first != null && tested.length >= 3 && tested.every((value) => value === first);
		return {
			designs: [...designs],
			label: fit.label,
			parameter: fit.parameter,
			original_mm: fit.original,
			source: {
				design: fit.design,
				version: fit.version,
				...(fit.sample ? { sample: fit.sample, sample_key: fit.sampleKey } : { height: fit.height, wall: fit.wall }),
			},
			setup,
			tests: tested.length,
			values_mm: tested.slice(0, 10),
			...(confirmed ? { suggested_mm: first } : {}),
		};
	});
}

export function physicalParts(prints: Readonly<Record<string, Print>>, design: string) {
	const parts = printsOf(prints, design).filter((p) => p.state === "completed");
	return { last_printed: parts[0], last_worked: parts.find((p) => p.outcome?.result === "worked"), in_use: parts.filter((p) => p.outcome?.inUse) };
}
