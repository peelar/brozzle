import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { BufferAttribute, BufferGeometry, EdgesGeometry } from "three";
import { stlCorners } from "../../src/project.ts";
import { edgeLines } from "../src/edges.ts";

/** Each line once, whichever way it runs. */
const lines = (positions: ArrayLike<number>) => {
	const found = new Set<string>();
	for (let at = 0; at < positions.length; at += 6) {
		const ends = [0, 3].map((end) => [0, 1, 2].map((axis) => positions[at + end + axis]!.toFixed(3)).join(" "));
		found.add(ends.sort().join(" | "));
	}
	return found;
};
const threeLines = (corners: Float32Array) =>
	lines(new EdgesGeometry(new BufferGeometry().setAttribute("position", new BufferAttribute(corners, 3)), 25).getAttribute("position").array);

test("draws the lines three's EdgesGeometry draws: sharp folds and open edges, not shallow ones", async () => {
	// A strip folded 20° (no line), then 30° (a line), with open sides all round.
	const strip = (angles: number[]) => {
		const corners: number[] = [];
		let [x, z, heading] = [0, 0, 0];
		for (const angle of angles) {
			const [nx, nz] = [x + 10 * Math.cos(heading), z + 10 * Math.sin(heading)];
			corners.push(x, 0, z, nx, 0, nz, nx, 5, nz, x, 0, z, nx, 5, nz, x, 5, z);
			[x, z, heading] = [nx, nz, heading + (angle * Math.PI) / 180];
		}
		return new Float32Array(corners);
	};
	const folded = strip([20, 30, 0]);
	assert.deepEqual(lines(edgeLines(folded, 25)), threeLines(folded));
	// Its outline and the 30° fold: 3 segments × 2 long sides, 2 short ends, 1 fold.
	assert.equal(lines(edgeLines(folded, 25)).size, 9);

	const block = stlCorners(new Uint8Array(await readFile(new URL("../verify/fixtures/block.stl", import.meta.url))));
	assert.deepEqual(lines(edgeLines(block, 25)), threeLines(block));
});
