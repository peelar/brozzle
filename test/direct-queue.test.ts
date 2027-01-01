import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createPrinter } from "./printer.ts";

it("a saved version makes one held job across retries, only on the chosen printer and material", async (t) => {
	const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "direct-queue-")));
	const { hasSlicer } = await import("../src/profiles.ts");
	if (!hasSlicer()) {
		rmSync(data, { recursive: true });
		return t.skip("Install the slicer with npm run engines -- slicer");
	}
	const { directPrinters, preparePrint, enqueuePrint } = await import("../src/direct-queue.ts");
	const { board } = await import("../src/board.ts");
	const { getFile, pathOf, listJobs } = await import("../src/library.ts");
	const { ownConnection, readyPrinters, usePrinters } = await import("../src/printers.ts");
	const printer = await createPrinter("03000A000000004");
	writeFileSync(join(data, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Small one", ...printer.address }] }));
	usePrinters();
	t.after(async () => {
		rmSync(data, { force: true, recursive: true });
		usePrinters();
		await printer.close();
	});
	await readyPrinters(5000);
	const connection = ownConnection(true);
	const [choice] = directPrinters(connection);
	assert.equal(choice?.profile, "Bambu Lab A1 mini 0.4 nozzle");
	assert.deepEqual(directPrinters({ ...connection, step: "unreachable" }), []);
	const folder = join(data, "designs", "block");
	mkdirSync(join(folder, "v1"), { recursive: true });
	writeFileSync(join(folder, "design.json"), JSON.stringify({ name: "Block", kind: "one-off" }));
	writeFileSync(
		join(folder, "v1", "version.json"),
		JSON.stringify({
			number: 1,
			note: "",
			createdAt: new Date().toISOString(),
			size: [20, 20, 5],
			libraryFileId: null,
			parameters: [{ name: "opening", value: 12 }],
			verification: { engine: "SolidCraft", checks: [{ kind: "thickness", status: "warning", detail: "0.8 mm measured" }] },
		}),
	);
	copyFileSync("web/verify/fixtures/block.stl", join(folder, "v1", "model.stl"));

	const input = {
		request: crypto.randomUUID().replaceAll("-", ""),
		design: "block",
		version: 1,
		printer: 1,
		mode: "standard",
		filament: "PLA",
		supports: false,
	};
	await assert.rejects(preparePrint(connection, { ...input, design: "../block" }), /saved design/);
	await assert.rejects(preparePrint(connection, { ...input, printer: 2 }), /connected printer/);
	for (const preset of ["Generic PLA", "Generic PETG @BBL A1M", "../block"])
		await assert.rejects(preparePrint(connection, { ...input, preset }), /filament profile for this printer/);
	const { setFilamentDefault } = await import("../src/filaments.ts");
	const generic = choice.filaments.find(({ label }) => label === "Generic PLA")!;
	setFilamentDefault({ profile: choice.profile, type: "PLA", name: generic.name });
	const preview = await preparePrint(connection, input);
	assert.equal(preview.filament, generic.name);
	assert.equal(preview.status, "done");
	assert.equal(preview.direct?.material, "PLA");
	assert.match(preview.direct!.warnings.join(" "), /thin wall.*0\.8 mm/);
	assert.deepEqual(getFile(preview.libraryFileId!)!.facts?.warnings, preview.direct!.warnings);
	assert.deepEqual(await preparePrint(connection, input), preview);
	await assert.rejects(preparePrint(connection, { ...input, supports: true }), /Slice the design again/);
	const add = { request: crypto.randomUUID(), slice: preview.id, tray: 0 };
	await assert.rejects(enqueuePrint(connection, { ...add, tray: 1 }), /loaded PLA/);
	const path = pathOf(getFile(preview.libraryFileId!)!);
	const bytes = readFileSync(path);
	writeFileSync(path, "changed");
	await assert.rejects(enqueuePrint(connection, add), /library changed/);
	writeFileSync(path, bytes);
	assert.equal(listJobs().length, 0);
	const [first, second] = await Promise.all([enqueuePrint(connection, add), enqueuePrint(connection, { ...add, request: crypto.randomUUID() })]);
	assert.deepEqual(first, second);
	assert.deepEqual(await enqueuePrint(connection, add), first);
	assert.equal(listJobs().length, 1);
	const [job] = listJobs();
	assert.equal(job?.state, "held");
	assert.equal(job?.fileId, preview.libraryFileId);
	assert.equal(job?.id, first.queueItemId);
	assert.equal(board([]).planned.find(({ id }) => id === `queue-${first.queueItemId}`)?.fileId, preview.libraryFileId);
	assert.equal(JSON.parse(readFileSync(join(data, "slices.json"), "utf8"))[0].direct.queueItemId, first.queueItemId);

	await t.test("a design with several plates prints one plate at a time", async () => {
		const folder = join(data, "designs", "pair");
		mkdirSync(join(folder, "v1"), { recursive: true });
		writeFileSync(join(folder, "design.json"), JSON.stringify({ name: "Pair", kind: "one-off" }));
		const plates = ["Tray", "Lid"].map((name, index) => ({ number: index + 1, name, area: [index * 307.2, 0, index * 307.2 + 256, 256], size: [20, 20, 5] }));
		const version = { number: 1, note: "", createdAt: new Date().toISOString(), size: [327.2, 20, 5], libraryFileId: null, plates };
		writeFileSync(join(folder, "v1", "version.json"), JSON.stringify(version));
		copyFileSync("web/verify/fixtures/block.stl", join(folder, "v1", "plate-2.stl"));
		const pair = { ...input, design: "pair", request: crypto.randomUUID() };
		await assert.rejects(preparePrint(connection, pair), /Choose a plate/);
		await assert.rejects(preparePrint(connection, { ...pair, plate: 3 }), /Choose a plate/);
		await assert.rejects(preparePrint(connection, { ...input, request: crypto.randomUUID(), plate: 1 }), /Choose a plate/);
		const lid = await preparePrint(connection, { ...pair, plate: 2 });
		assert.deepEqual([lid.status, lid.design, lid.direct!.title], ["done", { id: "pair", version: 1, plate: 2 }, "Pair v1 · Lid"]);
		const file = getFile(lid.libraryFileId!)!;
		assert.deepEqual([file.name, file.facts!.source], ["pair-v1-plate-2.gcode.3mf", { design: "pair", version: 1, plate: 2 }]);
		await assert.rejects(preparePrint(connection, { ...pair, plate: 1 }), /Slice the design again/);
	});

	const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
	await t.test("a fit strip is a distinct, held print tied to its source version", { skip: !hasCad }, async () => {
		const { createFit } = await import("../src/fit.ts");
		const { designOf } = await import("../src/design-name.ts");
		const { listDesigns } = await import("../src/designs.ts");
		const test = await createFit({ design: "block", version: 1, parameter: "opening", widths: [12.2, 12.6, 13], height: 8, wall: 2.4 });
		const settings = { ...input, request: crypto.randomUUID(), fit: test.id };
		await assert.rejects(preparePrint(connection, { ...settings, request: input.request }), /Slice the design again/);
		await assert.rejects(preparePrint(connection, { ...settings, fit: "../file" }), /Invalid print settings/);
		mkdirSync(join(folder, "v2"));
		writeFileSync(
			join(folder, "v2", "version.json"),
			JSON.stringify({ number: 2, note: "", createdAt: new Date().toISOString(), size: [20, 20, 5], libraryFileId: null }),
		);
		await assert.rejects(preparePrint(connection, { ...settings, version: 2 }), /test from this design version/);
		const strip = await preparePrint(connection, settings);
		assert.equal(strip.status, "done");
		assert.doesNotMatch(strip.direct!.warnings.join(" "), /thin wall/);
		assert.equal(strip.fit, test.id);
		assert.match(strip.direct!.title, /Fit strip · Block v1 · 12.2 \/ 12.6 \/ 13 mm/);
		assert.deepEqual(await preparePrint(connection, settings), strip);
		assert.notEqual(strip.grams, preview.grams);
		const file = getFile(strip.libraryFileId!)!;
		assert.equal(file.name, `block-v1-fit-${test.id.slice(0, 8)}.gcode.3mf`);
		assert.deepEqual(strip.design, { id: "block", version: 1 });
		assert.equal(designOf(file.name, await listDesigns()), null, "approval must not show the full design in place of its test");
		const held = await enqueuePrint(connection, { request: crypto.randomUUID(), slice: strip.id, tray: 0 });
		const job = listJobs().find((j) => j.id === held.queueItemId);
		assert.equal(job?.state, "held");
		assert.equal(job?.fileId, file.id);
	});
	assert.equal(printer.files.size, 0);
	assert.equal(printer.starts.length, 0);
});
