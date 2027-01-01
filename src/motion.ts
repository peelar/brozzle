import { dirname } from "node:path";
import { arr, lit, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { MotionTargets, Verification } from "./api.ts";
import { analysis, command, measureBodies, openCad, run } from "./cad.ts";

type Check = Verification["checks"][number];
type Space = NonNullable<MotionTargets["spaces"]>[number];
type Motion = NonNullable<MotionTargets["motions"]>[number];
type Point = [number, number, number];

const vector = arr(num({ minimum: -100000, maximum: 100000 }), { minItems: 3, maxItems: 3 });
const body = str({ pattern: "\\S", maxLength: 200 });
const pair = { body, against: arr(body, { minItems: 1, maxItems: 16, uniqueItems: true }) };
export const motionFields = {
	spaces: opt(
		arr(
			obj({
				name: str({ pattern: "\\S", maxLength: 80 }),
				at: vector,
				size: arr(num({ minimum: 0.001, maximum: 100000 }), { minItems: 3, maxItems: 3 }),
			}),
			{
				maxItems: 8,
				description:
					"Boxes that must stay empty. Give each a name, minimum corner at [x,y,z] and size [width,depth,height] in model mm. Include the clearance and insertion path for a plug, drawer or board.",
			},
		),
	),
	motions: opt(
		arr(
			union([
				obj({ ...pair, kind: lit("hinge"), pivot: vector, axis: oneOf(["x", "y", "z"]), degrees: num({ minimum: -360, maximum: 360 }) }),
				obj({ ...pair, kind: lit("slide"), by: vector }),
			]),
			{
				maxItems: 4,
				description:
					"Test a free swing or slide from the modeled pose. Use exact body names for the moving body and the fixed parts in against. Give a hinge pivot [x,y,z] in mm, axis and signed degrees (right hand rule), or slide by [dx,dy,dz] in mm. Travel must be nonzero.",
			},
		),
	),
};

const round = (n: number) => Number(n.toFixed(2));
type Overlap = { a: string; b: string; volume_mm3: number; center: Point };
/** Check the starting pose as well. A sweep alone can allow parts already in contact to move apart. */
async function interference(client: Client, body: string, against: string[]) {
	const report = await analysis<{
		interferences: Overlap[];
		checked: number;
		unchecked: unknown[];
		pairs_not_checked: number;
		pairs_excluded: number;
		truncated: boolean;
		budget_exceeded: boolean;
	}>(client, "inspect.interference", { bodies: [body], against, budget_s: 1 });
	const hit = report.interferences[0];
	if (hit) return { body: hit.a === body ? hit.b : hit.a, point: hit.center, volume: hit.volume_mm3 };
	if (report.checked !== 1 || report.unchecked.length || report.pairs_not_checked || report.pairs_excluded || report.truncated || report.budget_exceeded)
		throw new Error("Incomplete intersection");
}

async function clearance(client: Client, names: string[], { name, at, size }: Space): Promise<Check> {
	const kind = "clearance";
	let probe = "ClearanceBox";
	while (names.includes(probe)) probe += "1";
	const [length, width, height] = size;
	await command(client, "solid.box", { length, width, height, corner: at, operation: "new", body_name: probe });
	const hit = await interference(client, probe, names);
	if (!hit) return { kind, status: "pass", detail: `${name} has ${size.join(" × ")} mm of clear space.` };
	return {
		kind,
		status: "warning",
		body: hit.body,
		point: hit.point,
		detail: `${hit.body} takes up ${round(hit.volume) || "under 0.01"} mm³ of the space for ${name}.`,
	};
}

type Sweep = {
	pairs: number;
	samples: { value: number }[];
	stopped_by: { a_part: { path_ids: number[] }; b_part: { path_ids: number[] }; at: Point } | string | null;
	stopped_at: number | null;
	budget_exceeded: boolean;
};

/** Use placement ids. A body can share its name with another component in the document. */
async function placements(client: Client, bodies: string[]) {
	const made = await analysis<{ components: { body: string; component: number }[] }>(client, "component.from_bodies", { bodies });
	const { components } = await analysis<{ components: { id: number; occurrences: { id: number; parent: number }[] }[] }>(client, "component.list", {});
	return bodies.map((name) => {
		const id = made.components.find((c) => c.body === name)?.component;
		const part = components.find((c) => c.id === id);
		if (!part || part.occurrences.length !== 1 || part.occurrences[0]!.parent !== 0) throw new Error("Ambiguous placement");
		return part.occurrences[0]!.id;
	});
}

async function travel(client: Client, names: string[], motion: Motion): Promise<Check> {
	const { body, against } = motion;
	const kind = "motion";
	const hinge = motion.kind === "hinge";
	const to = hinge ? motion.degrees : Math.hypot(...motion.by);
	const unit = hinge ? "°" : " mm";
	// CAD fixes the first new component, so always make the moving one last.
	const bodies = [...against, body];
	const missing = bodies.find((n) => !names.includes(n));
	if (missing) return { kind, status: "unknown", detail: `Couldn’t check ${body} without ${missing} in this design.` };
	if (!to || against.includes(body)) return { kind, status: "unknown", detail: `Give ${body} a distance or angle to move and other parts to check against.` };
	const start = await interference(client, body, against);
	if (start) return { kind, status: "warning", body, point: start.point, detail: `${body} already overlaps ${start.body} before it moves.` };
	const positions = await placements(client, bodies);
	const moving = positions.pop()!;
	const z = hinge ? ["x", "y", "z"].map((axis) => Number(axis === motion.axis)) : motion.by.map((mm) => mm / to);
	const joint = await analysis<{ joint: number; conflicts: unknown[]; errors: unknown[] }>(client, "joint.as_built", {
		type: hinge ? "revolute" : "slider",
		a: 0,
		b: moving,
		at: { occurrence: 0, point: hinge ? motion.pivot : [0, 0, 0], z },
	});
	if (joint.conflicts.length || joint.errors.length) throw new Error("Joint could not be placed");
	// Leave step and budget_s out. CAD adapts the step to the parts, refines the first contact and caps the work at 4096 samples.
	const result = await analysis<Sweep>(client, "joint.sweep", {
		joint: joint.joint,
		occurrences: [moving],
		against: positions,
		from: 0,
		to,
		refine: 0.001,
	});
	const hit = result.stopped_by;
	if (hit && typeof hit !== "string" && result.stopped_at !== null) {
		const other = against[positions.findIndex((id) => hit.a_part.path_ids.includes(id) || hit.b_part.path_ids.includes(id))];
		if (!other) throw new Error("Unknown contact");
		return {
			kind,
			status: "warning",
			body,
			point: hit.at,
			detail: `${body} hits ${other} near ${round(result.stopped_at)}${unit} on the way to ${round(to)}${unit}.`,
		};
	}
	if (
		hit !== null ||
		result.stopped_at !== null ||
		result.budget_exceeded ||
		result.pairs !== against.length ||
		result.samples.length < 2 ||
		Math.abs(result.samples.at(-1)!.value - to) > 1e-6
	)
		return { kind, status: "unknown", body, detail: `Couldn’t check the full travel of ${body} to ${round(to)}${unit}.` };
	return {
		kind,
		status: "pass",
		body,
		detail: `${body} moved ${round(to)}${unit} without hitting ${against.join(", ")} at ${result.samples.length} sampled positions.`,
	};
}

function incomplete(test: Space | Motion): Check {
	return "kind" in test
		? { kind: "motion", status: "unknown", detail: `Couldn’t check the movement of ${test.body}.` }
		: { kind: "clearance", status: "unknown", detail: `Couldn’t check the space for ${test.name}.` };
}

/** Each trial starts from the same file. Scratch geometry and joints never reach the draft, its undo history or the exported mesh. */
export async function checkMotion(path: string, { spaces = [], motions = [] }: MotionTargets): Promise<Verification["checks"]> {
	const tests = [...spaces, ...motions];
	if (!tests.length) return [];
	const client = await openCad([dirname(path)]).catch(() => undefined);
	if (!client) return tests.map(incomplete);
	const timer = setTimeout(() => void client.close(), 15_000);
	const checks: Check[] = [];
	try {
		for (const test of tests) {
			try {
				await run(client, "open", { path });
				await command(client, "component.activate", { component: 0 });
				const names = (await measureBodies(client)).map((b) => b.name);
				if (!names.length) throw new Error("No bodies to check");
				checks.push("kind" in test ? await travel(client, names, test) : await clearance(client, names, test));
			} catch {
				checks.push(incomplete(test));
			}
		}
	} finally {
		clearTimeout(timer);
		await client.close().catch(() => undefined);
	}
	return checks;
}
