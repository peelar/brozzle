import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, it } from "node:test";
import { createStudio } from "./driver.ts";

const { data, ask, open, kill } = createStudio();
process.env.DATA_DIR = data;
after(() => rm(data, { force: true, recursive: true }));

const { answerFit, createFit, fitParameters, fitStl, getFit, listFits, onFitsChanged } = await import("../src/fit.ts");
const { listDesigns, oneAtATime, Stale, withCad, writeVersion } = await import("../src/designs.ts");
const { command, inspect, run } = await import("../src/cad.ts");
const { Refused } = await import("../src/portable.ts");
const request = { design: "case", version: 1, parameter: "opening", widths: [12.2, 12.6, 13], height: 8, wall: 2.4 };

it("rejects foreign paths, impossible dimensions and indistinguishable labels", async () => {
	for (const invalid of [
		{ design: "../other" },
		{ version: 1.5 },
		{ widths: [1, 2, 3] },
		{ widths: [12, 12.01, 12.1] },
		{ widths: [12, 13] },
		{ widths: [12, 12.1, 12] },
		{ wall: 0 },
		{ height: Infinity },
		{ widths: ["2", 4, 6] },
	])
		await assert.rejects(createFit({ ...request, ...invalid }), Refused);
	await assert.rejects(fitStl("../model"), Refused);
	await assert.rejects(answerFit({ id: "a".repeat(32), choice: "D" }), Refused);
	assert.deepEqual(await listFits(), []);
});

async function saveCase(name: string) {
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "parameters.change", { name: "opening", value: "12 mm" });
			await command(client, "parameters.change", { name: "derived", value: "2 * opening" });
			await command(client, "solid.box", { length: 30, width: 2.4, height: 22 });
			await command(client, "solid.box", { corner: [5, -1, 5], length: "opening", width: 5, height: 8, operation: "cut" });
			await writeVersion(client, { design: null, name, kind: "ongoing", note: "Original port" });
		}),
	);
}

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
it("models three labelled openings in one strip and applies a single result to the original parameter", { skip: !hasCad }, async () => {
	await saveCase("Case");
	assert.deepEqual(await fitParameters("case", 1), [{ name: "opening", value: 12 }]);
	await assert.rejects(createFit({ ...request, parameter: "unknown" }), Refused);
	await assert.rejects(createFit({ ...request, parameter: "derived" }), Refused);
	let changes = 0;
	const stop = onFitsChanged(() => changes++);
	const test = await createFit(request, "agent-task");
	assert.deepEqual(await createFit(request, "agent-task"), test);
	assert.equal(changes, 1);
	const strip = await fitStl(test.id);
	assert.equal(strip.length, 84 + 50 * strip.readUInt32LE(80));
	// Intersect the actual exported triangles with a horizontal line through the openings.
	const edges = new Set<number>();
	for (let i = 84; i < strip.length; i += 50) {
		const vertices = [i + 12, i + 24, i + 36].map((offset) => [0, 4, 8].map((axis) => strip.readFloatLE(offset + axis)));
		if (vertices.every(([x]) => x === vertices[0][0]) && Math.min(...vertices.map((v) => v[2])) < 8.7 && Math.max(...vertices.map((v) => v[2])) > 8.7)
			edges.add(Number(vertices[0][0].toFixed(2)));
	}
	assert.deepEqual(
		[...edges].sort((a, b) => a - b),
		[0, 4.4, 16.6, 25.2, 37.8, 46, 59, 63],
	);
	const missed = await createFit(request);
	const stale = await createFit(request);
	const failed = await answerFit({ id: missed.id, choice: "narrow" });
	assert.equal(failed.result?.choice, "narrow");
	assert.equal(failed.result?.version, undefined);
	const answer = { id: test.id, choice: "B", material: "PLA" };
	const [saved, retry] = await Promise.all([answerFit(answer), answerFit(answer)]);
	assert.deepEqual(saved, retry);
	assert.equal(saved.result?.version, 2);
	assert.equal(saved.result?.material, "PLA");
	assert.equal(saved.result?.printer, undefined);
	await withCad(async (client) => {
		await run(client, "open", { path: join(data, "designs", "case", "v2", "model.sc") });
		const derived = (await inspect(client)).parameters.find((p) => p.name === "derived");
		assert.equal(derived?.expression, "2 * opening");
		assert.equal(derived?.value, 25.2);
	});
	assert.equal(changes, 5);
	stop();
	assert.deepEqual((await listDesigns()).find((item) => item.id === "case")!.versions.find((v) => v.number === 2)!.verification?.targets?.lengths, [
		{ name: "opening", value: 12.6 },
	]);
	assert.deepEqual(await fitParameters("case", 2), [{ name: "opening", value: 12.6 }]);
	assert.deepEqual(await fitParameters("case", 1), [{ name: "opening", value: 12 }]);
	await assert.rejects(answerFit({ ...answer, choice: "C" }), Stale);
	await assert.rejects(answerFit({ id: stale.id, choice: "A" }), Stale);
	await assert.rejects(createFit(request), Stale);
	assert.equal((await listFits("case")).length, 3);
	assert.equal((await listDesigns())[0].versions.length, 2);
	// A stop after committing the version, before updating the index, must never duplicate it.
	await writeFile(join(data, "fits", test.id + ".json"), JSON.stringify(test));
	assert.deepEqual(await getFit(test.id), saved);
	assert.deepEqual(await answerFit(answer), saved);
	assert.deepEqual(await readFile(join(data, "fits", test.id + ".stl")), strip);
	assert.equal((await listDesigns())[0].versions.length, 2);
});

it("recalls the result on the original strip, not another test of the same opening", { skip: !hasCad }, async (t) => {
	t.after(kill);
	await saveCase("Radio");
	await open({});
	const use = async (chat: string, tool: string, args: object) => {
		const result = await ask<{ text: string; isError: boolean }>("use", { chat, tool, args, userText: "Check the port." });
		assert.equal(result.isError, false, result.text);
		return JSON.parse(result.text);
	};
	const strip = () => use("Shell", "propose_fit_test", { ...request, design: "radio", label: "Aerial plug" });
	const first = await strip();
	const second = await strip();
	await ask("archive", { chat: "Shell" });
	const search = (query: string, filters = {}) => use("New", "search_threads", { design_id: "radio", query, ...filters });
	assert.match((await search("fit test")).threads[0]?.snippet ?? "", /no result/i);
	const missed = await answerFit({ id: first.id, choice: "narrow", printer: "Mini", material: "PETG" });
	const saved = await answerFit({ id: second.id, choice: "B", printer: "Core", material: "PLA" });
	assert.equal((await search("fit test", { printer: "Mini", material: "PLA" })).total, 0);
	assert.equal((await search("too narrow", { material: "PLA" })).total, 0);
	assert.match((await search("too narrow", { material: "PETG" })).threads[0].snippet, /Mini/);
	const [hit] = (await search("opening 12.6 mm", { printer: "Core", material: "PLA" })).threads;
	assert.ok(hit.archived);
	assert.match(hit.snippet, /Aerial plug.*B fit.*12\.6 mm/);
	const { entries } = await use("New", "read_thread", { thread_id: hit.thread_id, entry_id: hit.entry_id });
	assert.deepEqual(
		entries.flatMap(({ fit }: { fit?: typeof saved }) => fit ?? []),
		[missed, saved],
	);
});
