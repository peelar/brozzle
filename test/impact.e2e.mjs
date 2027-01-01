import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

test("a revision compares its parent and can be sliced without reprinting the lid", { timeout: 90000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-revision-"));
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
	const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	const saved = await oneAtATime(() =>
		withCad(async (client) => {
			const save = (design, note) => writeVersion(client, { design, name: "Travel case", kind: "ongoing", note, ...(design && { from: 1 }) });
			const height = (mm) => command(client, "parameters.change", { name: "trayHeight", value: mm + " mm" });
			await height(12);
			await command(client, "solid.box", { body_name: "Tray", corner: [0, 0, 0], length: 48, width: 36, height: "trayHeight" });
			await command(client, "solid.box", { corner: [2, 2, 2], length: 44, width: 32, height: 24, operation: "cut" });
			await command(client, "solid.box", { body_name: "Lid", corner: [52, 0, 0], length: 48, width: 36, height: 2, operation: "new" });
			const { design } = await save(null, "Tray and lid.");
			await height(10);
			await save(design, "A shallower tray.");
			await height(18);
			return save(design, "A deeper tray for spare batteries.");
		}),
	);
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 1240, height: 890 } });
	page.setDefaultTimeout(15000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	page.on("pageerror", (e) => console.error(e));
	await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
	await page.goto(origin + "/designs/" + saved.design + "?v=3");
	const panel = page.locator(".revision-impact");
	const proof = async (name) => {
		if (!process.env.PROOF) return;
		await page.evaluate(() => document.fonts.ready);
		for (const width of [390, 1240]) {
			await page.setViewportSize({ width, height: 890 });
			if (["open", "estimates"].includes(name)) await panel.evaluate((el) => el.scrollIntoView({ block: "center" }));
			await page.screenshot({ path: join(process.env.PROOF, "impact-" + name + "-" + width + ".png") });
		}
	};
	await page.locator("canvas[data-triangles]").first().waitFor();
	await proof("closed");
	await panel.getByText("Changes since v1").click();
	await panel.getByText("12 → 18 mm").waitFor();
	const link = panel.getByRole("link", { name: "Tray only · STL" });
	await link.waitFor();
	await proof("open");
	const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
	const stl = await readFile(await download.path());
	assert.equal(createHash("sha256").update(stl.subarray(84)).digest("hex").slice(0, 12), saved.bodies.find((b) => b.name === "Tray").mesh);
	await panel.getByText("Compare time and filament").click();
	await panel.getByText("Difference").waitFor({ timeout: 30000 });
	await proof("estimates");
	await panel.getByText("Save as a new design").click();
	const dialog = page.getByRole("dialog");
	await dialog.waitFor();
	await proof("dialog");
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await page.waitForURL(/\/designs\/travel-case-v3-tray/);
	await page.getByText("48 × 36 × 18 mm").waitFor();
	await page.locator("canvas[data-triangles]").first().waitFor();
	await proof("tray");
	await page.getByRole("button", { name: "Send to printer" }).click();
	await page.getByRole("link", { name: "Preview only" }).click();
	await page.getByRole("button", { name: "Slice", exact: true }).click();
	await page.getByRole("link", { name: "G-code" }).waitFor({ timeout: 30000 });
	await proof("sliced");
});
