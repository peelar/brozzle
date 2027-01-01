import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DesignTargets, Verification } from "./api.ts";
import { analysis, command } from "./cad.ts";

type Check = Verification["checks"][number];
type Point = [number, number, number];
type Location = { body: string; face: number };

// Brozzle’s default design guidelines, independent of which printer eventually slices the part.
const minimumWall = (nozzle = 0.4) => Number((3 * nozzle).toFixed(3));
const ANGLE = 45;
const format = (n: number) => Number(n.toFixed(3));

async function thickness(client: Client, bodies: number, minimum: number): Promise<Check> {
	const report = await analysis<{
		thinnest?: Location & { point: Point; thickness: number };
		bodies: { measured: number; unmeasured: number }[];
		left_out?: unknown[];
		measuring?: unknown[];
	}>(client, "inspect.thickness", { min: `${minimum} mm` });
	const kind = "thickness";
	const thin = report.thinnest;
	if (!thin || !Number.isFinite(thin.thickness)) return { kind, status: "unknown", detail: "No wall measurement available." };
	const incomplete =
		report.left_out?.length ||
		report.measuring?.length ||
		report.bodies.length !== bodies ||
		report.bodies.some((body) => !body.measured || body.unmeasured !== 0);
	const below = thin.thickness < minimum - 1e-6;
	return {
		kind,
		status: below ? "warning" : incomplete ? "unknown" : "pass",
		detail: `${format(thin.thickness)} mm measured · ${minimum} mm minimum.${incomplete ? " Some areas were not checked." : ""}`,
		body: thin.body,
		face: thin.face,
		point: thin.point,
	};
}

async function overhang(client: Client): Promise<Check> {
	const report = await analysis<{
		complete: boolean;
		unchecked: unknown[];
		face_count: number;
		faces: (Location & { steepest_point_mm: Point })[];
	}>(client, "inspect.overhang.report", { angle: ANGLE });
	const kind = "overhang";
	const count = report.face_count;
	const complete = report.complete && !report.unchecked.length;
	if (count === 0 && complete) return { kind, status: "pass", detail: `No overhangs beyond ${ANGLE}° in this orientation.` };
	const first = report.faces[0];
	if (!first || !(count > 0)) return { kind, status: "unknown", detail: "Some faces could not be checked." };
	return {
		kind,
		status: "warning",
		detail: `${count} ${count === 1 ? "face" : "faces"} beyond ${ANGLE}°. Check supports or orientation.${complete ? "" : " Some faces were not checked."}`,
		body: first.body,
		face: first.face,
		point: first.steepest_point_mm,
	};
}

async function interference(client: Client, bodies: number): Promise<Check> {
	const report = await analysis<{
		count: number;
		checked: number;
		interferences: { a: string; b: string; volume_mm3: number; center: Point }[];
		budget_exceeded: boolean;
		truncated: boolean;
		unchecked: unknown[];
		pairs_not_checked: number;
	}>(client, "inspect.interference", { budget_s: 5 });
	const kind = "interference";
	const complete = !report.budget_exceeded && !report.truncated && report.checked === bodies && !report.unchecked.length && report.pairs_not_checked === 0;
	if (complete && report.count === 0) return { kind, status: "pass", detail: "No overlapping bodies." };
	const first = report.interferences[0];
	if (!first) return { kind, status: "unknown", detail: "Some bodies could not be checked." };
	return {
		kind,
		status: "warning",
		body: first.a,
		point: first.center,
		detail: `${first.a} and ${first.b} overlap by ${format(first.volume_mm3)} mm³.${report.count > 1 ? ` ${report.count} overlaps in total.` : ""}${complete ? "" : " Some pairs were not checked."}`,
	};
}

function dimensions(extents: Point, targets: DesignTargets, tolerance: number): Check | undefined {
	let mismatch = false;
	const lines = (["x", "y", "z"] as const).flatMap((axis, i) => {
		const expected = targets[axis];
		if (expected === undefined) return [];
		const actual = extents[i]!;
		if (Math.abs(actual - expected) > tolerance + 1e-6) mismatch = true;
		return [`${axis.toUpperCase()} ${format(actual)} mm (target ${expected})`];
	});
	if (!lines.length) return;
	return { kind: "dimensions", status: mismatch ? "warning" : "pass", detail: `${lines.join(", ")} · ±${tolerance} mm.` };
}

async function holes(client: Client, targets: NonNullable<DesignTargets["holes"]>, tolerance: number): Promise<Check> {
	const report = await analysis<{
		holes: { body: string; center: Point; diameter: number; axis: Point }[];
		unchecked: { body: string }[];
	}>(client, "inspect.holes", {});
	const kind = "holes";
	const available = report.holes.filter((hole) => Math.abs(hole.axis[2]) > 1 - 1e-8);
	for (const { body, x, y, diameter } of targets) {
		const distance = (hole: (typeof available)[number]) => Math.max(Math.hypot(hole.center[0] - x, hole.center[1] - y), Math.abs(hole.diameter - diameter));
		const nearest = available.filter((hole) => hole.body === body).sort((a, b) => distance(a) - distance(b))[0];
		if (!nearest || distance(nearest) > tolerance + 1e-6) {
			if (report.unchecked.some((part) => part.body === body)) return { kind, status: "unknown", body, detail: `Could not inspect holes in ${body}.` };
			const actual = nearest
				? `Nearest is Ø${format(nearest.diameter)} at (${nearest.center.slice(0, 2).map(format).join(", ")}) mm.`
				: "No matching vertical hole.";
			return { kind, status: "warning", body, point: nearest?.center, detail: `${body} needs Ø${diameter} at (${x}, ${y}) mm ±${tolerance} mm. ${actual}` };
		}
		// A single opening cannot satisfy two separate mounting points.
		available.splice(available.indexOf(nearest), 1);
	}
	return { kind, status: "pass", detail: `${targets.length} required ${targets.length === 1 ? "hole matches" : "holes match"} within ±${tolerance} mm.` };
}

/** Run after exporting, under the same lock as the save. An unavailable analysis never discards the version. */
export async function verify(client: Client, bodies: number, extents: Point, targets?: DesignTargets): Promise<Verification> {
	const checks: Check[] = [];
	async function check(kind: Check["kind"], inspect: () => Promise<Check>) {
		try {
			checks.push(await inspect());
		} catch {
			checks.push({ kind, status: "unknown", detail: "SolidCraft could not complete this check." });
		}
	}
	const tolerance = targets?.tolerance ?? 0.05;
	const size = targets && dimensions(extents, targets, tolerance);
	if (size) checks.push(size);
	const expected = targets?.holes;
	if (expected?.length) await check("holes", () => holes(client, expected, tolerance));
	await check("thickness", () => thickness(client, bodies, targets?.wall ?? minimumWall(targets?.nozzle)));
	await check("overhang", () => overhang(client));
	if (bodies > 1) await check("interference", () => interference(client, bodies));
	// Otherwise its colors cover those of the parts in every later picture.
	await command(client, "inspect.analysis", { off: true }).catch((error: Error) => console.error("The thickness colors are still on:", error.message));
	return { engine: `SolidCraft ${client.getServerVersion()?.version ?? ""}`.trim(), targets, checks };
}
