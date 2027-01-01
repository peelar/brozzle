import type { FitEvidence, Print } from "./api.ts";

/** Match the exact sample through the slice and approval. A similar filename is never evidence. */
export function fitJobs(prints: Readonly<Record<string, Print>>, printerOf: (queueId: number) => number | undefined) {
	const jobs = new Map<string, FitEvidence[]>();
	for (const [job, { local, facts, finished, queueItemId }] of Object.entries(prints)) {
		if (!local?.fit || !local.material || finished?.state !== "completed" || facts.ignoresFilamentCheck) continue;
		const printerId = printerOf(queueItemId);
		if (printerId === undefined) continue;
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
