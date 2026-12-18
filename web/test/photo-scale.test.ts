import assert from "node:assert/strict";
import { test } from "node:test";
import { squarePlane } from "../src/photo-scale.ts";

test("rectifies a tilted reference and measures beyond the square", () => {
	const photo = (x: number, y: number) => ({
		x: (30 + 70 * x - 5 * y) / (1 + x / 10 + y / 20),
		y: (20 + 10 * x + 80 * y) / (1 + x / 10 + y / 20),
	});
	const corners = [photo(0, 0), photo(1, 0), photo(1, 1), photo(0, 1)];
	for (const order of [corners, corners.toReversed()]) {
		const rectify = squarePlane(order)!;
		const a = rectify(photo(1.2, 0.2))!;
		const b = rectify(photo(1.5, 0.6))!;
		assert.ok(Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - 0.5) < 1e-8);
	}
});

test("rejects crossed, concave and collapsed square references", () => {
	const a = { x: 0, y: 0 },
		b = { x: 1, y: 0 },
		c = { x: 1, y: 1 },
		d = { x: 0, y: 1 };
	assert.equal(squarePlane([a, b, d, c]), undefined);
	assert.equal(squarePlane([a, b, { x: 0.1, y: 0.2 }, d]), undefined);
	assert.equal(squarePlane([a, a, c, d]), undefined);
});
