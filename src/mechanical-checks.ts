import type { DesignVersion, Verification } from "./api.ts";
import type { MechanicalTargets } from "./mechanics.ts";
import { standingOf } from "./project.ts";

type Feature = NonNullable<MechanicalTargets["mechanics"]>[number];
type Arm = Extract<Feature, { kind: "snap" | "flexure" }>;
type Check = Verification["checks"][number];
const round = (n: number) => Number(n.toFixed(4));
const atLeast = (n: number) => Math.ceil((n - 1e-9) * 100) / 100;
const percentText = (n: number) => Number((100 * n).toFixed(2)) + "%";
const epsilon = 1e-7;

// XY flexural strength / modulus (MPa) for representative unfilled grades. PETG uses PETG HF.
// https://cdn1.bambulab.com/filament/filament-guide/wksdyyzd8n9/filament-guide-en.pdf
// This is a linear bending estimate. Reserve a factor of three for screening, twice that for repeated
// bending. Neither a yield strain nor a fatigue life can be inferred from these data.
const materials = new Map([
	["PLA", 76 / 2750],
	["PETG", 64 / 2050],
	["ABS", 62 / 1880],
	["ASA", 65 / 1920],
	["PC", 108 / 2310],
]);
export function grade(value: string) {
	return value
		.split("@")[0]
		.trim()
		.toUpperCase()
		.replace(/^(?:GENERIC|BAMBU) /, "")
		.replace(/^PLA BASIC$/, "PLA")
		.replace(/^PETG (HF|BASIC)$/, "PETG");
}

type Read = (parameter: string) => number;
type Verdict = Pick<Check, "status" | "detail">;
const result = (problem: boolean, detail: string): Verdict => ({ status: problem ? "warning" : "pass", detail });
const unknown = (detail: string): Verdict => ({ status: "unknown", detail });

export function armDirection(axis: Arm["axis"]) {
	const vector = typeof axis === "string" ? ["x", "y", "z"].map((a) => Number(a === axis)) : axis;
	const length = Math.hypot(...vector);
	return length > 0 && Number.isFinite(length) ? vector.map((v) => v / length) : undefined;
}

function cantilever(part: Arm, mm: Read, nozzle: number, material: string | undefined, rotation: number[]): Verdict {
	const span = mm(part.length),
		thickness = mm(part.thickness),
		travel = mm(part.travel);
	const { axis, repeated } = part;
	// A beam in tension along its length should run within layers. Use the same rotations as the actual slice.
	const unit = armDirection(axis);
	if (!unit) return unknown("Specify the direction from the root to the tip.");
	const vector = new Float32Array([0, 0, 0, ...unit]);
	const [x, y, z] = rotation;
	if (standingOf(vector, [x, y, z]).size[2] > 1e-6) return result(true, "The arm crosses layers. Lay its length flat on the bed.");
	if (thickness < 2 * nozzle - epsilon) return result(true, `Allow two nozzle widths at the root, at least ${round(2 * nozzle)} mm, then recheck travel.`);
	const filament = grade(material ?? part.material);
	const reference = materials.get(filament);
	const specific = part.strain_percent !== undefined && filament === grade(part.material) ? part.strain_percent / 100 : undefined;
	const limit = specific ?? (reference && reference / (repeated ? 6 : 3));
	if (!limit) return unknown(`No bending estimate for ${filament || "this material"}. Use a documented limit for this filament and use, or test a sample.`);
	// Uniform rectangular cantilever, small deflection at the tip. Substituting F = 3EIδ/L³
	// into the root stress FLt/(2I) gives strain 3tδ/(2L²). Stay within the slender beam model.
	const strain = (1.5 * thickness * travel) / span ** 2;
	const minimum = Math.max(10 * thickness, 10 * travel, Math.sqrt((1.5 * thickness * travel) / limit));
	const problem = span + epsilon < minimum;
	const assessment =
		span + epsilon < 10 * Math.max(thickness, travel)
			? "The arm is too short for a small-deflection estimate."
			: `Estimated root strain ${percentText(strain)}. ${filament} ${repeated ? "repeated" : "single"} use target ≤ ${percentText(limit)}.`;
	return result(problem, problem ? `${assessment} For ${round(travel)} mm travel, lengthen the arm to at least ${atLeast(minimum)} mm.` : assessment);
}

function check(part: Feature, mm: Read, nozzle: number, material: string | undefined, rotation: number[]): Verdict {
	switch (part.kind) {
		case "snap":
		case "flexure":
			return cantilever(part, mm, nozzle, material, rotation);
		case "hinge":
		case "fastener": {
			if (part.kind === "hinge" && part.max_clearance !== undefined && part.max_clearance < part.clearance)
				return unknown("The specified clearance range is reversed.");
			const shaft = mm(part.kind === "hinge" ? part.pin : part.shank);
			const hole = mm(part.bore);
			const play = (hole - shaft) / 2;
			const detail = `${round(play)} mm clearance per side.`;
			if (play + epsilon < part.clearance) return result(true, `${detail} Enlarge the bore to at least ${round(shaft + 2 * part.clearance)} mm.`);
			if (part.kind === "hinge" && part.max_clearance !== undefined && play > part.max_clearance + epsilon)
				return result(true, `${detail} Reduce the bore to at most ${round(shaft + 2 * part.max_clearance)} mm.`);
			if (part.kind === "fastener" && part.seat) {
				const head = mm(part.seat.head),
					height = mm(part.seat.height),
					diameter = mm(part.seat.diameter),
					depth = mm(part.seat.depth);
				if (head <= hole + epsilon) return result(true, "The screw head can pass through the bore. Use a larger head or a washer.");
				const required = head + 2 * part.clearance;
				if (diameter + epsilon < required || depth + epsilon < height)
					return result(true, `The head needs a recess at least ${round(required)} mm across and ${round(height)} mm deep.`);
				return result(false, `${detail} Head sits ${round(depth - height)} mm below the surface.`);
			}
			return result(false, detail);
		}
		case "gear": {
			// External, unshifted straight spur gears. Both teeth share the circumferential backlash equally.
			const module = mm(part.module),
				spacing = mm(part.spacing),
				backlash = mm(part.backlash);
			const centres = (module * (part.driver + part.driven)) / 2;
			if (Math.abs(spacing - centres) > epsilon)
				return result(true, `Shafts are ${round(spacing)} mm apart. Set spacing to ${round(centres)} mm for these gears.`);
			const tooth = (Math.PI * module - backlash) / 2;
			if (tooth + epsilon < 2 * nozzle)
				return result(
					true,
					`Allow two nozzle widths at the pitch circle. Use module ${atLeast((4 * nozzle + backlash) / Math.PI)} mm or larger and recalculate spacing.`,
				);
			return result(false, `Shaft spacing ${round(centres)} mm. Nominal tooth thickness at pitch circle ${round(tooth)} mm.`);
		}
		case "seal": {
			// Round cord in a closed rectangular groove, before stretch or swelling.
			const cord = mm(part.cord),
				depth = mm(part.depth),
				width = mm(part.width);
			const squeeze = 1 - depth / cord;
			const fill = (Math.PI * cord ** 2) / (4 * width * depth);
			if (part.min_squeeze > part.max_squeeze) return unknown("The specified squeeze range is reversed.");
			const detail = `Estimated squeeze ${percentText(squeeze)}, groove fill ${percentText(fill)}.`;
			if (100 * squeeze + epsilon < part.min_squeeze || 100 * squeeze > part.max_squeeze + epsilon)
				return result(
					true,
					`${detail} Set closed depth between ${round(cord * (1 - part.max_squeeze / 100))} and ${round(cord * (1 - part.min_squeeze / 100))} mm.`,
				);
			if (100 * fill > part.max_fill + epsilon)
				return result(true, `${detail} Widen the groove to at least ${atLeast((width * fill * 100) / part.max_fill)} mm.`);
			return result(false, detail);
		}
	}
}

export function checkMechanics(
	targets: MechanicalTargets,
	parameters: NonNullable<DesignVersion["parameters"]>,
	material?: string,
	rotation: number[] = [0, 0, 0],
): Verification["checks"] {
	const sizes = new Map(parameters.map(({ name, value }) => [name, value]));
	const mm = (parameter: string) => {
		const value = sizes.get(parameter);
		if (value === undefined || !Number.isFinite(value) || value <= 0) throw new RangeError(`Check ${parameter}. It must be a positive CAD length in mm.`);
		return value;
	};
	return (targets.mechanics ?? []).map((part) => {
		try {
			const { status, detail } = check(part, mm, targets.nozzle ?? 0.4, material, rotation);
			return { kind: "mechanics", status, detail: `${part.name} · ${detail}` };
		} catch (error) {
			if (!(error instanceof RangeError)) throw error;
			return { kind: "mechanics", status: "unknown", detail: `${part.name} · ${error.message}` };
		}
	});
}
