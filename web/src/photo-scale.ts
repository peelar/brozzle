export type Point = { x: number; y: number };

/**
 * Rectify a plane from the four corners of a square, in perimeter order.
 * Use AB and AD as a local basis. The last two scale factors put C at (1, 1)
 * while preserving straight lines. Distances in this plane are in square sides.
 */
export function squarePlane([a, b, c, d]: Point[]) {
	const x = b.x - a.x,
		y = b.y - a.y;
	const i = d.x - a.x,
		j = d.y - a.y;
	const det = x * j - y * i;
	if (Math.abs(det) <= 0.25 * Math.hypot(x, y) * Math.hypot(i, j)) return;
	const coordinates = (p: Point) => ({
		u: ((p.x - a.x) * j - (p.y - a.y) * i) / det,
		v: ((p.y - a.y) * x - (p.x - a.x) * y) / det,
	});
	const { u, v } = coordinates(c);
	// Crossed, concave or very foreshortened references amplify small tap errors.
	if (u < 0.25 || v < 0.25 || u + v < 1.25 || u > 4 || v > 4) return;
	const m = (u + v - 1) / u;
	const n = (u + v - 1) / v;
	return (p: Point) => {
		const { u, v } = coordinates(p);
		const depth = 1 + (m - 1) * u + (n - 1) * v;
		if (depth < 0.2) return;
		return { x: (u * m) / depth, y: (v * n) / depth };
	};
}
