import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkMesh } from "./geometry.mjs";

const block = readFileSync(new URL("./fixtures/block.stl", import.meta.url));
test("measures a known block and detects a missing cut even at the correct size", () => {
	assert.equal(checkMesh(block).volume, 6000);
	assert.throws(() => checkMesh(block, 30, true), /mm³/);
	assert.throws(() => checkMesh(block, 31), /dimensions/);
});

test("rejects incomplete meshes and non-finite vertices", () => {
	assert.throws(() => checkMesh(block.subarray(0, -1)), /truncated/);
	const corrupt = Buffer.from(block);
	corrupt.writeFloatLE(NaN, 96);
	assert.throws(() => checkMesh(corrupt), /Non-finite/);
});
