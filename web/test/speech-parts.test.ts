import assert from "node:assert/strict";
import { test } from "node:test";
import { splitter } from "../src/speech-parts.ts";

/** Seconds of speech (with the short dips between words) or of a room's noise, as [seconds, level] pairs. */
function record(...stretches: [number, number][]) {
	const split = splitter();
	const parts: number[] = [];
	const add = (part?: Float32Array[]) => {
		if (part) parts.push(part.length / 50);
	};
	for (const [seconds, level] of stretches)
		for (let i = 0; i < seconds * 50; i++) add(split.push(new Float32Array(320).fill(level > 0.002 && i % 20 === 0 ? 0.0005 : level)));
	add(split.rest());
	return parts;
}
const room = 0.0005;

test("a recording is cut at its pauses, without losing or inventing speech", () => {
	// Too short to cut, though it has a pause.
	assert.deepEqual(record([2, 0.1], [1, room], [2, 0.1]), [5]);
	const [first, second, ...more] = record([8, 0.1], [0.6, room], [4, 0.1]);
	assert.ok(first! > 8 && first! < 8.6, `cut at ${first}`);
	assert.ok(Math.abs(first! + second! - 12.6) < 0.001);
	assert.deepEqual(more, []);
	// The model makes words of silence, so what has no speech isn't sent.
	assert.equal(record([8, 0.1], [20, room]).length, 1);
	assert.deepEqual(record([5, room]), []);
	// A breath after the last word rises above the room in bits. A short word does so in one go.
	const breath = [1, 2, 3, 4].flatMap((): [number, number][] => [
		[0.06, 0.01],
		[0.06, room],
	]);
	assert.equal(record([10, 0.1], [0.4, room], ...breath).length, 1);
	assert.equal(record([10, 0.1], [0.4, room], [0.2, 0.05]).length, 2);
	// A quiet voice after a loud one is still speech.
	assert.equal(record([8, 0.3], [1, room], [3, 0.004]).length, 2);
	// Speech from the first moment, and without any pause.
	const long = record([60, 0.1]);
	assert.ok(Math.abs(long.reduce((sum, part) => sum + part) - 60) < 0.001);
	assert.ok(Math.max(...long) <= 25);
});
