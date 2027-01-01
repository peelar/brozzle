// Geometry for grading a design from its STL alone. It shares no code with the checks an agent sees in Brozzle, so neither side is graded by its own ruler.
export type Point = [number, number, number];
export type Move = { to: (p: Point) => Point; back: (p: Point) => Point };
export type Solid = ReturnType<typeof createSolid>;

/** Nine numbers a triangle, from a binary or a text STL. */
export function readStl(file: Buffer): Float32Array {
	const count = file.length >= 84 ? file.readUInt32LE(80) : 0;
	if (count && file.length === 84 + count * 50) {
		const corners = new Float32Array(count * 9);
		for (let n = 0; n < count; n++) for (let k = 0; k < 9; k++) corners[n * 9 + k] = file.readFloatLE(84 + n * 50 + 12 + k * 4);
		return corners;
	}
	const numbers = [...file.toString("latin1").matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap(([, x, y, z]) => [Number(x), Number(y), Number(z)]);
	if (!numbers.length || numbers.length % 9 || !numbers.every(Number.isFinite)) throw new Error("The file is not a readable STL.");
	return new Float32Array(numbers);
}

const key = (corners: Float32Array, at: number) => [0, 1, 2].map((k) => Math.round(corners[at + k]! * 1e4)).join();
const pointAt = (corners: Float32Array, at: number): Point => [corners[at]!, corners[at + 1]!, corners[at + 2]!];

export function createSolid(corners: Float32Array) {
	const min: Point = [Infinity, Infinity, Infinity];
	const max: Point = [-Infinity, -Infinity, -Infinity];
	for (let n = 0; n < corners.length; n++) {
		min[n % 3] = Math.min(min[n % 3]!, corners[n]!);
		max[n % 3] = Math.max(max[n % 3]!, corners[n]!);
	}
	const size = max.map((high, k) => high - min[k]!) as Point;
	// A finer mesh gets more columns, so that each holds a few triangles.
	const cells = Math.min(512, Math.max(48, Math.ceil(Math.sqrt(corners.length / 9))));
	const wide = Math.max(size[0], size[1], 1e-6) / cells;
	const column = (x: number, y: number) => Math.floor((x - min[0]) / wide) + Math.floor((y - min[1]) / wide) * (cells + 1);
	const columns = new Map<number, number[]>();
	let volume = 0;
	for (let at = 0; at < corners.length; at += 9) {
		const [a, b, c] = [pointAt(corners, at), pointAt(corners, at + 3), pointAt(corners, at + 6)];
		volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
		const low = [0, 1].map((k) => Math.floor((Math.min(a[k]!, b[k]!, c[k]!) - min[k]!) / wide));
		const high = [0, 1].map((k) => Math.floor((Math.max(a[k]!, b[k]!, c[k]!) - min[k]!) / wide));
		for (let i = low[0]!; i <= high[0]!; i++)
			for (let j = low[1]!; j <= high[1]!; j++) {
				const id = i + j * (cells + 1);
				const list = columns.get(id);
				if (list) list.push(at);
				else columns.set(id, [at]);
			}
	}
	/** Counts the surfaces above a point by the way they face, so that bodies which overlap are one solid. */
	function has([px, py, pz]: Point): boolean {
		if (px < min[0] || px > max[0] || py < min[1] || py > max[1] || pz < min[2] || pz > max[2]) return false;
		// Off the vertices and edges, which would count twice.
		const x = px + 0.000137;
		const y = py + 0.000091;
		let winding = 0;
		for (const at of columns.get(column(x, y)) ?? []) {
			const ax = corners[at]! - x;
			const ay = corners[at + 1]! - y;
			const bx = corners[at + 3]! - x;
			const by = corners[at + 4]! - y;
			const cx = corners[at + 6]! - x;
			const cy = corners[at + 7]! - y;
			const u = bx * cy - by * cx;
			const v = cx * ay - cy * ax;
			const w = ax * by - ay * bx;
			if (!((u > 0 && v > 0 && w > 0) || (u < 0 && v < 0 && w < 0))) continue;
			const z = (u * corners[at + 2]! + v * corners[at + 5]! + w * corners[at + 8]!) / (u + v + w);
			if (z > pz) winding += u > 0 ? 1 : -1;
		}
		return winding !== 0;
	}
	return { corners, min, max, size, volume: Math.abs(volume), has };
}

/** Every edge has a neighbor that runs the other way. */
export function isClosed(corners: Float32Array): boolean {
	const edges = new Map<string, number>();
	for (let at = 0; at < corners.length; at += 9) {
		const ids = [key(corners, at), key(corners, at + 3), key(corners, at + 6)];
		for (let k = 0; k < 3; k++) {
			const [from, to] = [ids[k]!, ids[(k + 1) % 3]!];
			if (from === to) continue;
			const edge = from < to ? `${from}|${to}` : `${to}|${from}`;
			edges.set(edge, (edges.get(edge) ?? 0) + (from < to ? 1 : -1));
		}
	}
	return [...edges.values()].every((sum) => sum === 0);
}

/** Points all over the surface, moved `depth` mm into the solid, or out of it when negative. */
export function surface({ corners }: Pick<Solid, "corners">, depth: number, step = 1): Point[] {
	const points: Point[] = [];
	// A finely meshed part needs no more points than a coarse one: one for each place and direction.
	const seen = new Set<string>();
	for (let at = 0; at < corners.length; at += 9) {
		const [a, b, c] = [pointAt(corners, at), pointAt(corners, at + 3), pointAt(corners, at + 6)];
		const u = b.map((value, k) => value - a[k]!) as Point;
		const v = c.map((value, k) => value - a[k]!) as Point;
		const normal: Point = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
		const length = Math.hypot(...normal);
		if (length < 1e-9) continue;
		const parts = Math.max(1, Math.ceil(Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(...u.map((value, k) => value - v[k]!))) / step));
		for (let i = 0; i < parts; i++)
			for (let j = 0; j < parts - i; j++) {
				const [s, t] = [(i + 1 / 3) / parts, (j + 1 / 3) / parts];
				const point = a.map((value, k) => value + s * u[k]! + t * v[k]! - (depth * normal[k]!) / length) as Point;
				const place = [...point.map((value) => Math.round((value * 2) / step)), ...normal.map((value) => Math.round((value * 3) / length))].join();
				if (seen.has(place)) continue;
				seen.add(place);
				points.push(point);
			}
	}
	return points;
}

/** The loose pieces of a file: shells that touch or overlap are one. */
export function piecesOf(corners: Float32Array): Solid[] {
	const count = corners.length / 9;
	const parent = Array.from({ length: count }, (_, n) => n);
	const root = (n: number): number => {
		while (parent[n] !== n) n = parent[n] = parent[parent[n]!]!;
		return n;
	};
	const owner = new Map<string, number>();
	for (let n = 0; n < count; n++)
		for (let k = 0; k < 3; k++) {
			const id = key(corners, n * 9 + k * 3);
			const other = owner.get(id);
			if (other === undefined) owner.set(id, n);
			else parent[root(n)] = root(other);
		}
	const shells = [...Map.groupBy(parent.keys(), root).values()].map((faces) => {
		const own = new Float32Array(faces.length * 9);
		for (const [n, face] of faces.entries()) own.set(corners.subarray(face * 9, face * 9 + 9), n * 9);
		return createSolid(own);
	});
	const groups: Solid[][] = [];
	for (const shell of shells) {
		const near = groups.filter((group) => group.some((other) => touches(shell, other)));
		for (const group of near) groups.splice(groups.indexOf(group), 1);
		groups.push([shell, ...near.flat()]);
	}
	return groups.map((group) => {
		const all = new Float32Array(group.reduce((sum, shell) => sum + shell.corners.length, 0));
		group.reduce((at, shell) => (all.set(shell.corners, at), at + shell.corners.length), 0);
		return createSolid(all);
	});
}
function touches(a: Solid, b: Solid): boolean {
	if ([0, 1, 2].some((k) => a.min[k]! > b.max[k]! + 0.02 || b.min[k]! > a.max[k]! + 0.02)) return false;
	return surface(a, -0.01).some(b.has) || surface(b, -0.01).some(a.has);
}

export const shift = (x: number, y: number, z: number): Move => ({
	to: (p) => [p[0] + x, p[1] + y, p[2] + z],
	back: (p) => [p[0] - x, p[1] - y, p[2] - z],
});
/** About a line along X. */
export function turnX(degrees: number, y: number, z: number): Move {
	const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
	return {
		to: (p) => [p[0], y + (p[1] - y) * cos - (p[2] - z) * sin, z + (p[1] - y) * sin + (p[2] - z) * cos],
		back: (p) => [p[0], y + (p[1] - y) * cos + (p[2] - z) * sin, z - (p[1] - y) * sin + (p[2] - z) * cos],
	};
}
/** Whether two parts run into each other by more than `depth` mm once the first has moved. Prepared once, since a motion asks many times. */
export function collider(moving: Solid, fixed: Solid, depth = 0.03) {
	const [own, others] = [surface(moving, depth), surface(fixed, depth)];
	return ({ to, back }: Move) => own.some((p) => fixed.has(to(p))) || others.some((p) => moving.has(back(p)));
}

/** A box of points, for something that has to fit in the part. `step` is their distance. */
export function block(size: Point, step = 2): Point[] {
	const [xs, ys, zs] = size.map((length) => {
		const count = Math.max(1, Math.ceil(length / step));
		return Array.from({ length: count + 1 }, (_, n) => -length / 2 + (n * length) / count);
	}) as [number[], number[], number[]];
	return xs.flatMap((x) => ys.flatMap((y) => zs.map((z): Point => [x, y, z])));
}
/** Points on circles of this radius about a line along an axis, from one place on it to another. */
export function ring(axis: "y" | "z", [u, v]: [number, number], radius: number, from: number, to: number, step = 0.5): Point[] {
	const count = Math.max(1, Math.ceil((to - from) / step));
	return Array.from({ length: count + 1 }, (_, n) => from + (n * (to - from)) / count).flatMap((w) =>
		Array.from({ length: 36 }, (_, n): Point => {
			const [a, b] = [u + radius * Math.cos((n * Math.PI) / 18), v + radius * Math.sin((n * Math.PI) / 18)];
			return axis === "z" ? [a, b, w] : [a, w, b];
		}),
	);
}

const CELL = 0.8;
const LAYER = 0.6;
/** How far a flat ceiling may stick out, and how wide a gap it may cross between two walls, in mm. */
const REACH = 4;
const BRIDGE = 40;
/** What is wrong with printing the part as it stands, without supports. */
export function unprintable(part: Solid): string | undefined {
	const [nx, ny] = [Math.ceil(part.size[0] / CELL) + 1, Math.ceil(part.size[1] / CELL) + 1];
	let below: Uint8Array | undefined;
	for (let z = part.min[2] + 0.2; z < part.max[2]; z += LAYER) {
		const layer = new Uint8Array(nx * ny);
		for (let i = 0; i < nx; i++)
			for (let j = 0; j < ny; j++) layer[i + j * nx] = Number(part.has([part.min[0] + (i + 0.5) * CELL, part.min[1] + (j + 0.5) * CELL, z]));
		if (below) {
			const held = below;
			const distance = new Float32Array(nx * ny).fill(Infinity);
			let front = [...layer.keys()].filter((n) => layer[n] && held[n]);
			for (const n of front) distance[n] = 0;
			for (let away = CELL; front.length; away += CELL) {
				const next: number[] = [];
				for (const n of front)
					for (const to of [n - 1, n + 1, n - nx, n + nx])
						if (layer[to] && distance[to] === Infinity) {
							distance[to] = away;
							next.push(to);
						}
				front = next;
			}
			const height = (z - part.min[2]).toFixed(1);
			for (const [n, away] of distance.entries()) {
				if (!layer[n] || away <= REACH) continue;
				if (away === Infinity) return `something starts in the air at ${height} mm`;
				const end = (step: number) => {
					let to = n;
					// An end may also lean on the side of what holds it.
					while (layer[to] && distance[to]! > 2 * CELL) to += step;
					return layer[to] ? Math.abs(to - n) / Math.abs(step) : Infinity;
				};
				if (![1, nx, nx + 1, nx - 1].some((step) => (end(step) + end(-step)) * CELL <= BRIDGE))
					return `a ceiling at ${height} mm sticks out ${away.toFixed(0)} mm`;
			}
		}
		below = layer;
	}
}
