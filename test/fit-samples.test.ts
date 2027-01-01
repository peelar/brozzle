import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { after, it } from "node:test";
import { createStudio } from "./driver.ts";

const { data } = createStudio();
process.env.DATA_DIR = data;
after(() => rm(data, { force: true, recursive: true }));
const { createFit, fitStl, answerFit, listFits } = await import("../src/fit.ts");
const { oneAtATime, withCad, writeVersion, versionNumbers, versionFile } = await import("../src/designs.ts");
const { command } = await import("../src/cad.ts");
const { stlCorners } = await import("../src/project.ts");
const { printability } = await import("../src/printability.ts");
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const request = { design: "wheel", version: 1, parameter: "play", widths: [0.1, 0.2, 0.3], sample: { at: [4, 3, 2], size: [16, 14, 4], body: "Hub" } };

async function wheel(name: string, offset = 0, locked = false) {
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "parameters.change", { name: "play", value: "0.2 mm" });
			await command(client, "solid.box", { length: 24, width: 20, height: 12, corner: [offset, 0, 0], body_name: "Hub" });
			await command(client, "solid.cylinder", { base: [12 + offset, 10, -1], radius: "3 mm + play", height: 14, operation: "cut" });
			await command(client, "solid.box", { length: 30, width: 12, height: 2, corner: [offset, 40, 0], body_name: "Handle", operation: "new" });
			await writeVersion(client, {
				design: null,
				name,
				kind: "ongoing",
				note: "Wheel with a round bore",
				targets: locked ? { holes: [{ body: "Hub", x: 12 + offset, y: 10, diameter: 6.4 }] } : undefined,
			});
		}),
	);
}

it("cuts each stepped fit sample from the rebuilt model, even for small clearances", { skip: !hasCad }, async () => {
	await wheel("Wheel");
	const test = await createFit(request, "wheel-fit", "Wheel axle");
	assert.equal(test.original, 0.2);
	assert.deepEqual(test.sample, request.sample);
	assert.ok(test.sampleKey);
	assert.deepEqual(await createFit(request, "wheel-fit", "Wheel axle"), test);
	assert.deepEqual(await versionNumbers("wheel"), [1]);
	const stl = await fitStl(test.id);
	assert.ok(printability(stl, 0.4).every((check) => check.status === "pass"));
	// The A/B/C index is a separate low rail. Above it there are three cropped bores, each 4 mm high.
	const corners = stlCorners(stl);
	const radii = [Infinity, Infinity, Infinity];
	const levels = new Set<number>();
	for (let i = 0; i < corners.length; i += 3) {
		const x = corners[i],
			y = corners[i + 1],
			z = corners[i + 2];
		levels.add(z);
		if (y < 12) continue;
		const piece = Math.floor(x / 20);
		assert.ok(piece >= 0 && piece < 3);
		const dx = x - (piece + 0.5) * 20;
		const dy = y - 19;
		assert.ok(Math.abs(dx) <= 8 && Math.abs(dy) <= 7);
		radii[piece] = Math.min(radii[piece], Math.hypot(dx, dy));
	}
	assert.equal(Math.max(...levels), 4);
	assert.ok(levels.size > 2);
	for (const [i, radius] of radii.entries()) assert.ok(Math.abs(radius - (3 + request.widths[i])) < 0.01, `Actual radii ${radii.join(", ")}`);
	const chosen = await answerFit({ id: test.id, choice: "C" });
	assert.equal(chosen.result?.version, 2);
	assert.deepEqual((await versionFile("wheel", 2)).parameters, [{ name: "play", value: 0.3 }]);
	assert.deepEqual((await versionFile("wheel", 1)).parameters, [{ name: "play", value: 0.2 }]);
	assert.equal((await versionFile("wheel", 2)).bodies?.length, 2);
	await wheel("Moved wheel", 10);
	const moved = await createFit({ ...request, design: "moved-wheel", sample: { ...request.sample, at: [14, 3, 2] } });
	assert.equal(moved.sampleKey, test.sampleKey);
});

it("refuses ambiguous, empty, unchanging or malformed sections and protects the full brief", { skip: !hasCad }, async () => {
	await wheel("Locked", 0, true);
	const base = { ...request, design: "locked" };
	const sample = request.sample;
	for (const changed of [
		{ sample: { ...sample, body: undefined } },
		{ sample: { ...sample, body: "Unknown" } },
		{ sample: { ...sample, size: [10, 5] } },
		{ sample: { ...sample, at: [12, 23, Infinity] } },
		{ sample: { ...sample, size: [0, 1, 1] } },
		{ sample: { ...sample, at: [-30, 30, 0] } },
		{ sample: { ...sample, at: [1, 1, 2], size: [2, 2, 2] } },
		{ sample: null },
		{ widths: [0.2, 0.2, 0.3] },
		{ height: 3, wall: 2 },
	]) {
		await assert.rejects(createFit({ ...base, ...changed }), JSON.stringify(changed));
	}
	assert.equal((await listFits("locked")).length, 0);
	const test = await createFit(base);
	await assert.rejects(answerFit({ id: test.id, choice: "C" }), /Ø6.4.*Ø6.6/);
	assert.deepEqual(await versionNumbers("locked"), [1]);
	assert.equal((await listFits("locked"))[0].result, undefined);
});
