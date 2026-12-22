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

function drawing(canvas) {
	const c = canvas.getContext("2d");
	c.setTransform(2, 0, 0, 2, 0, 0);
	c.clearRect(0, 0, 600, 520);
	c.lineJoin = "round";
	c.lineCap = "round";
	const path = (points, fill, color = ink, line = 2) => {
		c.beginPath();
		for (const [x, y] of points) c.lineTo(x, y);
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
	return { c, path };
}

// While it prints, the cup is only as tall as its last layer and a nozzle runs along the front of it.
export function draw(canvas, degrees, angle, turn, printed = 1, nozzle) {
	const { c, path } = drawing(canvas);
	// Tip the rim out of sight as the cup rolls. Past halfway we see its underside.
	const inverted = turn > 0.5;
	const roll = Math.PI * (turn - Number(inverted));
	const pitch = Math.cos(roll);
	c.translate(300, 221 - 94 * turn ** 2);
	c.rotate(roll);
	const scale = 1 - 0.4 * turn;
	c.scale(scale, scale);
	const twist = ((inverted ? -degrees : degrees) * Math.PI) / 180;
	const cos = Math.cos(angle),
		sin = Math.sin(inverted ? -angle : angle);
	const top = height * printed;
	const outline = (z, inner) =>
		ring(inverted ? height - z : z, twist, inner).map(([x, y]) => [
			(x * cos - y * sin) * 4,
			(x * sin + y * cos) * 1.65 * pitch + (height / 2 - z) * (3.9 - 0.47 * pitch),
			x * sin + y * cos,
		]);
	drawWall(c, outline, pitch, top);
	path(outline(top), "#ffb3cf", ink, 3);
	if (inverted) return;
	const inner = outline(top, true);
	path(inner, "#271522");
	c.save();
	c.clip();
	for (let j = 1; j <= 16 && top - j * 1.5 > 2; j++) path(outline(top - j * 1.5, true), "#271522", "#c53269", 0.85);
	c.restore();
	path(inner, null, ink, 2);
	if (nozzle) drawNozzle(c, outline(top), angle, nozzle);
}

// The nozzle from the logo. sweep runs from -1, the left end of the front rim, to 1; lift takes it away once the cup is done.
function drawNozzle(c, rim, angle, { sweep, lift }) {
	const turns = (tau / 4 - 1.3 * sweep - angle) / tau;
	const [x, y] = rim[Math.floor((turns - Math.floor(turns)) * count)];
	c.save();
	c.globalAlpha = 1 - lift;
	c.translate(x, y - 34 * lift);
	c.strokeStyle = ink;
	c.lineWidth = 3;
	for (const [shape, fill] of [
		["M-20-31H20L8-2H-8Z", "#d99a00"],
		["M-31-70H31V-31H-31Z", "#ffd21f"],
	]) {
		c.fillStyle = fill;
		c.fill(new Path2D(shape));
		c.stroke(new Path2D(shape));
	}
	c.fillStyle = "#d99a00";
	c.fillRect(12, -67, 16, 33);
	c.restore();
}

// Reuse one double-resolution texture across frames. Stroking every edge
// separately costs thousands of canvas calls per scroll frame.
const width = 760,
	rows = 880;
let wall;
function drawWall(c, outline, pitch, top) {
	wall ??= new OffscreenCanvas(width, rows);
	const ctx = wall.getContext("2d");
	const image = ctx.createImageData(width, rows);
	const pixels = new Uint32Array(image.data.buffer);
	const edge = new Int32Array(width),
		previous = new Int32Array(width),
		color = new Uint32Array(width);
	for (let z = 0; z < top + 1; z++) {
		const row = outline(Math.min(z, top));
		// Light each corner and blend between them, so the folds curve instead of showing the segments.
		const lights = row.map((_, i) => {
			const p = row[(i + count - 1) % count],
				q = row[(i + 1) % count];
			const dx = (q[0] - p[0]) / 4,
				dy = q[2] - p[2];
			return (-dy * 0.83 * pitch - dx * 0.55) / Math.hypot(dx, dy);
		});
		edge.fill(0);
		for (let i = 0; i < count; i++) {
			const p = row[i],
				q = row[(i + 1) % count];
			if (q[0] >= p[0]) continue;
			const from = lights[(i + 1) % count],
				to = lights[i];
			const left = width / 2 + q[0] * 2,
				right = width / 2 + p[0] * 2;
			for (let x = Math.ceil(left); x < right; x++) {
				const t = (x - left) / (right - left);
				const y = Math.round(rows / 2 + 2 * (q[1] + (p[1] - q[1]) * t));
				if (y < edge[x]) continue;
				edge[x] = y;
				const light = from + (to - from) * t;
				color[x] = 0xff000000 | Math.min(255, 280 + 140 * light) | (Math.max(0, 26 + 140 * light) << 8) | ((118 + 86 * light) << 16);
			}
		}
		// Join the frontmost edge to the preceding layer in each column.
		for (let x = 0; x < width; x++) {
			const end = previous[x] || edge[x] + 6;
			previous[x] = edge[x];
			if (!edge[x]) continue;
			for (let y = edge[x] - 5; y < end; y++) {
				const i = y * width + x;
				pixels[i] = color[x];
				pixels[i - 5] ||= 0xff201d20;
				pixels[i + 5] ||= 0xff201d20;
				pixels[i + 5 * width] ||= 0xff201d20;
				pixels[i - 5 * width] ||= 0xff201d20;
			}
			pixels[(end - 1) * width + x] = 0xff6510b0;
		}
	}
	ctx.putImageData(image, 0, 0);
	c.drawImage(wall, -width / 4, -rows / 4, width / 2, rows / 2);
}

export function drawPlate(canvas, printed = 1) {
	const { c, path } = drawing(canvas);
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
	c.ellipse(306 + 42 * printed, 355, 160 + 37 * printed, 72, 0, 0, tau);
	c.fill();
	c.restore();
	// The height so far, measured beside the cup once there is room for the number.
	const top = 351 - 261 * printed;
	const middle = (top + 351) / 2;
	const roomy = printed > 0.32;
	c.strokeStyle = ink;
	c.lineWidth = 1.5;
	if (roomy) c.stroke(new Path2D(`M488 ${top}H508V${middle - 36}M508 ${middle + 36}V351H488`));
	c.lineWidth = 2.2;
	c.stroke(new Path2D(`M502 ${top + 6}l12-12M502 357l12-12`));
	c.save();
	c.translate(508, middle);
	c.rotate(-Math.PI / 2);
	c.fillStyle = ink;
	c.font = "bold 15px monospace";
	c.textAlign = "center";
	if (roomy) c.fillText(Math.round(height * printed) + " mm", 0, 5);
	c.restore();
	// Three registration marks.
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
