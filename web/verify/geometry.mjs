// Independent of the renderer and CAD kernel. Read the actual binary STL sent to the user.
export function checkMesh(bytes, span = 30, hole = false) {
	const mesh = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const triangles = mesh.getUint32(80, true);
	if (!triangles || 84 + 50 * triangles !== bytes.length) throw Error("Empty or truncated binary STL");
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	let sixVolume = 0;
	for (let i = 0; i < triangles; i++) {
		const vertex = (offset) =>
			min.map((_, axis) => {
				const n = mesh.getFloat32(96 + i * 50 + offset + axis * 4, true);
				if (!Number.isFinite(n)) throw Error("Non-finite STL coordinate");
				min[axis] = Math.min(min[axis], n);
				max[axis] = Math.max(max[axis], n);
				return n;
			});
		const [a, b, c] = vertex(0),
			[d, e, f] = vertex(12),
			[g, h, j] = vertex(24);
		sixVolume += a * (e * j - f * h) + b * (f * g - d * j) + c * (d * h - e * g);
	}
	const size = max.map((n, i) => n - min[i]);
	const volume = sixVolume / 6;
	const expected = span * 20 * 10 - (hole ? Math.PI * 3 ** 2 * 10 : 0);
	if (size.some((n, i) => Math.abs(n - [span, 20, 10][i]) > 0.01)) throw Error("Wrong dimensions in mm: " + size);
	if (Math.abs(volume - expected) > expected * 0.001) throw Error("Expected " + expected + " mm³, got " + volume);
	return { size, volume, triangles };
}
