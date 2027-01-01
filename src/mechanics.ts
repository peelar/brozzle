import { arr, bool, int, lit, num, obj, oneOf, opt, type StaticObject, str, tuple, union } from "@earendil-works/pi-schema";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Verification } from "./api.ts";
import { analysis } from "./cad.ts";
import { armDirection } from "./mechanical-checks.ts";
export { checkMechanics } from "./mechanical-checks.ts";

const length = str({ pattern: "\\S", maxLength: 100 });
const name = str({ pattern: "\\S", maxLength: 80 });
const percent = num({ exclusiveMinimum: 0, exclusiveMaximum: 100 });
const teeth = int({ minimum: 3, maximum: 10000 });
const clearance = num({ minimum: 0, maximum: 100 });

export const mechanicalFields = {
	mechanics: opt(
		arr(
			union([
				obj({
					kind: oneOf(["snap", "flexure"]),
					name,
					material: str({ pattern: "\\S", maxLength: 80 }),
					repeated: bool(),
					axis: union([oneOf(["x", "y", "z"]), tuple([num(), num(), num()])], {
						description: "Direction from the fixed end of the arm to the tip in the saved pose.",
					}),
					length,
					thickness: length,
					travel: length,
					strain_percent: opt(
						num({
							exclusiveMinimum: 0,
							maximum: 5,
							description: "Optional documented strain budget in percent for this filament and duty. Never raise to pass.",
						}),
					),
				}),
				obj({ kind: lit("hinge"), name, pin: length, bore: length, clearance, max_clearance: opt(clearance) }),
				obj({
					kind: lit("fastener"),
					name,
					shank: length,
					bore: length,
					clearance,
					seat: opt(obj({ head: length, height: length, diameter: length, depth: length })),
				}),
				obj({ kind: lit("gear"), name, module: length, driver: teeth, driven: teeth, spacing: length, backlash: length }),
				obj({ kind: lit("seal"), name, cord: length, width: length, depth: length, min_squeeze: percent, max_squeeze: percent, max_fill: percent }),
			]),
			{
				minItems: 1,
				maxItems: 24,
				description:
					"Mechanical requirements. All size fields name positive CAD length parameters in mm, including derived dimensions. Clearance is a number in mm per side. Snap and flexure travel is the required tip deflection. Gear counts are teeth. Seal squeeze and fill are percentages from the seal maker.",
			},
		),
	),
};
export type MechanicalTargets = StaticObject<typeof mechanicalFields> & { nozzle?: number };

/** Match the expressions that drive each native snap, so checking an unrelated length cannot stand in for it. */
export async function snapCoverage(client: Client, snapIds: number[], targets?: MechanicalTargets): Promise<Verification["checks"]> {
	type Definition = { length: string; thickness: string; catch_depth: string; direction: [number, number, number] };
	const checks: Verification["checks"] = [];
	for (const feature of snapIds) {
		const snap = await analysis<{ name: string; definition: Definition }>(client, "timeline.inspect", { feature }).catch(() => undefined);
		if (!snap) {
			checks.push({ kind: "mechanics", status: "unknown", detail: `Couldn’t read snap feature ${feature}.` });
			continue;
		}
		const { length, thickness, catch_depth, direction: axis } = snap.definition;
		const actual = armDirection(axis);
		const covered =
			actual &&
			targets?.mechanics?.some((part) => {
				if (part.kind !== "snap" || part.length !== length.trim() || part.thickness !== thickness.trim() || part.travel !== catch_depth.trim()) return false;
				const expected = armDirection(part.axis);
				// Mirrored arms can use the same check.
				return expected && Math.abs(actual.reduce((sum, n, i) => sum + n * expected[i], 0)) > 1 - 1e-10;
			});
		if (!covered)
			checks.push({
				kind: "mechanics",
				status: "warning",
				detail: `${snap.name} needs a snap check in targets.mechanics. Use named mm parameters for length (${length}), thickness (${thickness}) and travel (catch depth ${catch_depth}). Give axis [${axis.join(", ")}].`,
			});
	}
	return checks;
}

export const mechanicalReview = `Design for the material and nozzle before choosing sizes. Use the requested material, else check the selected printer and loaded spools when available. Name an assumption when you have to make one. Respect any recorded fit for this interface and setup.
For every supported mechanical feature pass targets.mechanics with the save. Give the names of the mm parameters actually driving the geometry, including derived lengths. Inspect the built features too. Keep travel, clearances and hardware from the brief fixed when correcting a draft.
- Use snap or flexure for a straight rectangular cantilever. Specify the span axis, free length, thickness in the bending direction, required tip travel, material and whether it opens repeatedly. With plastic.snap_fit, pass the names driving length, thickness and catch_depth as length, thickness and travel. Lay the arm flat and round its root. The strain estimate assumes a solid uniform arm. Never invent a strain limit.
- For a hinge give pin and bore diameters and clearance per side, and check its actual motion. For a clearance fastener give shank and bore diameters, and for a counterbore also the head diameter and height, recess diameter and depth. Verify access for the tool.
- Gear checks cover standard external spur gears with no profile shift. Give module, tooth counts, shaft spacing and total circumferential backlash split equally. For a static round seal give cord diameter, closed rectangular groove width and depth and the maker's squeeze and fill limits.
Treat estimates as screening only. Never imply that a print will withstand a load, a cycle count or pressure. For an uncertain fit or flex, offer to test the actual feature.`;
