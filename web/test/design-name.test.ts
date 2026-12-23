import assert from "node:assert/strict";
import { test } from "node:test";
import type { Design } from "../../src/api.ts";
import { cadWords, designOf, printSubject, subjectOf, wordedCheck } from "../../src/design-name.ts";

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

test("names from the CAD program read as words, and the text around them stays", () => {
	const names = {
		cornerRad: "corner rad",
		flowerD: "flower D",
		plate_thickness: "plate thickness",
		USBWidth: "USB width",
		hole2X: "hole2 X",
		Body12: "part 12",
		Lid: "Lid",
	};
	for (const [name, words] of Object.entries(names)) assert.equal(cadWords(name), words);
	assert.equal(wordedCheck("Body1 and Body2 overlap by 512 mm³."), "Part 1 and part 2 overlap by 512 mm³.");
	assert.equal(wordedCheck("topShell needs Ø3 at (4, 5) mm ±0.05 mm."), "Top shell needs Ø3 at (4, 5) mm ±0.05 mm.");
	assert.equal(wordedCheck("SolidCraft could not complete this check."), "SolidCraft could not complete this check.");
	assert.equal(wordedCheck("Peg (2)"), "Peg (2)");
});

test("a print of one plate shows that plate, never the whole design", () => {
	const plates = [{ number: 2, name: "Lid", picture: "lid.png" }];
	const plated = [{ ...designs[0], versions: [{ ...version(3), plates }, version(1)] }] as unknown as Design[];
	const of = (plate: number, version = 3) => subjectOf("", { id: "desk-hook", version, plate }, plated);
	assert.partialDeepStrictEqual(of(2), { name: "Desk hook v3 · Lid", picture: "lid.png", design: { plate: 2 } });
	assert.partialDeepStrictEqual(of(4), { name: "Desk hook v3 · Plate 4", picture: null });
	// On the board, only the file's name tells.
	assert.deepEqual(designOf("desk-hook-v3-plate-2.gcode.3mf", plated), { id: "desk-hook", version: 3, plate: 2 });
	assert.deepEqual(designOf("desk-hook-v1.gcode.3mf", plated), { id: "desk-hook", version: 1 });
});
