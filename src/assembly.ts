import type { Place, Port, Project, PurchasedPart, Reference } from "./api.ts";
import { stlCorners } from "./project.ts";

type Point = [number, number, number];
type Result = { part: string; status: "pass" | "warning" | "unknown"; detail: string };
const eps = 0.0001; // mm. Keep coincident faces and STL float round-off out of the interference test.

type Build = Pick<Project, "designs" | "parts">;
/** The bought parts known to have their places in this design. */
export const placedIn = (project: Build, design: string) =>
	project.parts.filter(({ reference }) => reference && !reference.unplaced && designOf(project, reference) === design);
/** The parts that would seem to sit in the one design left once this one leaves, though nobody said which of them they are in. */
export const adriftWithout = ({ designs, parts }: Build, design: string) =>
	new Set(designs.map((link) => link.design)).size === 2 && designs.some((link) => link.design === design)
		? parts.filter(({ reference }) => reference && !reference.unplaced && reference.design === undefined)
		: [];

type Box = Pick<Reference, "x" | "y" | "z" | "width" | "depth" | "height">;
/** For each axis of the design, the axis of the part that lies along it and which way it points. */
type Turn = [axis: number, sign: number][];

const LYING: Record<NonNullable<Place["up"]>, Turn> = {
	top: [
		[0, 1],
		[1, 1],
		[2, 1],
	],
	bottom: [
		[0, 1],
		[1, -1],
		[2, -1],
	],
	front: [
		[0, 1],
		[2, 1],
		[1, -1],
	],
	back: [
		[0, 1],
		[2, -1],
		[1, 1],
	],
	left: [
		[2, 1],
		[1, 1],
		[0, -1],
	],
	right: [
		[2, -1],
		[1, 1],
		[0, 1],
	],
};
export function turnOf({ up = "top", spin }: Pick<Place, "up" | "spin">): Turn {
	let [x, y, z] = LYING[up] as [Turn[0], Turn[0], Turn[0]];
	for (let n: number = spin ?? 0; n > 0; n -= 90) [x, y] = [[y[0], -y[1]], x];
	return [x, y, z];
}
const back = (turn: Turn): Turn => [0, 1, 2].map((axis) => [turn.findIndex(([a]) => a === axis), turn.find(([a]) => a === axis)![1]]);

/** The same box with the whole design turned about its origin: `into` the part's own axes, or with `back` out of them. */
function turned({ x, y, z, width, depth, height }: Box, into: Turn): Box {
	const [at, size] = [
		[x, y, z],
		[width, depth, height],
	];
	const low = [0, 0, 0];
	const long = [0, 0, 0];
	for (const [i, [axis, sign]] of into.entries()) {
		low[axis] = sign > 0 ? at[i]! : -(at[i]! + size[i]!);
		long[axis] = size[i]!;
	}
	return { x: low[0]!, y: low[1]!, z: low[2]!, width: long[0]!, depth: long[1]!, height: long[2]! };
}

export const placesOf = ({ unplaced, x, y, z, up, spin, also = [] }: Reference): Place[] =>
	unplaced ? [] : [{ x, y, z, ...(up && { up }), ...(spin && { spin }) }, ...also];

/**
 * The design of a project that a part's places are in. Undefined when nobody said which of several, or when that one has
 * left the project: such a part is never checked or drawn in another.
 */
export function designOf({ designs }: Pick<Project, "designs">, reference: Reference | undefined): string | undefined {
	if (reference?.design !== undefined) return designs.find(({ design }) => design === reference.design)?.design;
	return new Set(designs.map(({ design }) => design)).size === 1 ? designs[0]!.design : undefined;
}

/** The part at one of its places, in a design turned to the part's own axes, where its sizes hold as they are. */
function seat(part: Reference, place: Place): { turn: Turn; ref: Reference } {
	const turn = turnOf(place);
	const { width, depth, height } = part;
	const { width: w, depth: d, height: h } = turned({ x: 0, y: 0, z: 0, width, depth, height }, back(turn));
	const { x, y, z } = turned({ ...place, width: w, depth: d, height: h }, turn);
	return { turn, ref: { ...part, x, y, z } };
}

/** What a part takes up: its outline, or its rim and then the narrower part below it. */
function solids(ref: Reference): Reference[] {
	const { below } = ref;
	if (!below) return [ref];
	const [dx, dy] = [(ref.width - below.width) / 2, (ref.depth - below.depth) / 2];
	return [
		{ ...ref, z: ref.z + below.height, height: ref.height - below.height },
		{ ...ref, ...below, x: ref.x + dx, y: ref.y + dy, holes: ref.holes.map((hole) => ({ ...hole, x: hole.x - dx, y: hole.y - dy })) },
	];
}

/** Everything a part takes up and needs free at one of its places, each as a shape of its own to draw in the design. */
export function drawn(part: Reference, place: Place) {
	const { turn, ref } = seat(part, place);
	const shape = (box: Reference): Reference => {
		const { x, y, z } = turned(box, back(turn));
		return { ...place, x, y, z, width: box.width, depth: box.depth, height: box.height, holes: box.holes, ...(box.mesh && { mesh: box.mesh }) };
	};
	const access = accessBox(ref);
	return {
		solids: (ref.mesh ? [ref] : solids(ref)).map(shape),
		access: access && shape(access),
		ports: (ref.ports ?? []).map((port) => ({ name: port.name, shape: shape(portBox(ref, port)) })),
	};
}

/** Additional space swept by the plug as it slides straight out of its socket. */
export function accessBox(ref: Reference): Reference | undefined {
	if (!ref.access) return;
	const { face, distance } = ref.access;
	const { x, y, z, width, depth, height } = ref;
	const box = { x, y, z, width, depth, height, holes: [] };
	switch (face) {
		case "left":
			return { ...box, x: x - distance, width: distance };
		case "right":
			return { ...box, x: x + width, width: distance };
		case "front":
			return { ...box, y: y - distance, depth: distance };
		case "back":
			return { ...box, y: y + depth, depth: distance };
		case "bottom":
			return { ...box, z: z - distance, height: distance };
		case "top":
			return { ...box, z: z + height, height: distance };
	}
}

/** How far in front of a port a plug or a finger needs room, in mm. */
const REACH = 10;
/** The room a port needs, from its face outward. */
export function portBox(ref: Reference, { face, across, up, width, height, out }: Port): Reference {
	const flat = face === "top" || face === "bottom";
	const [x, y, z] = [ref.x + across - width / 2, ref.y + (flat ? up : across) - (flat ? height : width) / 2, ref.z + up - height / 2];
	const mouth =
		face === "left" || face === "right"
			? { x: ref.x, y, z, width: ref.width, depth: width, height }
			: flat
				? { x, y, z: ref.z, width, depth: height, height: ref.height }
				: { x, y: ref.y, z, width, depth: ref.depth, height };
	return accessBox({ ...mouth, holes: [], access: { face, distance: out + REACH } })!;
}

// A convex polygon is completely inside a cylindrical bore iff all its vertices are inside.
function inHole(ref: Reference, points: Point[]) {
	return ref.holes.some((hole) => points.every((p) => Math.hypot(p[0] - ref.x - hole.x, p[1] - ref.y - hole.y) <= hole.diameter / 2 + eps));
}

function overlap(a: Reference, b: Reference) {
	const x = Math.max(a.x, b.x),
		y = Math.max(a.y, b.y),
		z = Math.max(a.z, b.z);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const back = Math.min(a.y + a.depth, b.y + b.depth);
	if (right - x <= eps || back - y <= eps || Math.min(a.z + a.height, b.z + b.height) - z <= eps) return false;
	const corners: Point[] = [
		[x, y, z],
		[right, y, z],
		[right, back, z],
		[x, back, z],
	];
	return !inHole(a, corners) && !inHole(b, corners);
}

/** Clip a convex polygon to one side of an axis-aligned plane. */
function clip(points: Point[], axis: number, plane: number, lower: boolean) {
	const out: Point[] = [];
	let a = points[points.length - 1];
	for (const b of points) {
		const keep = lower ? b[axis] >= plane : b[axis] <= plane;
		if (keep !== (lower ? a[axis] >= plane : a[axis] <= plane)) {
			const t = (plane - a[axis]) / (b[axis] - a[axis]);
			out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
		}
		if (keep) out.push(b);
		a = b;
	}
	return out;
}

// Half-open edges count a shared diagonal once, even for a vertical ray through a vertex.
function positive(cross: number, a: Point, b: Point) {
	return cross > 0 || (cross === 0 && (a[1] < b[1] || (a[1] === b[1] && a[0] < b[0])));
}

function crossing(a: Point, b: Point, c: Point, x: number, y: number) {
	const u = (b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x);
	const v = (c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x);
	const w = (a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x);
	const side = positive(u, b, c);
	if (side !== positive(v, c, a) || side !== positive(w, a, b)) return;
	const area = u + v + w;
	if (Math.abs(area) < 1e-14) return;
	return { z: (u * a[2] + v * b[2] + w * c[2]) / area, sign: Math.sign(area) };
}

function triangle(mesh: Float32Array, i: number): [Point, Point, Point] {
	return [
		[mesh[i], mesh[i + 1], mesh[i + 2]],
		[mesh[i + 3], mesh[i + 4], mesh[i + 5]],
		[mesh[i + 6], mesh[i + 7], mesh[i + 8]],
	];
}

function outside(m: Float32Array, i: number, lo: number, hi: number) {
	return (m[i] < lo && m[i + 3] < lo && m[i + 6] < lo) || (m[i] > hi && m[i + 3] > hi && m[i + 6] > hi);
}

function interference(mesh: Float32Array, ref: Reference): Result["status"] {
	if (Math.min(ref.width, ref.depth, ref.height) <= 2 * eps) return "unknown";
	const lo = [ref.x + eps, ref.y + eps, ref.z + eps];
	const hi = [ref.x + ref.width - eps, ref.y + ref.depth - eps, ref.z + ref.height - eps];
	// Surface clipping alone misses a box buried entirely in the print. Probe near a corner
	// (the centre can be in a mounting hole), counting signed crossings for nested shells.
	let above = 0,
		below = 0;
	for (let i = 0; i < mesh.length; i += 9) {
		if (outside(mesh, i, lo[0], hi[0]) || outside(mesh, i + 1, lo[1], hi[1])) continue;
		const tri = triangle(mesh, i);
		const hit = crossing(...tri, lo[0], lo[1]);
		if (hit) {
			if (hit.z > lo[2]) above += hit.sign;
			else below += hit.sign;
		}
		if (outside(mesh, i + 2, lo[2], hi[2])) continue;
		let polygon: Point[] = tri;
		for (let k = 0; k < 3 && polygon.length; k++) polygon = clip(clip(polygon, k, lo[k], true), k, hi[k], false);
		if (polygon.length && !inHole(ref, polygon)) return "warning";
	}
	if (above + below) return "unknown";
	return above ? "warning" : "pass";
}

// Test the projected polygon under the board against the whole circular through-path.
// The centre can be in the face interior even when every edge lies outside the circle.
function blocks(points: Point[], x: number, y: number, radius: number) {
	let a = points[points.length - 1];
	for (const b of points) {
		const dx = b[0] - a[0],
			dy = b[1] - a[1];
		const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
		if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) < radius) return true;
		a = b;
	}
	for (let i = 2; i < points.length; i++) if (crossing(points[0], points[i - 1], points[i], x, y)) return true;
	return false;
}

function holePath(mesh: Float32Array, ref: Reference, hole: Reference["holes"][number]): Result["status"] {
	const x = ref.x + hole.x,
		y = ref.y + hole.y;
	const r = hole.diameter / 2;
	const ring = r + 0.5;
	const probes = [
		[x - ring, y],
		[x + ring, y],
		[x, y - ring],
		[x, y + ring],
	];
	for (let i = 0; i < mesh.length; i += 9) {
		if (outside(mesh, i, x - ring, x + ring) || outside(mesh, i + 1, y - ring, y + ring)) continue;
		const tri = triangle(mesh, i);
		const below = clip(tri, 2, ref.z + eps, false);
		if (!below.length) continue;
		// Circular STL openings have straight chords, so allow up to 0.05 mm radial tessellation error.
		if (blocks(below, x, y, r - Math.min(0.05, r * 0.05))) return "warning";
		for (let j = probes.length - 1; j >= 0; j--) {
			const hit = crossing(...tri, probes[j][0], probes[j][1]);
			if (hit && hit.z <= ref.z + eps) probes.splice(j, 1);
		}
	}
	return probes.length ? "unknown" : "pass";
}

/** What another part takes up, seen along this one's axes. Its holes only count while they still point up. */
function seenFrom(turn: Turn, other: Turn, solid: Reference): Reference {
	const see = (box: Box) => turned(turned(box, back(other)), turn);
	const box = see(solid);
	const holes = solid.holes.flatMap(({ x, y, diameter }) => {
		const bore = see({ ...solid, x: solid.x + x, y: solid.y + y, width: 0, depth: 0 });
		return bore.width || bore.depth ? [] : [{ x: bore.x - box.x, y: bore.y - box.y, diameter }];
	});
	return { ...box, holes };
}

function turnMesh(mesh: Float32Array, turn: Turn) {
	if (turn.every(([axis, sign], i) => axis === i && sign > 0)) return mesh;
	const out = new Float32Array(mesh.length);
	for (let i = 0; i < mesh.length; i += 3) for (let k = 0; k < 3; k++) out[i + turn[k]![0]] = turn[k]![1] * mesh[i + k];
	return out;
}

const list = (numbers: number[]) => (numbers.length > 1 ? numbers.slice(0, -1).join(", ") + " and " : "") + numbers.at(-1);

/** Inspect the saved, uncentred STL against the parts that sit in this design. Reference solids are never added to its triangles. */
export function checkAssembly(stl: Uint8Array, parts: PurchasedPart[]): Result[] {
	const placed = parts.flatMap((part) =>
		part.reference ? placesOf(part.reference).map((place, i, all) => ({ part, number: i + 1, of: all.length, ...seat(part.reference!, place) })) : [],
	);
	const results: Result[] = [];
	if (!placed.length) return [];
	const seated = [...new Set(placed.map(({ part }) => part))];
	let mesh: Float32Array;
	try {
		mesh = stlCorners(stl);
		if (!mesh.every(Number.isFinite)) throw new Error("Invalid vertices");
	} catch {
		return seated.map((part) => ({ part: part.id, status: "unknown", detail: "Couldn’t read the model, so nothing was checked." }));
	}
	// Bound work for projects with many holes and high-resolution meshes.
	let budget = 30_000_000;
	const available = () => (budget -= mesh.length / 9) >= 0;
	// Large meshes are copied to be turned, so only the last one is kept.
	let kept = { key: "", mesh };
	const along = (turn: Turn) => {
		const key = turn.join();
		if (kept.key !== key) kept = { key, mesh: turnMesh(mesh, turn) };
		return kept.mesh;
	};
	for (const part of seated) {
		const found = new Map<string, { status: Result["status"]; detail: string; numbers: number[] }>();
		const places = placed.filter((one) => one.part === part);
		for (const one of places) {
			const { ref, turn, number } = one;
			const print = along(turn);
			const say = (status: Result["status"], detail: string) => {
				const same = found.get(detail);
				if (same) same.numbers.push(number);
				else found.set(detail, { status, detail, numbers: [number] });
			};
			/** `space` is what has to stay free. Without it, the part itself is checked. */
			function check(boxes: Reference[], space?: string) {
				const other = placed.find((p) => p !== one && solids(p.ref).some((solid) => boxes.some((box) => overlap(box, seenFrom(turn, p.turn, solid)))));
				const states = other ? [] : boxes.map((box) => (available() ? interference(print, box) : "unknown"));
				const status = other || states.includes("warning") ? "warning" : states.includes("unknown") ? "unknown" : "pass";
				const what = other ? other.part.name + (other.of > 1 ? ` ${other.number}` : "") : "the print";
				if (status === "warning") say(status, space ? `${space} is blocked by ${what}.` : `Runs into ${what}.`);
				else if (status === "pass") say(status, space ? `${space} is free.` : "Enough room.");
				else say(status, `${space ?? "The part"} couldn’t be checked fully.`);
			}
			check(solids(ref));
			const access = accessBox(ref);
			if (access) check([access], "The space to unplug");
			for (const port of ref.ports ?? []) check([portBox(ref, port)], `The space in front of ${port.name}`);
			if (!ref.holes.length) continue;
			// A part with a rim is screwed down through the rim.
			const [rim] = solids(ref);
			const paths = ref.holes.map((h) => (available() ? holePath(print, rim!, h) : "unknown"));
			const blocked = paths.indexOf("warning"),
				missing = paths.indexOf("unknown");
			say(
				blocked >= 0 ? "warning" : missing >= 0 ? "unknown" : "pass",
				blocked >= 0
					? `Hole ${blocked + 1} is blocked under the part.`
					: missing >= 0
						? `No opening found under hole ${missing + 1}.`
						: "The holes are clear under the part, to within 0.05 mm.",
			);
		}
		for (const { status, detail, numbers } of found.values()) {
			const which = places.length === 1 ? "" : numbers.length === places.length ? `All ${numbers.length}: ` : `No. ${list(numbers)}: `;
			results.push({ part: part.id, status, detail: which + detail });
		}
		if (places.length < part.quantity)
			results.push({ part: part.id, status: "unknown", detail: `${places.length} of ${part.quantity} placed. The others aren’t checked.` });
	}
	return results;
}
