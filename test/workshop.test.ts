import assert from "node:assert/strict";
import { it } from "node:test";
import type { FitEvidence, FitTest, Print } from "../src/api.ts";
import { calibratedFits, fitJobs, physicalParts } from "../src/workshop.ts";

const setup: FitEvidence = {
	printerId: 1,
	printer: "Desk",
	material: "PLA",
	nozzle: "0.4",
	layer: "0.2 mm",
	plate: "Textured",
	filament: "Basic",
	rotation: [0, 0, 0],
	at: "2026-02-01",
	job: "1",
};
const test: FitTest = {
	design: "lid",
	parameter: "gap",
	version: 1,
	widths: [0.2, 0.3, 0.4],
	original: 0.2,
	id: "a",
	createdAt: "",
	sample: { at: [0, 0, 0], size: [10, 5, 4] },
	sampleKey: "lid",
	label: "Catch",
};
function sample(job: string, choice: "A" | "B" | "other" = "B", extra: Partial<FitEvidence> = {}): FitTest {
	return { ...test, id: job, result: { choice, at: "", evidence: { ...setup, job, ...extra } } };
}
it("groups only the same geometry and print conditions, and never double counts a copied test", () => {
	const fits = [
		sample("1"),
		sample("2"),
		sample("3"),
		sample("1"),
		sample("4", "A", { nozzle: "0.6" }),
		sample("5", "A", { printerId: 2 }),
		sample("6", "A", { material: "PETG" }),
		sample("7", "A", { rotation: [90, 0, 0] }),
		{ ...sample("8", "A"), sampleKey: "rail" },
		{ ...test, result: { choice: "A" as const, at: "", material: "PLA", printer: "Desk" } },
	];
	const groups = calibratedFits(fits);
	assert.equal(groups.length, 6);
	assert.deepEqual(groups.map((g) => g.suggested_mm).filter(Boolean), [0.3]);
	assert.equal(groups.find((g) => g.suggested_mm)?.tests, 3);
	for (const choice of ["A", "other"] as const) assert.ok(!calibratedFits([...fits, sample("9", choice)]).some((g) => g.suggested_mm));
});
const print: Print = {
	chat: "",
	queueItemId: 31,
	status: "done",
	progress: null,
	note: "",
	local: { fileId: 1, fit: { id: "a", printerId: 1, filament: "Basic" }, material: "PLA", nozzle: "0.4" },
	finished: { at: "2026-02-01", state: "completed" },
	facts: { file: "test", printer: "Desk", filament: "Basic", layer: "0.2 mm", plate: "Textured", minutes: 1, grams: 1, ignoresFilamentCheck: false },
};
it("accepts only a completed test job with verified material", () => {
	const matches = fitJobs({
		"1": print,
		"2": { ...print, finished: undefined },
		"3": { ...print, finished: { state: "failed", at: "" } },
		"4": { ...print, facts: { ...print.facts, ignoresFilamentCheck: true } },
	});
	assert.deepEqual(matches.get("a"), [setup]);
});
it("keeps installed parts separate from later finished and successful prints", () => {
	const done = (version: number, result?: "worked" | "failed", inUse?: true): Print => ({
		...print,
		local: { fileId: 1, source: { design: "base", version }, nozzle: "0.4", material: "PLA" },
		finished: { at: "2026-02-0" + version, state: "completed", outcome: result ? { result, note: "", inUse } : undefined },
	});
	const parts = physicalParts({ "1": done(1, "worked", true), "2": done(2, "worked"), "3": done(3), other: print }, "base");
	assert.equal(parts.last_printed?.version, 3);
	assert.equal(parts.last_worked?.version, 2);
	assert.deepEqual(
		parts.in_use.map((p) => p.version),
		[1],
	);
	assert.equal(physicalParts({ "1": done(1, "worked") }, "base").in_use.length, 0);
});
