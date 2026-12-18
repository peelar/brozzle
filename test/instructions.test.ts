import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";

const data = await mkdtemp(join(tmpdir(), "brozzle-instructions-"));
process.env.DATA_DIR = data;
after(() => rm(data, { force: true, recursive: true }));

const { designBodies, instructionPart, listInstructions, makeInstructions } = await import("../src/instructions.ts");
const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
const { command } = await import("../src/cad.ts");
const { Refused } = await import("../src/portable.ts");

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

// A 40 × 30 × 20 tray open at the top, and its 2 mm lid printed flat beside it with a 1 mm lip that drops inside.
before(async () => {
	if (!hasCad) return;
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, body_name: "Tray", operation: "new" });
			await command(client, "solid.box", { corner: [2, 2, 2], length: 36, width: 26, height: 20, operation: "cut" });
			await command(client, "solid.box", { corner: [60, 0, 0], length: 40, width: 30, height: 2, body_name: "Lid", operation: "new" });
			await command(client, "solid.box", { corner: [62.2, 2.2, 2], length: 35.6, width: 25.6, height: 1, operation: "join", targets: ["Lid"] });
			await writeVersion(client, { design: null, name: "Tray", kind: "ongoing", note: "Tray and lid" });
		}),
	);
});

const lid = (turn: object | undefined, at: number[], from?: string) => ({
	title: "Put on the lid",
	text: "Lip down.",
	parts: [{ body: "Lid", ...(turn && { turn }), at }],
	...(from && { from }),
});
const request = (step: object) => ({
	design: "tray",
	version: 1,
	title: "Tray",
	steps: [{ title: "Set down the tray", text: "Open side up.", parts: [{ body: "Tray" }] }, step],
});

it("reads the bodies as saved for printing", { skip: !hasCad }, async () => {
	const bodies = await designBodies("tray", 1);
	assert.deepEqual(
		bodies.map((b) => [b.name, b.min, b.size]),
		[
			["Tray", [0, 0, 0], [40, 30, 20]],
			["Lid", [60, 0, 0], [40, 30, 3]],
		],
	);
});

it("turns and places each real body and exports it where it sits assembled", { skip: !hasCad }, async () => {
	// Turned over about X, the lip faces down and sits inside the tray's 2 mm walls; the plate rests on the rim at 20 mm.
	const made = await makeInstructions(request(lid({ x: 2 }, [0, 0, 19], "top")), "task-1");
	assert.deepEqual(made.parts, [{ name: "Tray" }, { name: "Lid" }]);
	assert.equal(made.steps[1]!.from, "top");
	assert.equal(made.steps[1]!.warning, undefined);
	// Starts above the tray's top, at least 10 mm clear.
	assert.ok(made.steps[1]!.distance! >= 10);
	assert.deepEqual(await makeInstructions(request(lid({ x: 2 }, [0, 0, 19], "top")), "task-1"), made);
	const stl = await instructionPart(made.id, 1);
	assert.equal(stl.length, 84 + 50 * stl.readUInt32LE(80));
	const z: number[] = [];
	const x: number[] = [];
	for (let i = 84; i < stl.length; i += 50)
		for (const v of [12, 24, 36]) {
			x.push(stl.readFloatLE(i + v));
			z.push(stl.readFloatLE(i + v + 8));
		}
	assert.deepEqual(
		[Math.min(...x), Math.max(...x)].map((n) => +n.toFixed(3)),
		[0, 40],
	);
	assert.deepEqual(
		[Math.min(...z), Math.max(...z)].map((n) => +n.toFixed(3)),
		[19, 22],
	);
	assert.deepEqual(
		(await listInstructions()).map((i) => i.id),
		[made.id],
	);
	await assert.rejects(instructionPart(made.id, 2), Refused);
});

it("warns when the way in runs through another part", { skip: !hasCad }, async () => {
	const made = await makeInstructions(request(lid({ x: 2 }, [0, 0, 19], "bottom")), "task-2");
	assert.match(made.steps[1]!.warning ?? "", /Lid runs into Tray on the way in from the bottom/);
});

it("refuses overlaps, floating parts and bodies left out or made up", { skip: !hasCad }, async () => {
	// Not turned, the lip points up and the plate sinks 1 mm into the walls.
	await assert.rejects(makeInstructions(request(lid(undefined, [0, 0, 19], "top"))), /overlap/);
	await assert.rejects(makeInstructions(request(lid({ x: 2 }, [0, 0, 30], "top"))), /float|don't touch/);
	await assert.rejects(makeInstructions({ ...request(lid({ x: 2 }, [0, 0, 19])), steps: [request({}).steps[0]] }), /Every body needs a step: Lid/);
	await assert.rejects(makeInstructions(request({ title: "Screw", text: "", parts: [{ body: "Screw" }] })), /No such bodies: Screw/);
	await assert.rejects(makeInstructions({ ...request(lid({ x: 2 }, [0, 0, 19])), version: 2 }), Refused);
});
