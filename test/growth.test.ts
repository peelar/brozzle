import assert from "node:assert/strict";
import { test } from "node:test";
import { stops } from "../src/growth.ts";

test("a short history stops at each step, and a long one at some of them and the last", () => {
	assert.deepEqual(stops(2, 5), [3, 4, 5]);
	const some = stops(10, 110, 8);
	assert.equal(some.length, 8);
	assert.equal(some.at(-1), 110);
	assert.ok(some.every((stop, i) => stop > (some[i - 1] ?? 10)));
});
