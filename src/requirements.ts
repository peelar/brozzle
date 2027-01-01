import type { Design, DesignTargets, DesignVersion, Verification } from "./api.ts";
import { currentOf } from "./history.ts";

type Check = Verification["checks"][number];
type Lengths = DesignVersion["parameters"];
type Source = Pick<DesignVersion, "number" | "parameters" | "bodies">;
const mm = (value: number) => Number(value.toFixed(5)) + " mm";

function lengthCheck(kind: "length" | "match", lengths: Lengths, name: string, expected: number, tolerance: number, source: string): Check {
	const value = lengths?.find((item) => item.name === name)?.value;
	if (value === undefined) return { kind, status: "warning", detail: `Missing length ${name}. Expected ${mm(expected)}${source}.` };
	return {
		kind,
		status: Math.abs(value - expected) > tolerance + 1e-6 ? "warning" : "pass",
		detail: `${name} is ${mm(value)}. Required ${mm(expected)}${source} (±${tolerance} mm).`,
	};
}
export function lengthsOf(targets: DesignTargets, lengths: Lengths) {
	return (targets.lengths ?? []).map(({ name, value }) => lengthCheck("length", lengths, name, value, targets.tolerance ?? 0.05, ""));
}

/** Resolve from the actual main version, including after back, restore or deletion. Never modify a sibling to match. */
export function matchChecks(targets: DesignTargets, local: Omit<Source, "number">, read: (id: string) => Source | undefined): Check[] {
	return (targets.matches ?? []).map((rule) => {
		const { design } = rule;
		const version = read(design);
		if ("body" in rule) {
			const part = local.bodies?.find((p) => p.name === rule.body);
			const from = version?.bodies?.find((p) => p.name === rule.source_body);
			if (!part || !from || !version)
				return {
					kind: "match",
					status: "unknown",
					detail: `Cannot compare ${rule.body} with ${rule.source_body} in ${design}. Both need an identifiable mesh.`,
				};
			const same = !!part.mesh && part.mesh === from.mesh;
			return {
				kind: "match",
				status: same ? "pass" : "warning",
				detail: `${rule.body} ${same ? "matches" : "differs from"} ${rule.source_body} in ${design} v${version.number} including position.`,
			};
		}
		const { name, parameter, offset = 0 } = rule;
		const width = version?.parameters?.find((p) => p.name === parameter)?.value;
		if (!version || width === undefined)
			return { kind: "match", status: "unknown", detail: `Cannot check ${name}. ${design} has no available ${parameter} length.` };
		const adjustment = offset === 0 ? "" : offset > 0 ? " + " + mm(offset) : " − " + mm(-offset);
		return lengthCheck(
			"match",
			local.parameters,
			name,
			width + offset,
			targets.tolerance ?? 0.05,
			` from ${design} v${version.number} (${parameter} ${mm(width)}${adjustment})`,
		);
	});
}

export function refreshMatches(designs: Design[]) {
	const versions = new Map(designs.map((d) => [d.id, d.versions.find((v) => v.number === currentOf(d))]));
	for (const design of designs)
		for (const version of design.versions) {
			const report = version.verification;
			if (!report?.targets?.matches?.length) continue;
			report.checks = [...report.checks.filter((c) => c.kind !== "match"), ...matchChecks(report.targets, version, (id) => versions.get(id))];
		}
}
