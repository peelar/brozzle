import type { Verification } from "./api.ts";
import { walkGcode } from "./gcode.ts";
import { checkMechanics } from "./mechanical-checks.ts";
import { Refused } from "./portable.ts";
import { moveTo, rotate, stlCorners, type Place, type Presets } from "./project.ts";
import type { ToolpathTargets } from "./toolpaths.ts";

type Box = NonNullable<ToolpathTargets["toolpaths"]>[number];
type Check = Verification["checks"][number];
const eps = 0.0001;

// Clip a straight path to a box in model coordinates. A keep-out check grows its bounds by
// the projected half-width and height of the bead. This conservatively includes square corners.
function clip(box: Box, from: number[], to: number[], pad: number[]) {
	let enter = 0;
	let leave = 1;
	for (let i = 0; i < 3; i++) {
		const low = box.at[i] - pad[i];
		const high = box.at[i] + box.size[i] + pad[i];
		const a = from[i];
		const d = to[i] - a;
		if (Math.abs(d) < 1e-8) {
			if (a <= low + eps || a >= high - eps) return;
		} else {
			const near = (low - a) / d;
			const far = (high - a) / d;
			enter = Math.max(enter, Math.min(near, far));
			leave = Math.min(leave, Math.max(near, far));
			if (leave <= enter) return;
		}
	}
	return { enter, leave };
}

/** A run may be split over several G1s. Count it only when the extrusion stays connected
 * from one end of the box to the other, and count a retrace at the same position only once. */
function wallRuns(axis: number, box: Box, basis: Float32Array) {
	const start = box.at[axis];
	const end = start + box.size[axis];
	const middle = (start + end) / 2;
	const across = (x: number, y: number) => basis[axis * 3] * y - basis[axis * 3 + 1] * x;
	let run: { sign: number; sequence: number; centre?: number } | undefined;
	const seen: number[] = [];
	return {
		seen,
		add(x: number, y: number, u: number, v: number, a: number, b: number, enter: number, leave: number, sequence: number) {
			const delta = b - a;
			if (Math.abs(delta) < 0.96 * Math.hypot(u - x, v - y) || !delta) {
				run = undefined;
				return;
			}
			const sign = Math.sign(delta);
			if (Math.abs(a + enter * delta - (sign > 0 ? start : end)) < eps) run = { sign, sequence: sequence - 1 };
			if (!run || run.sign !== sign || run.sequence !== sequence - 1) return;
			run.sequence = sequence;
			const t = (middle - a) / delta;
			if (t >= 0 && t <= 1) run.centre = across(x + t * (u - x), y + t * (v - y));
			if (Math.abs(a + leave * delta - (sign > 0 ? end : start)) < eps) {
				const centre = run.centre;
				if (centre !== undefined && !seen.some((position) => Math.abs(position - centre) < 0.01)) seen.push(centre);
				run = undefined;
			}
		},
	};
}

/** Bambu writes nozzle positions in its own coordinate system, including the print head offset.
 * Invert exactly the rotation and translation pack() applied to the STL, even beside a waste tower. */
export function checkToolpaths(
	gcode: Uint8Array,
	stl: Uint8Array,
	presets: Pick<Presets, "space" | "rotation">,
	place: Place | undefined,
	config: Map<string, string>,
	targets: NonNullable<ToolpathTargets["toolpaths"]>,
): Check[] {
	const { space, rotation = [0, 0, 0] } = presets;
	const unknown = (reason: string): Check[] => [{ kind: "toolpath", status: "unknown", detail: "Couldn’t verify the toolpaths. " + reason }];
	const offset = config.get("extruder_offset")?.split("x").map(Number);
	if (offset?.length !== 2 || !offset.every(Number.isFinite)) return unknown("The nozzle offset is unknown.");
	if (
		Number(config.get("raft_layers")) ||
		Number(config.get("spiral_mode")) ||
		config
			.get("filament_shrink")
			?.split(",")
			.some((v) => parseFloat(v) !== 100)
	)
		return unknown("Use ordinary layers without a raft or shrink compensation.");
	if (gcode.length > 128 * 1024 * 1024 || targets.length > 12) return unknown("Check fewer regions or slice a smaller part.");
	const move = moveTo(rotate(stlCorners(stl), rotation), space, place?.part ?? [space[0] / 2, space[1] / 2]);
	const basis = rotate(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), rotation);
	const axes = [0, 1, 2];
	const height = axes.map((i) => basis[3 * i + 2]);
	const radial = axes.map((i) => Math.hypot(basis[i * 3], basis[i * 3 + 1]));
	const inverse = (x: number, y: number, z: number) =>
		axes.map((i) => (x + offset[0] - move[0]) * basis[3 * i] + (y + offset[1] - move[1]) * basis[3 * i + 1] + (z - move[2]) * height[i]);
	const probes = targets.map((box) => {
		const axis = box.kind === "walls" ? "xyz".indexOf(box.along) : -1;
		const low = axes.reduce((z, i) => z + height[i] * box.at[i] + Math.min(0, height[i] * box.size[i]), move[2]);
		const high = low + axes.reduce((sum, i) => sum + Math.abs(height[i] * box.size[i]), 0);
		const required = box.kind === "walls" ? (box.lines ?? 2) : 1;
		return {
			box,
			low,
			high,
			axis,
			required,
			tested: 0,
			min: Infinity,
			present: false,
			keepOut: box.kind === "clear" || box.kind === "no_support",
			runs: axis < 0 ? undefined : wallRuns(axis, box, basis),
			failure: undefined as string | undefined,
		};
	});
	for (const { box, axis } of probes)
		if (axis >= 0 && Math.abs(height[axis]) > eps) return unknown(`${box.name} needs continuous walls. Rotate the part so those lines lie flat.`);

	let bottom = 0;
	let layer = 1;
	let modelBottom: number | undefined;
	let modelTop = 0;
	let budget = 24_000_000;
	const zero = [0, 0, 0];
	const finish = (top: number) => {
		if (!top) return;
		const middle = ((modelBottom ?? bottom) + top) / 2;
		for (const p of probes) {
			if (p.failure) continue;
			if (p.keepOut) {
				if (bottom < p.high - eps && top > p.low + eps) p.tested++;
			} else if (modelBottom !== undefined && modelTop + eps < modelBottom && modelTop < p.high - eps && modelBottom > p.low + eps) {
				p.failure = "a model layer is missing. Check the region and turn or thicken the feature.";
			} else if (modelBottom !== undefined && middle >= p.low - eps && middle < p.high - eps) {
				p.tested++;
				const count = p.runs?.seen.length ?? Number(p.present);
				p.min = Math.min(p.min, count);
				if (count < p.required)
					p.failure = p.runs
						? `layer ${layer} has ${count} continuous wall lines, needs ${p.required}. Widen the wall, increase the wall loops or rotate the part.`
						: `no model extrusion in layer ${layer}. Thicken the feature, use finer layers or turn the part.`;
			}
			p.present = false;
			if (p.runs) p.runs = wallRuns(p.axis, p.box, basis);
		}
		bottom = top;
		layer++;
		if (modelBottom !== undefined) modelTop = top;
		modelBottom = undefined;
	};
	const stop = new Error("Too many toolpaths to check. Slice a smaller part.");
	try {
		walkGcode(
			gcode,
			(x, y, u, v, kind, top, width, feature, thickness, sequence) => {
				if ((budget -= targets.length) < 0) throw stop;
				if (feature === "Custom" || feature === "Prime tower") return;
				const support = kind === 4;
				const part = kind < 4 || feature === "Floating vertical shell";
				const base = thickness ? top - thickness : bottom;
				if (part) modelBottom = base;
				if (!(width > 0 && top > bottom)) throw new Error("A layer height or line width is missing.");
				const middle = (top + base) / 2;
				const from = inverse(x, y, middle);
				const to = inverse(u, v, middle);
				let pad: number[] | undefined;
				for (const p of probes) {
					if (p.failure || p.high <= base + eps || p.low >= top - eps) continue;
					if (p.keepOut) {
						if (p.box.kind === "no_support" && !support) continue;
						pad ??= axes.map((i) => (radial[i] * width + Math.abs(height[i]) * (top - base)) / 2);
						if (clip(p.box, from, to, pad))
							p.failure = `${support ? "support" : "plastic"} enters the gap in layer ${layer}. ${support ? "Turn the part or move the supports." : "Widen the gap or separate the moving parts."}`;
					} else if (part && !p.present && (!p.runs || kind < 2)) {
						const hit = clip(p.box, from, to, zero);
						if (!hit) continue;
						if (p.runs) {
							p.runs.add(x, y, u, v, from[p.axis], to[p.axis], hit.enter, hit.leave, sequence);
							p.present = p.runs.seen.length >= p.required;
						} else p.present = true;
					}
				}
			},
			finish,
		);
	} catch (error) {
		return unknown((error as Error).message);
	}
	return probes.map(({ box, low, high, keepOut, tested, failure, min }) => {
		const point = axes.map((i) => box.at[i] + box.size[i] / 2) as [number, number, number];
		const result = (status: Check["status"], detail: string): Check => ({ kind: "toolpath", status, detail: box.name + " — " + detail, point });
		if (failure) return result("warning", failure);
		if (!tested || !modelTop || (!keepOut && (low < -eps || high > modelTop + eps)))
			return result("unknown", "No complete layer coverage. Check the region and try finer layers.");
		const note =
			box.kind === "walls"
				? `at least ${min} continuous wall lines`
				: box.kind === "material"
					? "model extrusion present"
					: box.kind === "clear"
						? "no extrusion"
						: "no supports";
		return result("pass", `${note} across ${tested} ${tested === 1 ? "layer" : "layers"}.`);
	});
}

/** The settings the G-code was made with, which the engine writes into it. */
export function configOf(gcode: Uint8Array): Map<string, string> {
	// All supported profiles put the config in the header. Bound decoding on a large print.
	const header = new TextDecoder().decode(gcode.subarray(0, 1024 * 1024));
	const start = header.indexOf("; CONFIG_BLOCK_START");
	const end = header.indexOf("; CONFIG_BLOCK_END", start);
	const lines = start < 0 || end < 0 ? [] : header.slice(start, end).split("\n");
	return new Map(
		lines.flatMap((line): [string, string][] => {
			const [, name, value] = /^; (\w+) = (.*)$/.exec(line) ?? [];
			return name ? [[name, value!]] : [];
		}),
	);
}

/** Recheck the actual material, orientation and deposited paths before offering a slice. */
export function verifySlice(
	gcode: Uint8Array,
	stl: Uint8Array,
	presets: Pick<Presets, "space" | "rotation" | "place">,
	verification: Verification | undefined,
	config: Map<string, string>,
	supports: boolean,
) {
	const targets = verification?.targets;
	// A version saved without meeting one of these can still be sliced. What it lacks goes on the approval card.
	const isKnown = (...kinds: string[]) => !!verification?.checks.some((check) => check.unmet && kinds.includes(check.kind));
	if (targets?.support_free && supports && !isKnown("overhang", "floating"))
		throw new Refused("The slicer placed supports on a support-free part. Turn the part or reshape the overhang and slice again.");
	const nozzle = Number(config.get("nozzle_diameter"));
	const filament = config.get("filament_type")?.split(";")[0];
	if (targets?.mechanics?.length && (!(nozzle > 0) || !filament)) throw new Refused("Couldn’t verify the nozzle and filament. Check the printer profile.");
	const mechanics = targets?.mechanics?.length
		? checkMechanics({ ...targets, nozzle }, verification?.mechanicalParameters ?? [], filament, presets.rotation)
		: [];
	const toolpaths = targets?.toolpaths?.length ? checkToolpaths(gcode, stl, presets, presets.place, config, targets.toolpaths) : [];
	const failed = [...mechanics, ...toolpaths].filter((check) => check.status !== "pass");
	if (failed.some(({ kind }) => !isKnown(kind))) throw new Refused(failed.map((check) => check.detail).join(" "));
	return { toolpaths: toolpaths.filter((check) => check.status === "pass"), failed };
}
