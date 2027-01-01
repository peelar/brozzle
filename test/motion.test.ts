import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { compile, obj } from "@earendil-works/pi-schema";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { command, inspect, openCad, run } from "../src/cad.ts";
import { checkMotion, motionFields } from "../src/motion.ts";

const hinge = { kind: "hinge" as const, body: "Lid", against: ["Stop"], pivot: [5, 5, 0], axis: "z" as const, degrees: 90 };
const slide = { kind: "slide" as const, body: "Lid", against: ["Stop"], by: [0, 10, 0] };
const slot = { name: "Plug", at: [3, 0, 3], size: [4, 10, 4] };

it("takes only complete clearance and travel requirements", () => {
	const schema = compile(obj(motionFields));
	assert.equal(schema.check({ motions: [hinge, slide], spaces: [slot] }), true);
	assert.equal(schema.check({ motions: [{ ...hinge, pivot: [0, 0] }] }), false);
	assert.equal(schema.check({ motions: [{ ...slide, against: [] }] }), false);
	assert.equal(schema.check({ spaces: [{ ...slot, size: [0, 1, 2] }] }), false);
});

async function trial(test: (client: Client, path: string) => Promise<void>) {
	const folder = await mkdtemp(join(tmpdir(), "brozzle-motion-"));
	try {
		const client = await openCad([folder]);
		try {
			await test(client, join(folder, "model.sc"));
		} finally {
			await client.close();
		}
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
describe("SolidCraft fit and motion", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	it("measures an actual cutout and locates a blocked opening, keeping the probes out of the design", () =>
		trial(async (client, path) => {
			await command(client, "solid.box", { length: 10, width: 10, height: 10, body_name: "Wall" });
			await command(client, "solid.box", { length: 4, width: 12, height: 4, corner: [3, -1, 3], operation: "cut" });
			await run(client, "save", { path });
			const before = await inspect(client);
			const original = await readFile(path);
			const [clear, blocked] = await checkMotion(path, { spaces: [slot, { ...slot, size: [5, 10, 4] }] });
			assert.equal(clear!.status, "pass");
			assert.equal(blocked!.status, "warning");
			assert.equal(blocked!.kind, "clearance");
			assert.match(blocked!.detail, /40 mm³/);
			assert.equal(blocked!.body, "Wall");
			assert.deepEqual(
				blocked!.point?.map((n) => Number(n.toFixed(3))),
				[7.5, 5, 5],
			);
			assert.deepEqual(await readFile(path), original);
			assert.deepEqual(await inspect(client), before);
		}));

	it("finds collisions midway through a swing about an offset hinge and a slide, even when both ends are clear", () =>
		trial(async (client, path) => {
			await command(client, "solid.box", { length: 10, width: 2, height: 2, corner: [5, 5, 0], body_name: "Lid" });
			await command(client, "solid.box", { length: 10, width: 2, height: 2, corner: [8, 10, 0], body_name: "Stop" });
			await command(client, "solid.box", { length: 10, width: 2, height: 2, corner: [32, 1, 0], body_name: "Wall" });
			await run(client, "save", { path });
			const [swing, insert, free, reverse] = await checkMotion(path, {
				motions: [{ ...hinge, against: ["Wall", "Stop"] }, slide, { ...hinge, degrees: -90 }, { ...slide, by: [0, -10, 0] }],
			});
			assert.equal(swing!.kind, "motion");
			assert.equal(swing!.status, "warning");
			assert.match(swing!.detail, /Lid.*Stop.*18[.\d]*°/);
			assert.equal(swing!.point?.length, 3);
			assert.equal(insert!.status, "warning");
			assert.match(insert!.detail, /Lid.*Stop.*3 mm/);
			assert.equal(free!.status, "pass");
			assert.match(free!.detail, /positions/);
			assert.equal(reverse!.status, "pass");
		}));

	it("never passes a missing part, a move of zero length, or a motion already blocked at the start", () =>
		trial(async (client, path) => {
			await command(client, "solid.box", { length: 10, width: 2, height: 2, body_name: "Lid" });
			await command(client, "solid.box", { length: 10, width: 2, height: 2, corner: [9, 0, 0], body_name: "Stop" });
			await run(client, "save", { path });
			const rows = await checkMotion(path, { motions: [{ ...hinge, against: ["Gone"] }, { ...slide, by: [0, 0, 0] }, slide] });
			assert.deepEqual(
				rows.map(({ status }) => status),
				["unknown", "unknown", "warning"],
			);
		}));

	it("reports inconclusive clearance for mesh bodies the kernel can't intersect", () =>
		trial(async (client, path) => {
			await command(client, "solid.box", { length: 10, width: 10, height: 10 });
			await run(client, "export", { path: path + ".stl" });
			await run(client, "open", { path: path + ".stl" });
			await run(client, "save", { path });
			assert.equal((await checkMotion(path, { spaces: [slot] }))[0]!.status, "unknown");
		}));
});
