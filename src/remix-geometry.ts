import { Refused } from "./portable.ts";
import { stlCorners } from "./project.ts";
import type { Hole, MeshReport } from "./remix-types.ts";

type Point = [number, number, number];
type Face = [number, number, number];
const diff = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normal = (a: Point, b: Point, c: Point) => cross(diff(b, a), diff(c, a));
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const round = (n: number) => Number(n.toFixed(4));
const xy = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Fit a circle through three well-separated vertices, then test every vertex. Reject coarse
// polygons and inward steps rather than interpreting a hex nut pocket or counterbore as a hole.
function bore(points: Point[]): Hole | undefined {
	const a = points[0];
	const b = points.reduce((best, p) => (xy(a, p) > xy(a, best) ? p : best));
	const span = (p: Point) => Math.abs(normal(a, b, p)[2]);
	const c = points.reduce((best, p) => (span(p) > span(best) ? p : best));
	const [bx, by] = diff(b, a),
		[cx, cy] = diff(c, a);
	const d = 2 * (bx * cy - by * cx);
	if (Math.abs(d) < 1e-8) return;
	const u = bx * bx + by * by,
		v = cx * cx + cy * cy;
	const x = a[0] + (u * cy - v * by) / d,
		y = a[1] + (v * bx - u * cx) / d;
	const r = Math.hypot(a[0] - x, a[1] - y);
	if (r < 0.1 || points.some((p) => Math.abs(Math.hypot(p[0] - x, p[1] - y) - r) > 0.0005)) return;
	return { x: round(x), y: round(y), diameter: round(r * 2) };
}

/** Recognise the entire solid, never just the selected rim. A rebuild must not discard a feature. */
function plate(points: Point[], faces: Face[], low: Point, high: Point): Hole[] | undefined {
	const walls = new Map<number, number[]>();
	for (const [i, j, k] of faces) {
		const a = points[i],
			b = points[j],
			c = points[k];
		// Coplanar outer faces may have any triangulation, but must face outwards.
		const axis = a.findIndex((v, n) => v === b[n] && v === c[n] && (v === low[n] || v === high[n]));
		if (axis !== -1) {
			if (normal(a, b, c)[axis] > 0 !== (a[axis] === high[axis])) return;
			continue;
		}
		for (const id of [i, j, k]) {
			if (!walls.has(id)) walls.set(id, []);
			walls.get(id)!.push(i, j, k);
		}
	}
	const holes: Hole[] = [];
	while (walls.size) {
		if (holes.length >= 32) return;
		const ids = new Set<number>([walls.keys().next().value!]);
		for (const id of ids) for (const neighbor of walls.get(id)!) ids.add(neighbor);
		const vertices = Array.from(ids, (i) => points[i]);
		const hole = bore(vertices);
		if (!hole || !vertices.some((p) => p[2] === low[2]) || !vertices.some((p) => p[2] === high[2])) return;
		const { x, y, diameter } = hole;
		const r = diameter / 2;
		if (Math.min(x - low[0], high[0] - x, y - low[1], high[1] - y) <= r) return;
		if (holes.some((h) => Math.hypot(x - h.x, y - h.y) <= r + h.diameter / 2)) return;
		// A chord may cut at most 0.05 mm into the reconstructed circular wall.
		const maxChord = 2 * Math.sqrt(r * r - (r - Math.min(0.05, r * 0.02)) ** 2) + 0.001;
		for (const id of ids) {
			const edges = walls.get(id)!;
			for (let n = 0; n < edges.length; n += 3) {
				const a = points[edges[n]],
					b = points[edges[n + 1]],
					c = points[edges[n + 2]];
				if (xy(points[id], a) > maxChord || xy(points[id], b) > maxChord || xy(points[id], c) > maxChord) return;
				if (dot(normal(a, b, c), [x - a[0], y - a[1], 0]) <= 0) return;
			}
			walls.delete(id);
		}
		holes.push(hole);
	}
	return holes.sort((a, b) => a.x - b.x || a.y - b.y);
}

// Binary STL repeats its vertices per triangle. Index identical coordinates exactly. Snapping
// nearby points to a grid can silently close an intentional clearance, so never guess a tolerance.
export function analyse(stl: Uint8Array, scale?: number) {
	if (stl.length < 134 || stl.length > 8 * 1024 * 1024 || stl.length !== 84 + 50 * new DataView(stl.buffer, stl.byteOffset).getUint32(80, true))
		throw new Refused("Choose a binary STL up to 8 MB with at least one triangle.");
	const vertices = stlCorners(stl);
	const points: Point[] = [],
		faces: Face[] = [];
	const ids = new Map<string, number>();
	const seen = new Set<string>();
	const low: Point = [Infinity, Infinity, Infinity],
		high: Point = [-Infinity, -Infinity, -Infinity];
	let degenerate = 0,
		duplicates = 0,
		flipped = 0,
		openEdges = 0,
		nonManifold = 0;
	const vertex = (i: number) => {
		const point: Point = [vertices[i], vertices[i + 1], vertices[i + 2]];
		if (!point.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000)) throw new Refused("Invalid or out-of-range STL coordinates.");
		const key = point.join(",");
		const id = ids.get(key);
		if (id !== undefined) return id;
		ids.set(key, points.length);
		return points.push(point) - 1;
	};
	for (let n = 0; n < vertices.length; n += 9) {
		const face: Face = [vertex(n), vertex(n + 3), vertex(n + 6)];
		const [a, b, c] = face;
		if (Math.hypot(...normal(points[a], points[b], points[c])) === 0) {
			degenerate++;
			continue;
		}
		const key = [...face].sort((a, b) => a - b).join(",");
		if (seen.has(key)) {
			duplicates++;
			continue;
		}
		seen.add(key);
		faces.push(face);
		for (const id of face)
			for (let k = 0; k < 3; k++) {
				low[k] = Math.min(points[id][k], low[k]);
				high[k] = Math.max(points[id][k], high[k]);
			}
	}
	if (!faces.length) throw new Refused("No usable faces in this STL.");
	ids.clear();
	seen.clear();

	// Pair half-edges and propagate their relative winding around each shell.
	const edges = new Map<number, number>();
	const mates = new Int32Array(3 * faces.length).fill(-1);
	for (let i = 0; i < faces.length; i++) {
		for (let j = 0; j < 3; j++) {
			const a = faces[i][j],
				b = faces[i][(j + 1) % 3];
			const key = Math.min(a, b) * points.length + Math.max(a, b);
			const other = edges.get(key);
			const edge = i * 3 + j;
			if (other === undefined) {
				edges.set(key, edge);
				openEdges++;
			} else if (other >= 0) {
				mates[other] = edge;
				mates[edge] = other;
				edges.set(key, -1);
				openEdges--;
			} else if (other === -1) {
				nonManifold++;
				edges.set(key, -2);
			}
		}
	}
	const winding = new Int8Array(faces.length);
	let components = 0,
		volume = 0;
	if (!openEdges && !nonManifold)
		for (let seed = 0; seed < faces.length; seed++) {
			if (winding[seed]) continue;
			components++;
			winding[seed] = 1;
			const todo = [seed];
			while (todo.length) {
				const i = todo.pop()!;
				const [a, b, c] = faces[i];
				volume += winding[i] * dot(diff(points[a], low), normal(points[a], points[b], points[c]));
				for (let j = 0; j < 3; j++) {
					const mate = mates[i * 3 + j];
					const k = Math.floor(mate / 3);
					const direction = (faces[i][j] === faces[k][mate % 3] ? -1 : 1) * winding[i];
					if (!winding[k]) {
						winding[k] = direction;
						todo.push(k);
					} else if (winding[k] !== direction) throw new Refused("This surface has no consistent inside and outside.");
				}
			}
		}
	// Reversing arbitrary nested shells could fill a cavity. Restrict repairs to one closed shell.
	if (components === 1)
		for (let i = 0; i < faces.length; i++) {
			if (winding[i] * volume >= 0) continue;
			const face = faces[i];
			[face[1], face[2]] = [face[2], face[1]];
			flipped++;
		}
	const closed = components === 1 && Math.abs(volume) > 1e-10;
	const holes = closed ? plate(points, faces, low, high) : undefined;
	const size = diff(high, low);
	const report: MeshReport = {
		triangles: vertices.length / 9,
		closed,
		size: size.map(round) as Point,
		duplicates,
		degenerate,
		flipped,
		openEdges,
		nonManifold,
		canRepair: closed && duplicates + degenerate + flipped > 0,
		holes: holes ?? [],
		...(holes && { plate: { x: low[0], y: low[1], width: size[0], depth: size[1], thickness: size[2] } }),
	};
	if (scale === undefined) return { report, z: low[2] };
	if (!closed) throw new Refused("Choose one closed, connected shell. Open edges and non-manifold surfaces need manual repair.");
	if (scale !== 1 && report.canRepair) throw new Refused("Repair the mesh before scaling.");
	if (scale === 1 && !report.canRepair) throw new Refused("No duplicate, degenerate or reversed faces to repair.");
	const bytes = Buffer.alloc(84 + faces.length * 50);
	bytes.writeUInt32LE(faces.length, 80);
	for (let i = 0; i < faces.length; i++) {
		const [a, b, c] = faces[i].map((index) => points[index].map((v, k) => Math.fround(low[k] + (v - low[k]) * scale)) as Point);
		const n = normal(a, b, c);
		const length = Math.hypot(...n);
		if (!length) throw new Refused("Scaling would collapse a face.");
		for (const [j, value] of [...n.map((v) => v / length), ...a, ...b, ...c].entries()) bytes.writeFloatLE(value, 84 + 50 * i + 4 * j);
	}
	return { report, z: low[2], bytes };
}
