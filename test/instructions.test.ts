import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";

const data = await mkdtemp(join(tmpdir(), "brozzle-instructions-"));
process.env.DATA_DIR = data;
after(() => rm(data, { force: true, recursive: true }));

const { designBodies, instructionPart, listInstructions, makeInstructions, recordAssembly } = await import("../src/instructions.ts");
const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
const { command } = await import("../src/cad.ts");
const { Refused } = await import("../src/portable.ts");

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

// A 40 × 30 tray open at the top, and its 2 mm lid printed flat beside it with a 1 mm lip that drops inside.
const save = (design: string | null, height: number, note: string) =>
	oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height, body_name: "Tray", operation: "new" });
			await command(client, "solid.box", { corner: [2, 2, 2], length: 36, width: 26, height, operation: "cut" });
			await command(client, "solid.box", { corner: [60, 0, 0], length: 40, width: 30, height: 2, body_name: "Lid", operation: "new" });
			await command(client, "solid.box", { corner: [62.2, 2.2, 2], length: 35.6, width: 25.6, height: 1, operation: "join", targets: ["Lid"] });
			await writeVersion(client, { design, name: "Tray", kind: "ongoing", note });
		}),
	);
before(async () => {
	if (hasCad) await save(null, 20, "Tray and lid");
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

/** The corners of a part's triangles, three numbers each. */
async function corners(id: string, index: number) {
	const stl = await instructionPart(id, index);
	const points: number[][] = [];
	for (let i = 84; i < stl.length; i += 50) for (const v of [12, 24, 36]) points.push([0, 4, 8].map((axis) => stl.readFloatLE(i + v + axis)));
	return points;
}

it("lists what isn't printed, shows a bought part as its box and refuses a box far from everything", { skip: !hasCad }, async () => {
	// A 20 × 10 × 5 board on the tray's floor with two screws, then the lid with four more. One screwdriver does both.
	const steps = (at: number[]) => [
		request({}).steps[0],
		{
			title: "Lay in the board",
			text: "Port to the left.",
			parts: [],
			uses: [
				{ name: "Controller", boxes: [{ at, size: [20, 10, 5] }] },
				{ name: "M3 screw", count: 2 },
				{ name: "Screwdriver", tool: true },
			],
			from: "top",
		},
		{
			...lid({ x: 2 }, [0, 0, 19], "top"),
			uses: [
				{ name: "screwdriver", tool: true },
				{ name: "M3 screw", count: 4 },
			],
		},
	];
	const made = await makeInstructions({ ...request({}), steps: steps([4, 4, 2]) }, "task-3");
	assert.deepEqual(made.needs, [
		{ name: "Controller", quantity: 1 },
		{ name: "M3 screw", quantity: 6 },
		{ name: "Screwdriver", quantity: 1, tool: true },
	]);
	assert.deepEqual(made.parts, [{ name: "Tray" }, { name: "Controller", need: 0, size: [20, 10, 5] }, { name: "Lid" }]);
	assert.deepEqual(
		made.steps.map((step) => [step.parts, step.uses]),
		[
			[[0], undefined],
			[
				[1],
				[
					{ need: 0, count: 1 },
					{ need: 1, count: 2 },
					{ need: 2, count: 1 },
				],
			],
			[
				[2],
				[
					{ need: 2, count: 1 },
					{ need: 1, count: 4 },
				],
			],
		],
	);
	// The board starts above the tray's rim, as a body would.
	assert.ok(made.steps[1]!.distance! >= 18 + 10);
	const box = await corners(made.id, 1);
	assert.equal(box.length, 36);
	for (const [axis, low, high] of [
		[0, 4, 24],
		[1, 4, 14],
		[2, 2, 7],
	] as const) {
		assert.equal(Math.min(...box.map((point) => point[axis]!)), low);
		assert.equal(Math.max(...box.map((point) => point[axis]!)), high);
	}
	// Its faces look outwards: the triangles enclose the box's 1000 mm³ and not minus that.
	let volume = 0;
	for (let i = 0; i < box.length; i += 3) {
		const [a, b, c] = [box[i]!, box[i + 1]!, box[i + 2]!];
		volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
	}
	assert.equal(Math.round(volume), 1000);
	// The lid is still the real body.
	assert.ok((await corners(made.id, 2)).length > 36);

	await assert.rejects(makeInstructions({ ...request({}), steps: steps([4, 4, 60]) }), /box of Controller would be 40 mm away/);
	await assert.rejects(
		makeInstructions({ ...request({}), steps: [request({}).steps[0], { title: "Wait", text: "", parts: [] }, lid({ x: 2 }, [0, 0, 19])] }),
		/Step 2 puts nothing on/,
	);
});

it("keeps whether it went together until the person takes it back", { skip: !hasCad }, async () => {
	const [{ id }] = await listInstructions();
	const said = await recordAssembly({ id, result: "change", note: "  The lid   is tight. " });
	assert.deepEqual([said.result?.result, said.result?.note], ["change", "The lid is tight."]);
	assert.deepEqual((await listInstructions()).find((guide) => guide.id === id)?.result, said.result);
	assert.equal((await recordAssembly({ id, result: null })).result, undefined);
	for (const wrong of [{ id, result: "failed" }, { id: "0".repeat(32), result: "worked" }, { id: "../tray", result: "worked" }, null])
		await assert.rejects(recordAssembly(wrong), Refused);
});

it(
	"makes the instructions again for a version saved later, and says why when the shapes no longer go together",
	{ skip: !hasCad, timeout: 120_000 },
	async () => {
		const until = async <T>(look: () => Promise<T | undefined>) => {
			for (let tries = 0; tries < 240; tries++) {
				const found = await look();
				if (found !== undefined) return found;
				await new Promise((resolve) => setTimeout(resolve, 250));
			}
			throw new Error("The instructions weren't made again.");
		};
		const first = await makeInstructions(request(lid({ x: 2 }, [0, 0, 19], "top")), "task-5");
		await recordAssembly({ id: first.id, result: "worked", note: "" });
		// The same tray and lid again: the placements still hold, so v2 has its own instructions with its own shapes.
		await save("tray", 20, "The same again");
		const carried = await until(async () => (await listInstructions()).find((guide) => guide.version === 2));
		assert.notEqual(carried.id, first.id);
		assert.deepEqual([carried.title, carried.parts, carried.steps], [first.title, first.parts, first.steps]);
		// Nobody has put v2 together yet.
		assert.equal(carried.result, undefined);
		assert.deepEqual(await corners(carried.id, 1), await corners(first.id, 1));

		// A tray 5 mm taller: the lid placed at 19 mm would sink into its walls. The instructions stay with v2 and say why.
		await save("tray", 25, "Taller");
		const stale = await until(async () => (await listInstructions()).find((guide) => guide.stale));
		assert.equal(stale.id, carried.id);
		assert.equal(stale.stale!.version, 3);
		assert.match(stale.stale!.reason, /Lid and Tray overlap|Tray and Lid overlap/);
		assert.deepEqual(
			(await listInstructions()).filter((guide) => guide.version === 3),
			[],
		);
	},
);
