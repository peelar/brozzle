import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

test("repair an upload, move a hole and save the copy", { timeout: 120000 }, async (t) => {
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
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	process.env.DATA_DIR = join(data, "workspaces", workspace);
	const { openCad, command, run } = await import("../src/cad.ts");
	const client = await openCad([data]);
	const path = join(data, "Plate.stl");
	try {
		await command(client, "solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 3 });
		for (const x of [8, 32]) await command(client, "solid.cylinder", { base: [x, 10, 0], radius: 2, height: 3, operation: "cut" });
		await run(client, "export", { path });
	} finally {
		await client.close();
	}
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 1190, height: 900 }, reducedMotion: "reduce" });
	page.setDefaultTimeout(15000);
	await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
	const click = (name) => page.getByRole("button", { name, exact: true }).click();
	const proof = async (name) => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.PROOF) {
			await page.evaluate(() => document.fonts.ready);
			await page.screenshot({ path: join(process.env.PROOF, name + ".png"), fullPage: true });
		}
	};
	const adjust = async () => {
		await page.getByRole("link", { name: "Adjust", exact: true }).click();
		await page.getByRole("link", { name: "Scale or move a hole" }).click();
	};
	await page.goto(origin + "/open");
	const [chooser] = await Promise.all([page.waitForEvent("filechooser"), click("Choose a file")]);
	const plate = await readFile(path);
	const dirty = Buffer.concat([plate, plate.subarray(84, 134)]);
	dirty.writeUInt32LE(plate.readUInt32LE(80) + 1, 80);
	await chooser.setFiles({ name: "Plate.stl", mimeType: "model/stl", buffer: dirty });
	await page.getByText(/1 duplicate/).waitFor();
	await proof("mesh-repair");
	await click("Repair");
	await page.waitForURL("**/designs/plate-repaired?v=1");
	await adjust();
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
	// The rebuilt plate exposes named dimensions directly in Adjust.
	await page.getByRole("link", { name: "Adjust", exact: true }).click();
	assert.equal(await page.getByLabel("hole2X", { exact: true }).inputValue(), "35");
	assert.equal(await page.getByLabel("hole2Diameter", { exact: true }).inputValue(), "5");
	await page.goto(saved);
	await click("Send to printer");
	await page.getByRole("dialog", { name: "Send to printer" }).waitFor();
	await proof("send");
	await click("Close");
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	await proof("design-phone");
	await click("Design actions");
	await page.getByRole("button", { name: "Share", exact: true }).waitFor();
	assert.equal(
		await page
			.locator(".design-actions")
			.getByText(/repair|remix/i)
			.count(),
		0,
	);
	await proof("design-actions");
});
