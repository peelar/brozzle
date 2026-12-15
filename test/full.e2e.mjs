// Built web app, real account server, native CAD and slicer, simulated printer only.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { launch } from "../web/test/browser/launch.ts";
import { createPrinter } from "./printer.ts";
import { until } from "./driver.ts";

test("from a private studio and code mode to a human approval and a shared copy", { timeout: 120000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-flow-"));
	const printer = await createPrinter("03000A000000003");
	const browser = await launch();
	const client = new Client({ name: "e2e", version: "1" });
	const startServer = (port) => fork(new URL("../src/server.ts", import.meta.url), [], {
		env: {
			...process.env,
			DATA_DIR: data,
			PORT: port,
			BROZZLE_DESKTOP: "1",
			OPEN_REGISTRATION: "1",
			POLL_MS: "100",
		},
	});
	let server = startServer("0");
	t.after(async () => {
		await client.close();
		await browser.close();
		const exited = once(server, "exit");
		server.kill();
		await exited;
		await printer.close();
		rmSync(data, { recursive: true, force: true });
	});
	const [{ invitation }] = await once(server, "message");
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	const other = await browser.newPage();
	for (const tab of [page, other]) {
		tab.setDefaultTimeout(12000);
		tab.on("pageerror", (error) => console.error(error.message));
	}
	async function signup(tab, code) {
		await tab.goto(origin + "/login");
		await tab.getByRole("button", { name: "Create account" }).click();
		await tab.getByLabel("Name", { exact: true }).fill("Maker");
		await tab.getByLabel("Email").fill(crypto.randomUUID() + "@example.org");
		await tab.getByLabel(/New password/).fill(crypto.randomUUID());
		if (code) await tab.getByLabel("Invitation code").fill(code);
		await tab.getByRole("button", { name: "Create account" }).click();
		await tab.waitForURL(origin + "/welcome");
		return (await (await tab.request.get(origin + "/access")).json()).workspace;
	}
	const id = await signup(page, invitation);
	const folder = join(data, "workspaces", id);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
	await page.getByText("Connect an agent", { exact: true }).click();
	await page.getByLabel("Agent name").fill("Test agent");
	await page.getByText("Create key").click();
	const key = await page.locator("#secret").innerText();
	await page.getByText("Test connection").click();
	await page.getByText(/Connected · search/).waitFor();
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + key } } }));
	const run = async (code) => {
		const start = performance.now();
		const result = await client.callTool({ name: "execute", arguments: { request_id: crypto.randomUUID(), code } });
		assert.equal(result.isError, false, result.content[0].text);
		console.log("execute", Math.round(performance.now() - start), "ms");
		return result.content;
	};
	const parts = await run(`
		await cad.newDesign("Sample");
		await cad.command("solid.box",{length:20,width:20,height:5});
		const volume=(await cad.measure()).total.volume_mm3;
		await cad.screenshot({view:"iso"});
		return {volume,saved:await designs.save("Sample","First version")};
	`);
	assert.equal(parts[1].type, "image");
	const { volume, saved } = JSON.parse(parts[0].text);
	assert.equal(volume, 2000);
	await page.goto(origin + "/agents");
	await page.locator('img[alt="Current model"]').waitFor();
	await page.waitForFunction(() => document.querySelector("img.preview")?.naturalWidth > 0);
	await page.getByText("See saved version").click();
	await page.getByText("Share link", { exact: true }).click();
	await page.waitForURL(/sharing/);
	await page.getByText("Create link").click();
	const url = await page.getByText("Sample · v1", { exact: true }).and(page.locator("a")).getAttribute("href");
	await other.goto(origin + url);
	await other.getByText("Sign in to save a copy").waitFor();
	await signup(other);
	await other.goto(origin + url);
	await other.getByText("Save a copy").click();
	await other.waitForURL(origin + "/designs/sample");
	await page.getByText("Revoke").click();
	await page.getByText("No links yet.", { exact: false }).waitFor();
	assert.equal((await other.request.get(origin + url.replace("/s/", "/shared/"))).status(), 404);
	await other.reload();
	await other.getByRole("heading", { name: "Sample", exact: true }).waitFor();
	const queued = await run(`
		const [{trays}] = await printers.status();
		const job = await slicer.slice({file_id:${saved.library_file_id},mode:"prototype",filament_presets:[trays[0].preset]});
		return await queue.add({library_file_id:job.library_file_id});
	`);
	const { queue_item_id } = JSON.parse(queued[0].text);
	const result = await client.callTool({ name: "request_print", arguments: { queue_item_id } });
	const approval = JSON.parse(result.content[0].text).url;
	await client.close();
	assert.equal(printer.files.size, 0);
	// Even a full server restart between the request and decision must not dispatch the job.
	const stopped = once(server, "exit");
	server.kill();
	await stopped;
	server = startServer(new URL(origin).port);
	assert.equal(String((await once(server, "message"))[0]), new URL(origin).port);
	assert.equal(printer.files.size, 0);
	await other.goto(approval);
	await other.getByText("No such print").waitFor();
	await page.goto(approval);
	await page.getByText("Approve print").click();
	await until("printer received one start", async () => printer.starts.length === 1, 20);
	await page.reload();
	assert.equal(printer.starts.length, 1);
	await page.goto(origin + "/connections");
	await page.getByText("Connect an agent").click();
	await page.getByRole("button", { name: "Revoke" }).click();
	await page.getByText("No agents connected yet.", { exact: false }).waitFor();
	await page.getByRole("link", { name: "Account" }).click();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await page.waitForURL(origin + "/login");
	assert.equal((await page.request.get(origin + "/api/designs")).status(), 401);
});
