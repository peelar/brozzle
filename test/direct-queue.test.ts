import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createPrinter } from "./printer.ts";

it("a saved version makes one held job across retries, only on the chosen printer and material", async t => {
	const data = process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "direct-queue-"));
	const { hasSlicer } = await import("../src/profiles.ts");
	if (!hasSlicer()) {
		rmSync(data, { recursive: true });
		return t.skip("Install the slicer with npm run engines -- slicer");
	}
	const { directPrinters, preparePrint, enqueuePrint } = await import("../src/direct-queue.ts");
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
	writeFileSync(join(folder, "v1", "version.json"), JSON.stringify({ number: 1, note: "", createdAt: new Date().toISOString(), size: [20, 20, 5], libraryFileId: null }));
	copyFileSync("web/verify/fixtures/block.stl", join(folder, "v1", "model.stl"));

	const input = { request: crypto.randomUUID().replaceAll("-", ""), design: "block", version: 1, printer: 1, mode: "standard", filament: "PLA", supports: false };
	await assert.rejects(preparePrint(connection, { ...input, design: "../block" }), /saved design/);
	await assert.rejects(preparePrint(connection, { ...input, printer: 2 }), /connected printer/);
	const preview = await preparePrint(connection, input);
	assert.equal(preview.status, "done");
	assert.equal(preview.direct?.material, "PLA");
	assert.deepEqual(await preparePrint(connection, input), preview);
	await assert.rejects(preparePrint(connection, { ...input, supports: true }), /new preview/);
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
	assert.equal(JSON.parse(readFileSync(join(data, "slices.json"), "utf8"))[0].direct.queueItemId, first.queueItemId);
	assert.equal(printer.files.size, 0);
	assert.equal(printer.starts.length, 0);
});
