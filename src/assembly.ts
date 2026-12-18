import type { PurchasedPart, Reference } from "./api.ts";
import { stlCorners } from "./project.ts";

type Point = [number, number, number];
type Result = { part: string; status: "pass" | "warning" | "unknown"; detail: string };
const eps = 0.0001; // mm. Keep coincident faces and STL float round-off out of the interference test.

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

/** Inspect the saved, uncentred STL. Reference solids are never added to its triangles. */
export function checkAssembly(stl: Uint8Array, parts: PurchasedPart[]): Result[] {
	const placed = parts.flatMap((part) => (part.reference ? [{ part, ref: part.reference }] : []));
	const results: Result[] = [];
	if (!placed.length) return [];
	let mesh: Float32Array;
	try {
		mesh = stlCorners(stl);
		if (!mesh.every(Number.isFinite)) throw new Error("Invalid vertices");
	} catch {
		return placed.map(({ part }) => ({ part: part.id, status: "unknown", detail: "Could not read the print mesh." }));
	}
	// Bound work for projects with many holes and high-resolution meshes.
	let budget = 30_000_000;
	const available = () => (budget -= mesh.length / 9) >= 0;
	for (const { part, ref } of placed) {
		function check(box: Reference, name: string) {
			const other = placed.find((p) => p.part !== part && overlap(box, p.ref));
			const status = other ? "warning" : available() ? interference(mesh, box) : "unknown";
			const detail = other
				? `${name} overlaps ${other.part.name}.`
				: status === "warning"
					? `${name} intersects the print.`
					: status === "pass"
						? `${name} is clear.`
						: `${name} could not be fully checked.`;
			results.push({ part: part.id, status, detail });
		}
		check(ref, "Component");
		const access = accessBox(ref);
		if (access) check(access, "Insertion path");
		if (!ref.holes.length) continue;
		const paths = ref.holes.map((h) => (available() ? holePath(mesh, ref, h) : "unknown"));
		const blocked = paths.indexOf("warning"),
			missing = paths.indexOf("unknown");
		const status = blocked >= 0 ? "warning" : missing >= 0 ? "unknown" : "pass";
		const detail =
			blocked >= 0
				? `Hole ${blocked + 1} is obstructed below the component.`
				: missing >= 0
					? `Could not confirm a matching opening below hole ${missing + 1}.`
					: "Vertical hole paths clear below the component (up to 0.05 mm radial allowance).";
		results.push({ part: part.id, status, detail });
	}
	return results;
}
