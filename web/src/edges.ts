/**
 * The lines where a mesh's faces meet at more than `angle` degrees, and its open edges: what three's EdgesGeometry draws.
 * That one keys every corner by a string, which took most of the time of showing a changed design.
 */
export function edgeLines(corners: Float32Array, angle: number): Float32Array {
	const count = corners.length / 9;
	const limit = Math.cos((angle * Math.PI) / 180);
	// Corners within 0.1 µm are one point, as in EdgesGeometry. Each gets a number from a hash table of its rounded coordinates.
	const rounded = new Int32Array(corners.length);
	for (let n = 0; n < corners.length; n++) rounded[n] = Math.round(corners[n]! * 1e4);
	let size = 1;
	while (size < count * 6) size *= 2;
	const slots = new Int32Array(size).fill(-1);
	const points = new Int32Array(count * 3);
	let next = 0;
	for (let corner = 0; corner < count * 3; corner++) {
		const [x, y, z] = [rounded[corner * 3]!, rounded[corner * 3 + 1]!, rounded[corner * 3 + 2]!];
		let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
		for (;;) {
			const first = slots[slot]!;
			if (first === -1) {
				slots[slot] = corner;
				points[corner] = next++;
				break;
			}
			if (rounded[first * 3] === x && rounded[first * 3 + 1] === y && rounded[first * 3 + 2] === z) {
				points[corner] = points[first]!;
				break;
			}
			slot = (slot + 1) & (size - 1);
		}
	}
	const normals = new Float32Array(count * 3);
	const lines: number[] = [];
	const line = (from: number, to: number) =>
		lines.push(corners[from * 3]!, corners[from * 3 + 1]!, corners[from * 3 + 2]!, corners[to * 3]!, corners[to * 3 + 1]!, corners[to * 3 + 2]!);
	/** Each edge seen once so far, by its two points, with the corner it starts at in the face that has it. */
	const open = new Map<number, number>();
	for (let face = 0; face < count; face++) {
		const [a, b, c] = [points[face * 3]!, points[face * 3 + 1]!, points[face * 3 + 2]!];
		if (a === b || b === c || c === a) continue;
		const at = face * 9;
		const [ux, uy, uz] = [corners[at + 3]! - corners[at]!, corners[at + 4]! - corners[at + 1]!, corners[at + 5]! - corners[at + 2]!];
		const [vx, vy, vz] = [corners[at + 6]! - corners[at]!, corners[at + 7]! - corners[at + 1]!, corners[at + 8]! - corners[at + 2]!];
		const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
		const length = Math.hypot(nx, ny, nz) || 1;
		normals.set([nx / length, ny / length, nz / length], face * 3);
		for (let side = 0; side < 3; side++) {
			const from = face * 3 + side;
			const to = face * 3 + ((side + 1) % 3);
			const [p, q] = [points[from]!, points[to]!];
			const key = p < q ? p * next + q : q * next + p;
			const other = open.get(key);
			if (other === undefined) {
				open.set(key, from);
				continue;
			}
			open.delete(key);
			const o = Math.floor(other / 3) * 3;
			if (normals[o]! * normals[face * 3]! + normals[o + 1]! * normals[face * 3 + 1]! + normals[o + 2]! * normals[face * 3 + 2]! <= limit) line(from, to);
		}
	}
	for (const from of open.values()) line(from, Math.floor(from / 3) * 3 + (((from % 3) + 1) % 3));
	return new Float32Array(lines);
}
