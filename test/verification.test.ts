import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { Verification } from "../src/api.ts";
import { analysis, command, inspect, measurePrintable, run } from "../src/cad.ts";
import { PRINTER } from "../src/presets.ts";
import { hasSlicer } from "../src/profiles.ts";
import { slice } from "../src/slicer.ts";
import { verify } from "../src/verification.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "brozzle-checks-")));
after(() => rmSync(data, { force: true, recursive: true }));
const { listDesigns, oneAtATime, withCad, writeVersion, stageVersion, versionFile, versionNumbers } = await import("../src/designs.ts");
const statuses = ({ checks }: Verification) => Object.fromEntries(checks.map(({ kind, status }) => [kind, status]));

describe("SolidCraft verification", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	it("retains requirements across revisions and checks the exact geometry of each save", () =>
		oneAtATime(() =>
			withCad(async (client) => {
				const design = { name: "Plate", kind: "one-off" as const, note: "" };
				await command(client, "parameters.add", { name: "span", expression: "40 mm" });
				await command(client, "parameters.add", { name: "half", expression: "span / 2" });
				await command(client, "solid.box", { length: "span", width: "half", height: 12 });
				await command(client, "solid.cylinder", { radius: 2, base: ["span - 8", 10, 0], height: 12, operation: "cut" });
				const targets = { x: 40, holes: [{ body: "Body1", x: 32, y: 10, diameter: 4 }], tolerance: 0.01 };
				const first = await writeVersion(client, { ...design, design: null, targets });
				assert.equal(statuses(first.verification).dimensions, "pass");
				assert.equal(statuses(first.verification).holes, "pass");

				// The rounded size shown in the library is still 40.0. The checks must see the real difference.
				await command(client, "parameters.change", { changes: { span: "40.04 mm" } });
				const fit = { id: "test", result: { at: new Date().toISOString(), choice: "B" as const } };
				const second = await writeVersion(client, { ...design, design: first.design, fit });
				assert.equal(second.size[0], 40);
				assert.deepEqual(second.verification.targets, targets);
				assert.equal(statuses(second.verification).dimensions, "warning");
				assert.equal(statuses(second.verification).holes, "warning");
				assert.match(second.verification.checks.find(({ kind }) => kind === "holes")!.detail, /32\.04/);
				assert.deepEqual((await versionFile(first.design, 2)).fit, fit);
				const [latest, original] = (await listDesigns())[0]!.versions;
				assert.ok(!("fit" in latest!));
				assert.deepEqual(original!.parameters, [{ name: "span", value: 40 }]);
				assert.deepEqual(original!.verification, first.verification);
				assert.deepEqual(latest!.verification, second.verification);

				const third = await writeVersion(client, { ...design, design: first.design, targets: {} });
				assert.equal(statuses(third.verification).dimensions, undefined);
				assert.equal(statuses(third.verification).holes, undefined);
			}),
		));

	it("keeps a candidate private during review and refuses to publish over a concurrent save", async () => {
		const design = { name: "Cover", kind: "ongoing" as const, note: "" };
		await withCad(async (client) => {
			await command(client, "solid.box", { length: 10, width: 10, height: 5 });
			const first = await oneAtATime(() => writeVersion(client, { ...design, design: null }));
			const next = { ...design, design: first.design };
			const staged = await oneAtATime(() => stageVersion(client, next));
			try {
				assert.deepEqual(await versionNumbers(first.design), [1]);
				await command(client, "solid.box", { length: 4, width: 4, height: 9, corner: [12, 0, 0] });
				const manual = await oneAtATime(() => writeVersion(client, next));
				assert.equal(manual.version, 2);
				await assert.rejects(oneAtATime(staged.publish), /changed/);
				assert.deepEqual(await versionNumbers(first.design), [2, 1]);
				assert.deepEqual((await versionFile(first.design, 2)).size, manual.size);
			} finally {
				await staged.discard();
			}
		});
	});

	it("flags an unsupported shelf even without CAD checks, until the slicer generates supports", { skip: !hasSlicer() }, () =>
		withCad(async (client, folder) => {
			await command(client, "solid.box", { length: 5, width: 15, height: 15 });
			await command(client, "solid.box", { length: 30, width: 15, height: 3, corner: [0, 0, 15], operation: "join" });
			const path = join(folder, "shelf.stl");
			await run(client, "export", { path });
			const model = readFileSync(path);
			const job = { printer: PRINTER, mode: "standard" as const, filament: "Generic PLA", plate: "Textured PEI Plate" };
			const bare = await slice(model, "shelf", job);
			assert.match(bare.facts.warnings!.join(" "), /overhang.*supports/);
			const supported = await slice(model, "shelf", { ...job, settings: { enable_support: "1" } });
			assert.doesNotMatch((supported.facts.warnings ?? []).join(" "), /overhang/);
			// Upside down the ledge lies on the plate. The CAD check measured the saved orientation, so it no longer counts.
			const verification = { engine: "SolidCraft", checks: [{ kind: "overhang" as const, status: "warning" as const, detail: "1 face beyond 45°" }] };
			const flipped = await slice(model, "shelf", { ...job, verification, rotation: [180, 0, 0] });
			assert.deepEqual(flipped.facts.rotation, [180, 0, 0]);
			assert.doesNotMatch((flipped.facts.warnings ?? []).join(" "), /overhang/);
			assert.match((await slice(model, "shelf", { ...job, verification })).facts.warnings!.join(" "), /overhang/);
			assert.equal(bare.facts.rotation, undefined);
		}),
	);

	it("locates a thin wall, an overhang and an overlap without changing the model", () =>
		withCad(async (client) => {
			await command(client, "solid.box", { length: 20, width: 10, height: 3 });
			await command(client, "solid.box", { length: 20, width: 10, height: 0.8, corner: [19, 0, 2.5] });
			const before = await inspect(client);
			const report = await verify(client, before.bodies, await measurePrintable(client));
			assert.deepEqual(statuses(report), { thickness: "warning", overhang: "warning", interference: "warning" });
			assert.match(report.checks[0]!.detail, /0\.8 mm/);
			assert.equal(report.checks[1]!.body, "Body2");
			assert.match(report.checks[2]!.detail, /5 mm³/);
			assert.equal(report.checks[2]!.point?.length, 3);
			// The colors of a check would cover those of the parts in later pictures.
			assert.equal((await analysis<{ active: string | null }>(client, "inspect.analysis", {})).active, null);
			assert.deepEqual(await inspect(client), before);
		}));

	it("does not claim a mesh passed analyses that require solid geometry", () =>
		withCad(async (client, folder) => {
			await command(client, "solid.box", { length: 20, width: 10, height: 3 });
			const path = join(folder, "plate.stl");
			await run(client, "export", { path });
			await run(client, "open", { path });
			const report = await verify(client, 1, await measurePrintable(client));
			assert.deepEqual(statuses(report), { thickness: "unknown", overhang: "unknown" });
		}));
});
