import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";

const data = await mkdtemp(join(tmpdir(), "brozzle-scenes-"));
process.env.DATA_DIR = data;
after(() => rm(data, { force: true, recursive: true }));

const { listScenes, makeScene, scenePart } = await import("../src/scenes.ts");
const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
const { command } = await import("../src/cad.ts");
const { Refused } = await import("../src/portable.ts");

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

// A 40 × 30 × 20 tray open at the top, and a 40 × 30 × 2 lid printed beside it.
before(async () => {
	if (!hasCad) return;
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, body_name: "Tray", operation: "new" });
			await command(client, "solid.box", { corner: [2, 2, 2], length: 36, width: 26, height: 20, operation: "cut" });
			await command(client, "solid.box", { corner: [60, 0, 0], length: 40, width: 30, height: 2, body_name: "Lid", operation: "new" });
			await writeVersion(client, { design: null, name: "Tray", kind: "ongoing", note: "Tray and lid" });
		}),
	);
});

const card = (at: number[]) => ({ name: "Card", shape: "box", size: [20, 10, 1], color: "#ffffff", at: [at] });
const request = (more: object) => ({ design: "tray", version: 1, filament: "#336699", setting: "table", bought: [], ...more });
function boxOf(stl: Buffer) {
	const corners = Array.from({ length: stl.readUInt32LE(80) }, (_, i) =>
		[12, 24, 36].map((v) => [0, 4, 8].map((c) => stl.readFloatLE(84 + i * 50 + v + c))),
	).flat();
	const ends = (pick: (...values: number[]) => number) => [0, 1, 2].map((axis) => +pick(...corners.map((corner) => corner[axis]!)).toFixed(3));
	return [ends(Math.min), ends(Math.max)];
}

it("shows every saved body in its real size, placed and colored as asked", { skip: !hasCad }, async () => {
	const input = request({ bodies: [{ body: "Lid", color: "#ff0000", turn: { x: 1 }, at: [0, 40, 0] }], bought: [card([20, 15, 2])] });
	const { scene } = await makeScene(input, "task-1");
	assert.deepEqual(
		scene.printed.map(({ name, color }) => [name, color]),
		[
			["Tray", "#336699"],
			["Lid", "#ff0000"],
		],
	);
	assert.deepEqual(boxOf((await scenePart(scene.id, 0))!), [
		[0, 0, 0],
		[40, 30, 20],
	]);
	assert.deepEqual(boxOf((await scenePart(scene.id, 1))!), [
		[0, 40, 0],
		[40, 42, 30],
	]);
	// A quarter turn about X lays its layers along Y.
	assert.deepEqual(scene.printed[1]!.layers.map(Math.abs), [0, 1, 0]);
	assert.deepEqual(scene.warnings, []);
	// Replaying the call after a crash makes no second one.
	assert.equal((await makeScene(input, "task-1")).scene.id, scene.id);
	assert.equal((await listScenes()).length, 1);
	assert.equal(await scenePart(scene.id, 2), undefined);
});

it("says which bought part cuts into the print or floats", { skip: !hasCad }, async () => {
	const { scene } = await makeScene(
		request({
			bought: [
				{
					...card([20, 15, 1]),
					at: [
						[20, 15, 1],
						[20, 15, 12],
					],
				},
			],
		}),
	);
	assert.match(scene.warnings.join(" "), /Card 1 .*overlap by 200 mm³/);
	assert.match(scene.warnings.join(" "), /Card 2 is 8 mm away/);
	assert.ok(!scene.warnings.some((warning) => /Card 1 is/.test(warning)));
});

it("refuses bodies and versions that aren't saved", { skip: !hasCad }, async () => {
	await assert.rejects(makeScene(request({ bodies: [{ body: "Handle" }] })), /no body Handle/);
	await assert.rejects(makeScene(request({ version: 2 })), Refused);
	await assert.rejects(makeScene(request({ bought: [{ ...card([20, 15, 2]), labels: ["A", "B"] }] })), /1 places and 2 labels/);
});

it("shows the picture when the computer is short of memory", { skip: !hasCad }, async () => {
	// SolidCraft measures no distances then, and Linux may end it while it draws.
	const cad = process.env.SOLIDCRAFT;
	const short = join(data, "short-of-memory.mjs");
	await writeFile(
		short,
		`#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const cad = spawn(${JSON.stringify(cad ?? "solidcraft-cli")}, process.argv.slice(2), { stdio: ["pipe", "inherit", "ignore"] });
cad.on("exit", () => process.exit());
createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, params } = JSON.parse(line);
	if (params?.name === "screenshot") cad.kill("SIGKILL");
	else if (params?.arguments?.id === "inspect.clearance")
		console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "not enough available memory (241 MiB available, need at least 256 MiB) to continue inspect.clearance" }] } }));
	else cad.stdin.write(line + "\\n");
}).on("close", () => cad.stdin.end());
`,
		{ mode: 0o755 },
	);
	process.env.SOLIDCRAFT = short;
	try {
		const { scene, picture } = await makeScene(request({ bought: [card([20, 15, 12])] }));
		assert.equal(picture, undefined);
		assert.deepEqual(scene.warnings, ["Not every part could be checked for gaps."]);
		assert.ok(await scenePart(scene.id, 1));
	} finally {
		if (cad === undefined) delete process.env.SOLIDCRAFT;
		else process.env.SOLIDCRAFT = cad;
	}
});

it("brings plates that lie far apart together, each with the bought parts on it", { skip: !hasCad }, async () => {
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, body_name: "Case", operation: "new" });
			await command(client, "solid.box", { corner: [307, 0, 0], length: 40, width: 30, height: 2, body_name: "Lid", operation: "new" });
			const plates = [0, 307].map((x, i) => ({ number: i + 1, name: `Plate ${i + 1}`, area: [x - 25, -25, x + 281, 281] as [number, number, number, number] }));
			await writeVersion(client, { design: null, name: "Pair", kind: "ongoing", note: "Case and lid", plates });
		}),
	);
	const { scene } = await makeScene({ ...request({ bought: [card([327, 15, 2])] }), design: "pair" });
	const [box, lid] = [boxOf((await scenePart(scene.id, 0))!), boxOf((await scenePart(scene.id, 1))!)];
	// 4 mm apart, one behind the other.
	assert.deepEqual([box[0]![1]! - lid[1]![1]!, box[0]![0]], [4, lid[0]![0]]);
	assert.deepEqual(scene.bought[0]!.at, [[lid[0]![0]! + 20, lid[0]![1]! + 15, 2]]);
	assert.deepEqual(scene.warnings, []);
});
