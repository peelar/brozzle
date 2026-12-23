import assert from "node:assert/strict";
import { it } from "node:test";
import { backFrom, currentOf, forwardFrom, goneTo } from "../../src/history.ts";

type Tree = Parameters<typeof currentOf>[0];
const go = (tree: Tree, number: number | undefined): Tree => ({ ...tree, ...goneTo(tree, number!) });

it("goes back and forward one version at a time, and stops at both ends", () => {
	// From before versions kept what they were made from, and with a gap.
	let tree: Tree = { versions: [{ number: 5 }, { number: 2 }, { number: 1 }] };
	assert.equal(currentOf(tree), 5);
	assert.equal(forwardFrom(tree), undefined);
	tree = go(tree, backFrom(tree));
	assert.equal(currentOf(tree), 2);
	tree = go(tree, backFrom(tree));
	assert.equal(backFrom(tree), undefined);
	tree = go(go(tree, forwardFrom(tree)), 5);
	assert.equal(currentOf(tree), 5);
});

it("goes back to the version a change was made from, and leaves the others to the menu", () => {
	// v4 was made after going back from v3 to v1.
	const versions = [{ number: 4, from: 1 }, { number: 3, from: 2 }, { number: 2, from: 1 }, { number: 1 }];
	let tree: Tree = { versions, current: 4, tip: 4 };
	assert.equal(backFrom(tree), 1);
	tree = go(tree, 1);
	assert.equal(forwardFrom(tree), 4);
	// Picking v2 turns back and forward to the line it is on.
	tree = go(tree, 2);
	assert.equal(forwardFrom(tree), 3);
	tree = go(tree, 1);
	assert.equal(forwardFrom(tree), 2);
});

it("counts a version that isn't there as the newest", () => {
	assert.equal(currentOf({ versions: [{ number: 2 }, { number: 1 }], current: 3, tip: 3 }), 2);
});
