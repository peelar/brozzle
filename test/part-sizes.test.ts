import assert from "node:assert/strict";
import { test } from "node:test";
import type { Project, Reference } from "../src/api.ts";
import { boughtFor, lying, readProjectsWith } from "../src/bought.ts";
import { byAgent, edited, sizesOf, withSizes } from "../src/part-sizes.ts";

const board: Reference = {
	x: 0,
	y: 0,
	z: 0,
	unplaced: true,
	mesh: "a".repeat(64),
	width: 21,
	depth: 17.8,
	height: 4.5,
	holes: [],
	ports: [{ name: "USB-C", face: "left", across: 8.9, up: 2.6, width: 9, height: 3.2, out: 1.5 }],
	checked: [{ size: "Width", by: "maker" }],
};
const by = (reference: Reference) => Object.fromEntries(sizesOf(reference).flatMap(({ name, by }) => (by ? [[name, by]] : [])));

test("a size the person measured stays his until he measures again", () => {
	const mine = withSizes(board, [
		{ name: "Height", value: 5.1, by: "you" },
		{ name: "USB-C sticks out", value: 1.2, by: "photo" },
	]);
	assert.equal(mine.height, 5.1);
	assert.equal(mine.ports![0]!.out, 1.2);
	assert.equal(mine.mesh, undefined, "the maker's shape isn't his part's");
	assert.deepEqual(by(mine), { Width: "maker", Height: "you", "USB-C sticks out": "photo" });

	assert.deepEqual(byAgent(mine, { ...mine, height: 4.5 }).lost, [{ name: "Height", value: 5.1, by: "you" }]);
	assert.equal(byAgent(mine, undefined).lost.length, 1);
	// An approximate photo gives way to a datasheet, and an agent can't claim that the person measured.
	const next = byAgent(mine, {
		...mine,
		ports: [{ ...mine.ports![0]!, out: 1.4 }],
		checked: [
			{ size: "Depth", by: "you" },
			{ size: "USB-C sticks out", by: "maker" },
		],
	});
	assert.deepEqual(by(next.reference!), { Width: "maker", Height: "you", "USB-C sticks out": "maker" });
});

test("an edit by hand is the person's only where he changed something", () => {
	assert.deepEqual(by(edited(board, { ...board, mesh: undefined, depth: 18 })), { Width: "maker", Depth: "you" });
});

test("a part is drawn at the project's size, turned the way it was asked for", async () => {
	assert.deepEqual(lying(board, [17.5, 21, 5]), [17.8, 21, 4.5]);
	assert.deepEqual(lying(board, [4, 18, 21]), [4.5, 17.8, 21]);
	const part = { id: "c", name: "XIAO  ESP32C3", variant: "", quantity: 1, owned: true, source: "", url: "", reference: board };
	const project: Project = {
		id: "p",
		revision: 1,
		name: "Keyboard",
		chats: [],
		designs: [{ design: "case", version: 0, follows: true, requirement: "" }],
		parts: [part],
	};
	readProjectsWith(async () => [project]);
	assert.equal((await boughtFor("case", 60))("xiao esp32c3"), board);
	assert.equal((await boughtFor("other", 60))("xiao esp32c3"), undefined);
	// Two of one name, each in its own design.
	project.designs.push({ design: "lid", version: 0, follows: true, requirement: "" });
	const second = { ...board, height: 9, design: "lid" };
	project.parts.push({ ...part, id: "d", reference: second });
	assert.equal((await boughtFor("lid", 60))("xiao esp32c3"), second);
	assert.equal((await boughtFor("case", 60))("xiao esp32c3"), board);
});
