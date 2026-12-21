// The same cross sections drive the illustration and the watertight STL.
const tau = Math.PI * 2,
	count = 180,
	height = 76;
const ink = "#201d20";
const ring = (z, twist, inside = false) =>
	Array.from({ length: count }, (_, i) => {
		const a = (tau * i) / count;
		const wave = Math.cos(10 * (a - (twist * z) / height));
		const radius = 37 + 4 * wave + z * 0.05 - (inside ? 3.2 : 0);
		return [radius * Math.cos(a), radius * Math.sin(a), z];
	});
const project = ([x, y, z]) => [300 + x * 4, 351 + y * 1.65 - z * 3.43];

export function draw(canvas, degrees, angle, inverted = false) {
	const c = canvas.getContext("2d");
	c.setTransform(2, 0, 0, 2, 0, 0);
	c.clearRect(0, 0, 600, 500);
	c.lineJoin = "round";
	c.lineCap = "round";
	const path = (points, fill, color = ink, line = 2) => {
		c.beginPath();
		for (const point of points) c.lineTo(...point);
		if (fill) {
			c.closePath();
			c.fillStyle = fill;
			c.fill();
		}
		if (line) {
			c.strokeStyle = color;
			c.lineWidth = line;
			c.stroke();
		}
	};
	if (inverted) {
		// The same part, flipped onto its rim over the lamp electronics.
		c.translate(120, -5);
		c.scale(0.6, 0.6);
	} else plateAndGuides(c, path);
	const twist = ((inverted ? -degrees : degrees) * Math.PI) / 180;
	const outline = (z, inner) =>
		ring(inverted ? height - z : z, twist, inner).map(([x, y]) =>
			project([x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle), z]),
		);
	// Ink the silhouette first so the layers meet without black seams between them.
	const layers = Array.from({ length: height + 1 }, (_, z) => outline(z));
	for (const row of layers) path(row, ink, ink, 10);
	for (const row of layers) {
		path(row, "#ec4887", "#a01050", 5.8);
		for (let i = 0; i < count; i++) {
			const p = row[i],
				q = row[(i + 1) % count];
			if (q[0] > p[0]) continue;
			const dx = (q[0] - p[0]) / 4,
				dy = (q[1] - p[1]) / 1.65;
			const light = (-dy * 0.83 - dx * 0.55) / Math.hypot(dx, dy);
			const brightness = Math.round(55 + 28 * light);
			path([p, q], null, `hsl(337 98% ${brightness}%)`, 5);
		}
	}
	path(layers[height], "#ffb3cf", ink, 3);
	if (inverted) return;
	const inner = outline(height, true);
	path(inner, "#271522");
	c.save();
	c.clip();
	for (let j = 1; j <= 16; j++) path(outline(height - j * 1.5, true), "#271522", "#c53269", 0.85);
	c.restore();
	path(inner, null, ink, 2);
}

function plateAndGuides(c, path) {
	const plane = (u, v) => [300 + 136 * (u - v), 351 + 60 * (u + v)];
	const plate = [plane(-1, -1), plane(1, -1), plane(1, 1), plane(-1, 1)];
	path(
		plate.map(([x, y]) => [x, y + 8]),
		ink,
	);
	path(plate, "#ffda24");
	for (let i = -9; i <= 9; i++) {
		path([plane(-1, i / 10), plane(1, i / 10)], null, "#5f430770", i % 5 ? 0.65 : 1.2);
		path([plane(i / 10, -1), plane(i / 10, 1)], null, "#5f430770", i % 5 ? 0.65 : 1.2);
	}
	c.save();
	c.clip(new Path2D("M300 231L572 351L300 471L28 351Z"));
	c.fillStyle = "#221d20";
	c.beginPath();
	c.ellipse(348, 355, 197, 72, 0, 0, tau);
	c.fill();
	c.restore();
	// Height witness lines and three registration marks on the build plate.
	path(
		[
			[488, 90],
			[508, 90],
			[508, 186],
		],
		null,
		ink,
		1.5,
	);
	path(
		[
			[508, 257],
			[508, 351],
			[488, 351],
		],
		null,
		ink,
		1.5,
	);
	for (const y of [90, 351])
		path(
			[
				[502, y + 6],
				[514, y - 6],
			],
			null,
			ink,
			2.2,
		);
	c.save();
	c.translate(508, 221);
	c.rotate(-Math.PI / 2);
	c.fillStyle = ink;
	c.font = "bold 15px monospace";
	c.textAlign = "center";
	c.fillText("76 mm", 0, 5);
	c.restore();
	for (const [x, y, r] of [
		[85, 95, 22],
		[55, 135, 9],
		[455, 47, 10],
	]) {
		path(
			[
				[x, y - r],
				[x + r * 0.23, y - r * 0.22],
				[x + r, y],
				[x + r * 0.23, y + r * 0.22],
				[x, y + r],
				[x - r * 0.23, y + r * 0.22],
				[x - r, y],
				[x - r * 0.23, y - r * 0.22],
			],
			ink,
		);
	}
}

export function stl(degrees) {
	const twist = (degrees * Math.PI) / 180;
	const data = new ArrayBuffer(84 + 50 * count * (2 * (height + height - 2 + 1) + 2));
	const view = new DataView(data);
	let offset = 84;
	function triangle(a, b, c) {
		const [x, y, z] = b.map((n, i) => n - a[i]),
			[u, v, w] = c.map((n, i) => n - a[i]);
		const normal = [y * w - z * v, z * u - x * w, x * v - y * u];
		const len = Math.hypot(...normal);
		for (const n of [...normal.map((n) => n / len), ...a, ...b, ...c]) {
			view.setFloat32(offset, n, true);
			offset += 4;
		}
		offset += 2;
	}
	function strip(low, high) {
		for (let i = 0; i < count; i++) {
			const j = (i + 1) % count;
			triangle(low[i], low[j], high[i]);
			triangle(high[i], low[j], high[j]);
		}
	}
	const outside = ring(0, twist),
		inside = ring(2, twist, true);
	for (let i = 0; i < count; i++) {
		const j = (i + 1) % count;
		triangle([0, 0, 0], outside[j], outside[i]);
		triangle([0, 0, 2], inside[i], inside[j]);
	}
	for (let z = 0; z < height; z++) {
		strip(ring(z, twist), ring(z + 1, twist));
		if (z >= 2) strip(ring(z + 1, twist, true), ring(z, twist, true));
	}
	strip(ring(height, twist), ring(height, twist, true));
	view.setUint32(80, (offset - 84) / 50, true);
	return data;
}
