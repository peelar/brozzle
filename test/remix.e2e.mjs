import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { launch } from "../web/test/browser/launch.ts";
import { register } from "./access.ts";

test("repair an upload, move a hole and collect only the saved copy on another computer", { timeout: 120000 }, async t => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-remix-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1" },
	});
	t.after(async () => {
		const exited = once(server, "exit");
		server.kill();
		await exited;
		await rm(data, { force: true, recursive: true });
	});
	const [{ invitation }] = await once(server, "message");
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await register(origin, invitation);
	process.env.DATA_DIR = join(data, "workspaces", workspace);
	const { openCad, command, run } = await import("../src/cad.ts");
	const client = await openCad([data]);
	const path = join(data, "Plate.stl");
	try {
		await command(client, "solid.box", { corner: [0,0,0], length: 40, width: 20, height: 3 });
		for (const x of [8, 32]) await command(client, "solid.cylinder", { base: [x, 10, 0], radius: 2, height: 3, operation: "cut" });
		await run(client, "export", { path });
	} finally { await client.close(); }
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 1190, height: 900 }, reducedMotion: "reduce" });
	page.setDefaultTimeout(15000);
	await page.context().addCookies(cookie.split("; ").map(s => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
	const click = name => page.getByRole("button", { name, exact: true }).click();
	const proof = async name => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.PROOF) {
			await page.evaluate(() => document.fonts.ready);
			await page.screenshot({ path: join(process.env.PROOF, name + ".png"), fullPage: true });
		}
	};
	await page.goto(origin + "/remix");
	const file = page.getByLabel("Binary STL");
	const block = await readFile(new URL("../web/verify/fixtures/block.stl", import.meta.url));
	const dirty = Buffer.concat([block, block.subarray(84, 134)]);
	dirty.writeUInt32LE(block.readUInt32LE(80) + 1, 80);
	await file.setInputFiles({ name: "Bracket.stl", mimeType: "model/stl", buffer: dirty });
	await page.getByText(/1 duplicate/).waitFor();
	await click("Preview changes");
	await page.getByText("Show original").waitFor();
	await proof("mesh-repair");
	await file.setInputFiles(path);
	await page.getByRole("combobox", { name: "Through-hole" }).selectOption("1");
	const x = page.getByRole("spinbutton", { name: "X", exact: true });
	await x.fill("8");
	await click("Preview changes");
	await page.locator(".remix-root .note-error:not(:empty)").waitFor();
	await x.fill("35");
	await page.getByRole("spinbutton", { name: "Diameter" }).fill("5");
	await click("Preview changes");
	await click("Show original");
	await click("Show preview");
	await page.getByLabel("New design name").fill("Mounting plate");
	await proof("plate-remix");
	await page.setViewportSize({ width: 390, height: 844 });
	await proof("plate-mobile");
	await click("Save a copy");
	await page.waitForURL(/\/designs\/mounting-plate/);
	const saved = page.url();
	await page.locator(".stage-picture img").first().waitFor();
	await proof("design-initial");
	await page.setViewportSize({ width: 320, height: 640 });
	await proof("design-narrow");
	await page.setViewportSize({ width: 390, height: 844 });
	await page.getByText("Design checks", { exact: false }).first().waitFor();
	assert.equal(await page.getByText("Test an opening").isVisible(), false);
	await page.locator(".geometry-checks summary").click();
	await page.getByText("Test an opening").waitFor();
	await click("Design actions");
	await page.getByText("Repair & remix", { exact: true }).click();
	await page.getByRole("combobox", { name: "Through-hole" }).selectOption("1");
	assert.equal(await x.inputValue(), "35");
	await page.goto(saved);
	await click("Send to printer");
	await page.getByText("Pair a computer").waitFor();
	await proof("send-setup");
	await page.getByText("Pair a computer").click();
	await click("Pair computer");
	await page.getByLabel("Computer name").fill("Workshop");
	await click("Create token");
	const token = await page.getByLabel("Pairing token").inputValue();
	await click("Done");
	await page.getByText(/Workshop · Waiting/).waitFor();
	await page.goto(saved);
	await click("Send to printer");
	await click("Send STL");
	await page.getByText("Waiting for pickup", { exact: true }).waitFor();
	const inbox = join(data, "inbox");
	const slicer = process.env.BROZZLE_TEST_PRUSASLICER;
	const { stdout } = await promisify(execFile)(process.execPath, ["scripts/connector.ts", "--once"], {
		env: { PATH: process.env.PATH, HOME: process.env.HOME, BROZZLE_STUDIO: origin, BROZZLE_CONNECTOR_TOKEN: token, BROZZLE_INBOX: inbox,
			...(slicer && { PRUSASLICER: slicer, PRUSASLICER_PROFILE: process.env.BROZZLE_TEST_PROFILE }) },
	});
	const id = stdout.match(/[a-f0-9-]{36}/)?.[0];
	assert.ok(id);
	assert.deepEqual(await readFile(join(inbox, id + ".stl")), await readFile(join(process.env.DATA_DIR, "designs/mounting-plate/v1/model.stl")));
	if (slicer) assert.match(await readFile(join(inbox, id + ".gcode"), "utf8"), /generated by PrusaSlicer/);
	await page.getByText(slicer ? "Sliced locally" : "STL saved locally", { exact: true }).waitFor();
	await proof("connector-delivery");
	await click("Close");
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	await proof("design-phone");
	await click("Design actions");
	await page.getByText("Repair & remix").waitFor();
	await proof("design-actions");
	await page.goto(origin + "/connections");
	await page.getByText("Mounting plate · v1").waitFor();
	if (process.env.PROOF) await page.locator("#connector").screenshot({ path: join(process.env.PROOF, "connector-settings.png") });
	await click("Disconnect computer");
	await click("Revoke token");
	await page.getByText("Pair computer").waitFor();
	assert.equal((await fetch(origin + "/connector/next", { headers: { authorization: "Bearer " + token } })).status, 401);
});
