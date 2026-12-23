import assert from "node:assert/strict";
import { test } from "node:test";
import type { Design } from "../../src/api.ts";
import { printSubject, subjectOf } from "../../src/design-name.ts";

const version = (number: number) => ({
	number,
	note: "",
	createdAt: "",
	size: [1, 1, 1],
	pictures: [`v${number}.png`],
	stl: "",
	source: "",
	libraryFileId: null,
});
const designs = [{ id: "desk-hook", name: "Desk hook", kind: "one-off", versions: [version(2), version(1)] }] as unknown as Design[];
const print = (file: string, local?: { source?: { design: string; version: number } }) => printSubject({ facts: { file }, ...(local && { local }) }, designs);

test("a print is of the version it was made from, not of the latest one", () => {
	const source = { design: "desk-hook", version: 1 };
	assert.deepEqual(print("desk-hook-v1.gcode.3mf", { source }), {
		name: "Desk hook v1",
		design: { id: "desk-hook", version: 1 },
		picture: "v1.png",
		isDeleted: false,
	});
});

test("a print from before the studio kept its design is told by its file", () => {
	assert.equal(print("desk-hook-v2.gcode.3mf").picture, "v2.png");
	assert.deepEqual(print("lamp-v2.gcode.3mf"), { name: "Lamp v2", design: null, picture: null, isDeleted: false });
});

test("a file that only has the name of a design doesn't get its picture", () => {
	assert.equal(print("desk-hook-v2.gcode.3mf", {}).picture, null);
	assert.equal(subjectOf("desk-hook-v2.stl", null, designs).picture, null);
});

test("a fit strip never shows the whole design", () => {
	assert.partialDeepStrictEqual(print("desk-hook-v2-fit-0a1b2c3d.gcode.3mf", {}), { name: "Fit strip · Desk hook v2", picture: null });
	assert.partialDeepStrictEqual(subjectOf("desk-hook-v2-fit-0a1b2c3d.stl", { id: "desk-hook", version: 2 }, designs), {
		name: "Fit strip · Desk hook v2",
		picture: null,
	});
});

test("a deleted design keeps a readable name, and isn't called deleted while the designs load", () => {
	const gone = { id: "phone_stand", version: 3 };
	assert.partialDeepStrictEqual(subjectOf("phone-stand-v3.gcode.3mf", gone, designs), { name: "Phone stand v3", picture: null, isDeleted: true });
	assert.equal(subjectOf("phone-stand-v3.gcode.3mf", gone, null).isDeleted, false);
});
