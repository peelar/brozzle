import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { makeShare } from "../../src/portable.ts";
import { readSource } from "../src/cad.ts";
import { readLink, shareLink } from "../src/share.ts";

const fixture = async (name: string) => ({ name, data: new Uint8Array(await readFile(new URL(`../verify/fixtures/${name}`, import.meta.url))) });
Object.assign(globalThis, { location: new URL("http://localhost/designs") });

test("a design is read from SolidCraft's files, and exchange formats have none", async () => {
	for (const name of ["block.sc", "plate.json"]) {
		const source = (await readSource(await fixture(name))) as { format: string };
		assert.equal(source.format, "solidcraft/90", name);
	}
	for (const name of ["block.step", "block.stl", "block.3mf"]) assert.equal(await readSource(await fixture(name)), undefined, name);
	await assert.rejects(readSource({ name: "x.sc", data: new Uint8Array(64) }), /damaged/);
});

test("a link carries the whole design, and a cut one is refused", async () => {
	const share = makeShare("Wall plate", "one-off", "First shape.", await readSource(await fixture("plate.json")));
	const link = new URL((await shareLink(share, "/open"))!);
	assert.equal(link.pathname, "/open");
	assert.equal(link.search, "");
	assert.deepEqual(await readLink(link.hash), share);
	await assert.rejects(readLink(link.hash.slice(0, -30)), /incomplete/);
});

test("offers only the file when a compressible design exceeds the link reader's byte limit", async () => {
	const plate = await readSource(await fixture("plate.json"));
	const share = makeShare("Plate", "one-off", "", plate);
	share.design.param_comments = { span: "宽".repeat(1_500_000) };
	assert.equal(await shareLink(share, "/open"), undefined);
});
