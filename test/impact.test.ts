import assert from "node:assert/strict";
import { it } from "node:test";
import type { DesignBody, DesignVersion } from "../src/api.ts";
import { impact, changedParts, partsStl } from "../src/impact.ts";

const part = (name: string, mesh = name): DesignBody => ({ name, mesh, triangles: 2, at: [0, 0, 0], measures: [20, 20] });
const version = (number: number, bodies: DesignBody[]): DesignVersion => ({
	number,
	bodies,
	parameters: [{ name: "slot_width", value: 10 + number }],
	size: [20, 40, 80],
	note: "",
	createdAt: "",
	pictures: [],
	stl: "",
	source: "",
	libraryFileId: null,
});

it("uses the exact mesh and colors, even when the bounds and volume don't change", () => {
	const before = version(1, [part("Case"), part("Cover"), part("Clip"), part("Pin")]);
	const after = version(4, [part("Lid", "Cover"), part("Case", "new hole"), part("Feet"), { ...part("Pin"), color: "#ccddee" }]);
	const changes = impact(before, after);
	assert.deepEqual(changes, {
		from: 1,
		changes_mm: [{ name: "slot_width", before: 11, after: 14 }],
		bodies: { added: ["Feet"], changed: ["Case", "Pin"], unchanged: ["Lid"], removed: ["Clip"] },
	});
	assert.equal(changedParts(after, changes), undefined);
	assert.equal(impact(before, version(3, [])).bodies, undefined);
	assert.equal(impact(before, version(3, [part("Pin"), part("Pin")])).bodies, undefined);
});

it("keeps all and only the changed parts, in STL order, with an accurate header", () => {
	const before = version(2, [part("Case"), part("Cover")]);
	const after = version(4, [part("Feet"), part("Cover"), part("Case", "new hole")]);
	const changes = impact(before, after);
	const names = changedParts(after, changes);
	assert.deepEqual(names, ["Feet", "Case"]);
	const bytes = new Uint8Array(384);
	new DataView(bytes.buffer).setUint32(80, 6, true);
	bytes.fill(1, 84, 184);
	bytes.fill(2, 184, 284);
	bytes.fill(3, 284);
	const selected = partsStl(bytes, after.bodies!, names);
	assert.equal(new DataView(selected.buffer).getUint32(80, true), 4);
	assert.deepEqual(selected.subarray(84), new Uint8Array(200).fill(1).fill(3, 100));
	assert.throws(() => partsStl(bytes.subarray(0, 334), after.bodies!, names), /separate/);
	assert.throws(() => partsStl(bytes, after.bodies!, ["Missing"]), /separate/);
	after.bodies![0]!.at[2] = 30;
	assert.equal(changedParts(after, changes), undefined);
});
