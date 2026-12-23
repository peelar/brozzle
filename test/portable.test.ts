import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { makeShare, portable, readShare } from "../src/portable.ts";

const plate = JSON.parse(readFileSync(new URL("../web/verify/fixtures/plate.json", import.meta.url), "utf8"));

test("a share keeps the shape and its parameters, and nothing about its author", () => {
	const share = makeShare("Plate", "ongoing", "With a hole", {
		...plate,
		metadata: { author: "someone" },
		plugin_data: { "a.js": "steal()" },
		canvases: [{ image: "data:" }],
		path: "/home/someone/plate.sc",
		features: [
			...plate.features,
			{
				id: 9,
				type: "import",
				file: "/home/someone/secret project/part.step",
				step: "ISO-10303-21;\nFILE_NAME('part','2026',('Some One'),('Their Company'),'','','');\nDATA;",
			},
			{ id: 10, type: "import", file: "C:\\Users\\someone\\part.stl" },
		],
	});
	const text = JSON.stringify(share);
	for (const leak of ["someone", "steal", "Some One", "Their Company", "secret project", "data:"]) assert.ok(!text.includes(leak), leak);
	assert.deepEqual(readShare(text), share);
	assert.deepEqual(share.design.params, plate.params);
	assert.equal((share.design.features.at(-1) as { file: string }).file, "part.stl");
});

test("a bare SolidCraft design opens too", () => assert.equal(readShare(JSON.stringify({ ...plate, name: "Plate" })).name, "Plate"));

test("anything else is refused", () => {
	for (const text of ["", "null", "[]", "{}", '{"brozzle":2,"design":{}}', '{"commands":[{"id":"script.run"}]}', '{"format":"solidcraft/90"}']) {
		assert.throws(() => readShare(text), /design|Brozzle/i, text.slice(0, 40));
	}
	assert.throws(() => portable({ ...plate, links: { 1: { path: "../other.sc" } } }), /other design files/);
});

test("a design with a large mesh opens, up to 64 MB", () => {
	const mesh = { name: "Shell", positions: Array.from({ length: 1_500_000 }, (_, i) => i + 0.123456789), triangles: [0, 2, 1] };
	const large = (count: number) =>
		JSON.stringify(
			makeShare("Robot", "one-off", "", { ...plate, features: [{ type: "mesh_import", file: "/home/someone/robot.3mf", meshes: Array(count).fill(mesh) }] }),
		);
	const [feature] = readShare(large(1)).design.features;
	assert.deepEqual(feature, { type: "mesh_import", file: "robot.3mf", meshes: [mesh] });
	assert.throws(() => readShare(large(3)), /larger than 64 MB/);
});

test("commands beside a design are dropped", () => {
	const share = readShare(JSON.stringify({ ...makeShare("a", "one-off", "", plate), commands: [{ id: "script.run" }], script: "x" }));
	assert.deepEqual(Object.keys(share), ["brozzle", "name", "kind", "note", "design"]);
});

test("a design shared as a product before the rename opens as ongoing", () => {
	const old = JSON.stringify({ ...makeShare("Plate", "one-off", "", plate), kind: "product" });
	assert.equal(readShare(old).kind, "ongoing");
	assert.equal(readShare(JSON.stringify(makeShare("Plate", "one-off", "", plate))).kind, "one-off");
});
