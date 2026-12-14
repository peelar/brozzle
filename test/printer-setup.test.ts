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
const { printerSetup, rememberBrowser, signedInHere, studioBrowsers } = await import("../src/printer-setup.ts");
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

test("one owner sign-in authorizes repeated printer setup only in the initiating browser", async (t) => {
	const printer = await createPrinter("01P00A000000003");
	t.after(() => printer.close());
	printer.address.code = "abc12345";
	const { host, ports, ca } = printer.address;
	const { createAccount } = await import("../src/account.ts");
	const login = Promise.withResolvers<typeof owner>();
	const auth = createAccount({
		login: async (_provider, _type, interaction) => {
			interaction.notify!({ type: "device_code", verificationUri: "https://example.com", userCode: "TEST" } as never);
			return login.promise;
		},
		getAuth: async () => ({ auth: { apiKey: owner.access } }) as never,
	}, 60000, rememberBrowser);
	const browsers = studioBrowsers("https://studio.example");
	let cookie = "";
	const token = browsers.open({ headers: {} } as never, { setHeader: (_key: string, value: string) => { cookie = value; } } as never);
	assert.match(cookie, /^__Host-brozzle=.*HttpOnly; SameSite=Strict;.*Secure$/);
	assert.equal(browsers.read({ headers: { cookie: cookie.split(";")[0] } } as never), token);
	let refreshed = 0;
	const setup = printerSetup(async () => refreshed++, input => connectFromBrowser(input, () => ({ host, ports, ca })));
	await auth.signIn(token);
	assert.equal(auth.get(token).code?.value, "TEST");
	assert.equal(auth.get("another").code, undefined);
	assert.throws(() => auth.signIn("another"), /in progress/);
	assert.ok("error" in await setup(token, async () => assert.fail()));
	login.resolve(owner);
	await wait(0);
	assert.ok(signedInHere(token));
	assert.ok("error" in await setup("another", async () => assert.fail()));
	const connect = (code: string) => setup(token, async () => ({ host: "192.168.1.25", code, name: "Desk" }));
	assert.doesNotMatch(JSON.stringify(await setup(token, async () => { throw Error("secret"); })), /secret/);
	assert.ok("problem" in await connect("rejected"));
	assert.deepEqual(savedPrinters(), []);
	assert.deepEqual(await connect(printer.address.code), { name: "Desk" });
	assert.equal(refreshed, 1);
	assert.equal(savedPrinters().length, 1);
	assert.deepEqual(await connect(printer.address.code), { name: "Desk" });
	assert.equal(savedPrinters().length, 1);
	rememberBrowser(token, account("other"));
	assert.ok("error" in await connect(printer.address.code));
});

test("expired sessions and other accounts cannot configure printers", t => {
	const now = Date.now();
	rememberBrowser("known", owner);
	rememberBrowser("visitor", account("other"));
	assert.equal(signedInHere("visitor"), false);
	t.mock.method(Date, "now", () => now + 31 * 86400_000);
	assert.equal(signedInHere("known"), false);
});

test("rejects public, loopback and malformed addresses before discovery", async () => {
	for (const host of ["127.0.0.1", "169.254.169.254", "172.32.0.1", "10.1.2.999", "example.com", "::1"]) {
		const result = await connectFromBrowser({ host, name: "", code: "abcdefgh" }, () => assert.fail());
		assert.ok("problem" in result);
	}
});
