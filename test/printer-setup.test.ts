import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createPrinter } from "./printer.ts";

const dir = mkdtempSync(join(tmpdir(), "setup-"));
process.env.DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { printerSetup } = await import("../src/printer-setup.ts");
const { connectFromBrowser, savedPrinters } = await import("../src/printers.ts");

test("workspace sessions can configure a printer without an AI account", async (t) => {
	const printer = await createPrinter("01P00A000000003");
	t.after(() => printer.close());
	printer.address.code = "abc12345";
	const { host, ports, ca } = printer.address;
	const token = crypto.randomUUID();
	let refreshed = 0;
	const setup = printerSetup(
		async () => refreshed++,
		(input) => connectFromBrowser(input, () => ({ host, ports, ca })),
	);
	assert.ok("error" in (await setup("", async () => assert.fail())));
	const connect = (code: string) => setup(token, async () => ({ host: "192.168.1.25", code, name: "Desk" }));
	assert.doesNotMatch(
		JSON.stringify(
			await setup(token, async () => {
				throw Error("secret");
			}),
		),
		/secret/,
	);
	assert.ok("problem" in (await connect("rejected")));
	assert.deepEqual(savedPrinters(), []);
	assert.deepEqual(await connect(printer.address.code), { name: "Desk" });
	assert.equal(refreshed, 1);
	assert.equal(savedPrinters().length, 1);
	assert.deepEqual(await connect(printer.address.code), { name: "Desk" });
	assert.equal(savedPrinters().length, 1);
});

test("rejects public, loopback and malformed addresses before discovery", async () => {
	for (const host of ["127.0.0.1", "169.254.169.254", "172.32.0.1", "10.1.2.999", "example.com", "::1"]) {
		const result = await connectFromBrowser({ host, name: "", code: "abcdefgh" }, () => assert.fail());
		assert.ok("problem" in result);
	}
});
