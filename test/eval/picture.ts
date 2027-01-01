// Draws a part without a browser or a CAD program, so both sides get the same picture.
import { crc32, deflateSync } from "node:zlib";
import type { Solid } from "./solid.ts";

const [WIDTH, HEIGHT] = [560, 420];
const chunk = (type: string, data: Buffer) => {
	const body = Buffer.concat([Buffer.from(type), data]);
	const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
	length.writeUInt32BE(data.length);
	sum.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, sum]);
};

/** A PNG from above and to one side. `turn` is in degrees about Z. */
export function picture({ corners, min, max, size }: Solid, turn: number): Buffer {
	const scale = 2;
	const [width, height] = [WIDTH * scale, HEIGHT * scale];
	const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
	const [down, up] = [Math.sin(Math.PI / 5.5), Math.cos(Math.PI / 5.5)];
	const zoom = (0.86 * height) / Math.hypot(...size);
	const middle = min.map((low, k) => (low + max[k]!) / 2);
	const depths = new Float32Array(width * height).fill(-Infinity);
	const pixels = Buffer.alloc(width * height * 3, 0xf6);
	for (let at = 0; at < corners.length; at += 9) {
		const seen = [0, 3, 6].map((k) => {
			const [x, y, z] = [corners[at + k]! - middle[0]!, corners[at + k + 1]! - middle[1]!, corners[at + k + 2]! - middle[2]!];
			const [across, away] = [x * cos - y * sin, x * sin + y * cos];
			return [width / 2 + across * zoom, height / 2 - (z * up + away * down) * zoom, (z * down - away * up) * zoom] as const;
		});
		const [a, b, c] = seen as [(typeof seen)[number], (typeof seen)[number], (typeof seen)[number]];
		const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
		if (Math.abs(area) < 1e-9) continue;
		const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
		const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
		const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
		const facing = Math.sign(normal[2]) / Math.hypot(...normal);
		const light = 0.45 + 0.55 * Math.max(0, (-0.35 * normal[0] - 0.55 * normal[1] + 0.75 * normal[2]) * facing);
		for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(height - 1, Math.max(a[1], b[1], c[1])); y++)
			for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.min(width - 1, Math.max(a[0], b[0], c[0])); x++) {
				const s = ((x - a[0]) * v[1] - (y - a[1]) * v[0]) / area;
				const t = (u[0] * (y - a[1]) - u[1] * (x - a[0])) / area;
				if (s < 0 || t < 0 || s + t > 1) continue;
				const depth = a[2] + s * u[2] + t * v[2];
				const n = y * width + x;
				if (depth <= depths[n]!) continue;
				depths[n] = depth;
				for (const [k, color] of [255, 122, 40].entries()) pixels[n * 3 + k] = color * light;
			}
	}
	const rows = Buffer.alloc(HEIGHT * (WIDTH * 3 + 1));
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++)
			for (let k = 0; k < 3; k++) {
				const at = (i: number, j: number) => pixels[((y * scale + j) * width + x * scale + i) * 3 + k]!;
				rows[y * (WIDTH * 3 + 1) + 1 + x * 3 + k] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
			}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(WIDTH, 0);
	header.writeUInt32BE(HEIGHT, 4);
	header.set([8, 2, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
