// What the studio's prints say about a design, for a project's page and for the agent. The page reads it too, so
// nothing here may reach the disk or a printer.
import type { Print, PrintOutcome } from "./api.ts";

/** How long a deleted project or design can be restored. */
export const KEPT_DAYS = 30;

export type PiecePrint = {
	job: string;
	version: number;
	/** The number of the one plate it printed, of a design that has several. */
	plate?: number;
	/** Printing from the moment the person approved it. A print that waits for approval isn't one yet. */
	state: "printing" | "completed" | "failed";
	/** When it ended. */
	at?: string;
	/** Only the owner says whether the part worked. */
	outcome?: PrintOutcome;
};

/** The prints of a saved design the person approved, the ones still running first, then the newest. */
export function printsOf(prints: Readonly<Record<string, Print>>, design: string): PiecePrint[] {
	const found: PiecePrint[] = [];
	for (const [job, { local, finished, status }] of Object.entries(prints)) {
		if (local?.source?.design !== design) continue;
		const { version, plate } = local.source;
		const of = { job, version, ...(plate !== undefined && { plate }) };
		if (finished) found.push({ ...of, state: finished.state, at: finished.at, ...(finished.outcome && { outcome: finished.outcome }) });
		// Done without a confirmed end was declined or never reached the printer.
		else if (status === "starting" || status === "waiting" || status === "printing") found.push({ ...of, state: "printing" });
	}
	return found.sort((a, b) => (b.at ?? "9").localeCompare(a.at ?? "9") || Number(b.job) - Number(a.job));
}

/** How `version` stands: its newest print, or the newest version before it that was printed to the end. */
export function standing(prints: readonly PiecePrint[], version: number): { print?: PiecePrint; earlier?: PiecePrint } {
	const print = prints.find((p) => p.version === version);
	if (print) return { print };
	const earlier = prints.filter((p) => p.version < version && p.state === "completed").sort((a, b) => b.version - a.version)[0];
	return earlier ? { earlier } : {};
}
