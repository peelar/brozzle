import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createPrinter } from "./printer.ts";

const dir = mkdtempSync(join(tmpdir(), "setup-"));
process.env.DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
const { rememberOwner, identity, printerOwner } = await import("../src/auth.ts");
const { printerSetup } = await import("../src/printer-setup.ts");
const { connectFromBrowser, savedPrinters } = await import("../src/printers.ts");

const account = (user: string) => ({
	type: "oauth" as const, refresh: "", expires: 0,
	access: "x." + Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_user_id: user, chatgpt_account_id: "shared" } })).toString("base64url") + ".x",
});
const owner = account("owner");
rememberOwner(owner);

test("printer ownership survives switching chat accounts within a workspace", async () => {
	rememberOwner(account("other"));
	assert.equal(printerOwner(), identity(owner));
	assert.notEqual(printerOwner(), identity(account("other")));
	assert.equal(statSync(join(dir, "printer-owner")).mode & 0o777, 0o600);
});

test("only a fresh private verification can save a printer, once", async (t) => {
	const printer = await createPrinter("01P00A000000003");
	t.after(() => printer.close());
	printer.address.code = "abc12345";
	const { host, ports, ca } = printer.address;
	let finish!: (value: typeof owner) => void;
	let refreshed = 0;
	const setup = printerSetup(async () => refreshed++, () => ({
		login: async (_provider, _type, interaction) => {
			interaction.notify!({ type: "device_code", verificationUri: "https://example.com", userCode: "TEST" } as never);
			return new Promise<typeof owner>(resolve => { finish = resolve; });
		},
	}), 60_000, input => connectFromBrowser(input, () => ({ host, ports, ca })));
	const empty = async () => ({});
	const begin = async () => {
		const result = await setup("begin", "", empty);
		assert.ok("token" in result && result.token);
		return result.token;
	};
	const bad = await begin();
	assert.match(JSON.stringify(await setup("status", bad, empty)), /TEST/);
	assert.doesNotMatch(JSON.stringify(await setup("status", "wrong", empty)), /TEST/);
	assert.ok("error" in await setup("connect", bad, empty));
	finish(account("other"));
	await wait(0);
	assert.ok("error" in await setup("status", bad, empty));
	const token = await begin();
	finish(owner);
	await wait(0);
	const connect = (code: string) => setup("connect", token, async () => ({ host: "192.168.1.25", code, name: "Desk" }));
	assert.doesNotMatch(JSON.stringify(await setup("connect", token, async () => { throw Error("secret"); })), /secret/);
	assert.ok("problem" in await connect("rejected"));
	assert.deepEqual(savedPrinters(), []);
	assert.deepEqual(await connect(printer.address.code), { name: "Desk" });
	assert.equal(refreshed, 1);
	assert.equal(savedPrinters().length, 1);
	assert.ok("error" in await connect(printer.address.code));
});

test("expired and cancelled tickets cannot be used", async () => {
	const setup = printerSetup(async () => {}, () => ({ login: async () => owner }), 20);
	for (const cancel of [true, false]) {
		const empty = async () => ({});
		const start = await setup("begin", "", empty);
		assert.ok("token" in start && start.token);
		if (cancel) await setup("cancel", start.token, empty);
		else await wait(40);
		assert.ok("error" in await setup("status", start.token, empty));
	}
});

test("rejects public, loopback and malformed addresses before discovery", async () => {
	for (const host of ["127.0.0.1", "169.254.169.254", "172.32.0.1", "10.1.2.999", "example.com", "::1"]) {
		const result = await connectFromBrowser({ host, name: "", code: "abcdefgh" }, () => assert.fail());
		assert.ok("problem" in result);
	}
});
