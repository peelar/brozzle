// A real workspace and slicer, no model provider, and only the local printer simulator.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, openMenu } from "../web/test/browser/launch.ts";
import { access, signInOwner } from "./access.ts";
import { until } from "./driver.ts";
import { createPrinter } from "./printer.ts";

test("queue a saved design without AI and send it once, only after approval", { timeout: 120000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-direct-"));
	let browser, printer, second, server;
	t.after(async () => {
		await browser?.close();
		if (server && server.exitCode === null && server.signalCode === null) {
			const exited = once(server, "exit");
			server.kill();
			await exited;
		}
		await printer?.close();
		await second?.close();
		rmSync(data, { recursive: true, force: true });
	});
	printer = await createPrinter("03000A000000005");
	browser = await launch();
	server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1", POLL_MS: "100", COHERE_HELPER: "" },
	});

	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	const folder = join(data, "workspaces", workspace);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Workshop", ...printer.address }] }));
	assert.ok((await access(origin, "/api/connection", {}, cookie)).ok);
	const source = JSON.parse(readFileSync(new URL("../web/verify/fixtures/plate.json", import.meta.url), "utf8"));
	const save = { name: "Mounting plate", kind: "one-off", design: null, base: null, source, request: crypto.randomUUID(), note: "Single mounting hole" };
	const saved = await access(origin, "/api/designs", save, cookie);
	assert.ok(saved.ok, await saved.text());

	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	page.setDefaultTimeout(12000);
	const [name, value] = cookie.split(";")[0].split("=");
	await page.context().addCookies([{ url: origin, name, value }]);
	const posts = [];
	page.on("request", (req) => {
		if (req.method() === "POST") posts.push(new URL(req.url()).pathname);
	});
	const button = (name) => page.getByRole("button", { name, exact: true });
	const shot = async (step) => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.BROZZLE_QUEUE_PROOF) {
			await page.screenshot({ path: join(process.env.BROZZLE_QUEUE_PROOF, "direct-queue-" + step + ".png"), fullPage: true, animations: "disabled" });
		}
	};

	await page.goto(origin + "/");
	await page.getByRole("heading", { name: "Connect AI" }).waitFor();
	assert.equal(await page.locator(".onboarding").count(), 0);
	await shot("welcome");
	await openMenu(page);
	await page.getByRole("link", { name: "Printing", exact: true }).click();
	await page.getByRole("link", { name: "New print" }).click();
	await page.getByRole("combobox", { name: "Printer", exact: true }).waitFor();
	await page.goto(origin + "/designs/mounting-plate?v=1");
	const target = page.getByRole("combobox", { name: "Printer", exact: true });
	await button("Send to printer").click();
	await page.waitForURL(/design=mounting-plate.*v=1/);
	assert.equal(await target.inputValue(), "1");
	await shot("single");
	assert.equal(printer.starts.length, 0);
	await button("Prototype").click();
	await button("PETG").click();
	await shot("prepare");
	await button("Slice").click();
	await button("Add to queue").waitFor({ timeout: 45000 });
	await page.getByRole("button", { name: "Layers", exact: true }).click();
	await page.getByText(/Layer \d+ of \d+/).waitFor();
	await shot("preview");
	const board = async () => (await (await page.request.get(origin + "/api/board")).json()).planned;
	assert.deepEqual(await board(), []);
	await button("Add to queue").click();
	await page.waitForURL(origin + "/prints");
	await button("Review print").waitFor();
	const held = await board();
	assert.equal(held.length, 1);
	assert.equal(held[0].state, "held");
	assert.equal(held[0].printer, "Workshop");
	assert.match(held[0].filament, /PETG/);
	assert.equal(printer.files.size, 0);
	assert.equal(printer.starts.length, 0);
	await shot("held");

	// Reloading must recover the held job and opening it must only request a decision.
	await page.reload();
	await button("Review print").click();
	await page.waitForURL(/\/prints\/[a-f0-9-]{36}$/);
	await button("Approve print").waitFor();
	await page.locator(".row", { hasText: /Printer.*Workshop/ }).waitFor();
	await page.locator(".row", { hasText: /Filament.*PETG.*AMS A2/ }).waitFor();
	await page.locator(".row", { hasText: /Layer.*0\.28 mm/ }).waitFor();
	await shot("review");
	assert.equal(printer.files.size, 0);
	assert.equal(printer.starts.length, 0);
	assert.ok(!posts.includes("/api/decisions"));
	await button("Approve print").click();
	await until("the simulator received the approved job", async () => printer.starts.length > 0, 20);
	await page.reload();
	await page.getByRole("link", { name: "Print history" }).waitFor();
	assert.equal(printer.starts.length, 1);
	assert.deepEqual(printer.starts[0].ams_mapping, [1]);
	assert.equal(posts.filter((path) => path === "/api/decisions").length, 1);
	assert.ok(!posts.includes("/api/messages"));

	const review = origin + "/api" + new URL(page.url()).pathname;
	await until("printing", async () => (await (await page.request.get(review)).json()).status === "printing");
	await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
	await until("finished", async () => (await (await page.request.get(origin + "/api/board")).json()).done[0]?.state === "completed");
	await page.goto(origin + "/prints");
	await page.locator(".column-picker button", { hasText: "Done" }).click();
	assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches));
	const done = page.getByRole("region", { name: "Done" });
	await done.getByText("Record outcome", { exact: true }).tap();
	await button("Worked").tap();
	await page.getByLabel("Outcome note").fill("The screw fits flush.");
	await page.getByLabel("I’m using this print of v1").check();
	await shot("outcome");
	await button("Save outcome").tap();
	await page.getByText("The screw fits flush.").waitFor();
	const version = done.getByRole("link", { name: "Mounting plate v1" });
	assert.match(await version.getAttribute("href"), /^\/prints\/history\//);
	assert.match(await done.innerText(), /PETG[\s\S]*0\.4 mm nozzle[\s\S]*prototype/);
	await done.getByText("In use · v1").waitFor();
	await shot("saved");
	const wide = await browser.newPage();
	await wide.context().addCookies([{ url: origin, name, value }]);
	await wide.setViewportSize({ width: 1280, height: 840 });
	await wide.goto(origin + "/designs/mounting-plate?v=1");
	const kept = wide.locator("p.meta", { hasText: "In use" }).getByRole("link", { name: "v1", exact: true });
	await kept.waitFor();
	await wide.locator("canvas[data-triangles]").first().waitFor();
	if (process.env.BROZZLE_QUEUE_PROOF) await wide.screenshot({ path: join(process.env.BROZZLE_QUEUE_PROOF, "in-use-wide.png"), animations: "disabled" });
	await wide.setViewportSize({ width: 390, height: 844 });
	await kept.scrollIntoViewIfNeeded();
	if (process.env.BROZZLE_QUEUE_PROOF) await wide.screenshot({ path: join(process.env.BROZZLE_QUEUE_PROOF, "in-use-phone.png"), animations: "disabled" });
	await version.tap();
	assert.equal(await page.getByRole("link", { name: "Open design" }).getAttribute("href"), "/designs/mounting-plate?v=1");
	await page.goto(origin + "/memories");
	await page.getByRole("switch", { name: "Use memories" }).waitFor();
	assert.doesNotMatch(await page.locator("main").innerText(), /Workshop memory|The screw fits flush/);
	await shot("memory");
	await page.goto(origin + "/prints");
	await page.locator(".column-picker button", { hasText: "Done" }).tap();
	await done.getByText("Outcome: Worked", { exact: true }).tap();
	await done.getByText("The screw fits flush.").waitFor();
	await done.getByText("Edit").tap();
	await done.getByRole("button", { name: "Forget this outcome" }).tap();
	await done.getByText("How did it turn out?").waitFor();
	await kept.waitFor({ state: "detached" });
	await wide.close();
	await shot("forgotten");
	assert.equal(printer.starts.length, 1);
	assert.ok(!posts.includes("/api/messages"));

	second = await createPrinter("03000A000000006");
	writeFileSync(
		join(folder, "printers.json"),
		JSON.stringify({
			next: 3,
			printers: [
				{ id: 1, name: "Workshop", ...printer.address },
				{ id: 2, name: "Garage", ...second.address },
			],
		}),
	);
	assert.ok((await access(origin, "/api/connection", {}, cookie)).ok);
	await until("both simulators are available", async () => (await (await page.request.get(origin + "/api/queue/printers")).json()).length === 2);
	await page.goto(origin + "/designs/mounting-plate?v=1");
	await button("Send to printer").click();
	const garage = page.getByRole("link", { name: "Garage", exact: true });
	await page.getByRole("link", { name: "Workshop", exact: true }).waitFor();
	await garage.waitFor();
	await shot("multiple");
	// Preview only must not stick on the next send.
	await page.getByRole("link", { name: "Preview only" }).click();
	await page.waitForURL(/design=mounting-plate.*v=1/);
	assert.equal(await target.inputValue(), "0");
	await page.goBack();
	await button("Send to printer").click();
	await garage.click();
	await page.waitForURL(/design=mounting-plate.*v=1/);
	assert.equal(await target.inputValue(), "2");
	assert.equal(second.starts.length, 0);
});
