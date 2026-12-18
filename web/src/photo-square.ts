import { type Point, squarePlane } from "./photo-scale.ts";

// Suggest a bright paper square only when there is a single plausible candidate.
// Use a small image for connected components, then refine on the original by hand.
export function findSquare(image: HTMLImageElement): Point[] | undefined {
	const canvas = document.createElement("canvas");
	const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
	const w = (canvas.width = Math.round(image.naturalWidth * scale));
	const h = (canvas.height = Math.round(image.naturalHeight * scale));
	const ctx = canvas.getContext("2d")!;
	ctx.drawImage(image, 0, 0, w, h);
	const { data } = ctx.getImageData(0, 0, w, h);
	const paper = new Uint8Array(w * h);
	for (let i = 0; i < paper.length; i++) {
		const r = data[4 * i]!,
			g = data[4 * i + 1]!,
			b = data[4 * i + 2]!;
		const low = Math.min(r, g, b);
		if (low >= 180 && Math.max(r, g, b) - low <= 35) paper[i] = 1;
	}
	const queue = new Int32Array(w * h);
	let candidate: Point[] | undefined;
	for (let start = 0; start < paper.length; start++) {
		if (!paper[start]) continue;
		let count = 1,
			border = false;
		queue[0] = start;
		paper[start] = 0;
		for (let i = 0; i < count; i++) {
			const p = queue[i]!;
			if (p < w || p >= w * (h - 1) || p % w === 0 || p % w === w - 1) border = true;
			for (const q of [p - w, p + w, p - 1, p + 1]) {
				if (!paper[q]) continue;
				paper[q] = 0;
				queue[count++] = q;
			}
		}
		if (border || count < Math.max(w, h) ** 2 * 0.01) continue;

		// Opposite corners span a diagonal. The other pair are farthest on each side.
		function farthest(score: (x: number, y: number) => number) {
			let best = -Infinity,
				point = { x: 0, y: 0 };
			for (let i = 0; i < count; i++) {
				const p = queue[i]!,
					x = (p % w) + 0.5,
					y = Math.floor(p / w) + 0.5;
				const value = score(x, y);
				if (value > best) {
					point = { x, y };
					best = value;
				}
			}
			return point;
		}
		const a = farthest((x, y) => (x - (start % w)) ** 2 + (y - Math.floor(start / w)) ** 2);
		const c = farthest((x, y) => (x - a.x) ** 2 + (y - a.y) ** 2);
		const area = (x: number, y: number) => (x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x);
		const b = farthest(area),
			d = farthest((x, y) => -area(x, y));
		const corners = [a, b, c, d];
		const sides = corners.map((p, i) => Math.hypot(p.x - corners[(i + 1) % 4]!.x, p.y - corners[(i + 1) % 4]!.y));
		if (Math.min(...sides) < 0.8 * Math.max(...sides) || !squarePlane(corners)) continue;
		const coverage = (2 * count) / (area(b.x, b.y) - area(d.x, d.y));
		if (coverage < 0.92 || coverage > 1.08) continue;
		if (candidate) return;
		candidate = corners.map(({ x, y }) => ({ x: x / w, y: y / h }));
	}
	return candidate;
}
