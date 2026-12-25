// Built web app, real account server, native CAD and slicer, simulated printer only.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { launch, openMenu } from "../web/test/browser/launch.ts";
import { createPrinter } from "./printer.ts";
import { until } from "./driver.ts";
import { ownerCode } from "./access.ts";

test("from pairing and code mode to a human approval and a shared copy", { timeout: 120000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-flow-"));
	const printer = await createPrinter("03000A000000003");
	const browser = await launch();
	const token = crypto.randomUUID();
	const provider = createServer((request, response) => {
		if (request.url !== "/v1/chat/completions" || request.headers.authorization !== "Bearer " + token) return response.writeHead(401).end();
		response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	t.after(() => provider.close());
	const client = new Client({ name: "e2e", version: "1" });
	const startServer = (port) =>
		fork(new URL("../src/server.ts", import.meta.url), [], {
			env: {
				...process.env,
				DATA_DIR: data,
				OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port + "/v1",
				PORT: port,
				BROZZLE_DESKTOP: "1",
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
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	const other = await browser.newPage();
	for (const tab of [page, other]) {
		tab.setDefaultTimeout(12000);
		tab.on("pageerror", (error) => console.error(error.message));
	}
	/** Opens a pairing link, as from `npm run access -- pair` or Connect a device. */
	async function pair(tab, next = "/") {
		await tab.goto(`${origin}/login?next=${encodeURIComponent(next)}#code=${await ownerCode(server)}`);
		await tab.waitForURL(origin + next);
		if (next !== "/") return;
		await tab.getByRole("button", { name: "Continue with ChatGPT" }).waitFor();
		await tab.getByRole("link", { name: "Choose another provider" }).waitFor();
		assert.equal(await tab.getByText(/Connect an agent|Create key/).count(), 0);
		return (await (await tab.request.get(origin + "/access")).json()).workspace;
	}
	const id = await pair(page);
	await page.getByText("Step 1 of 2").waitFor();
	const folder = join(data, "workspaces", id);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
	assert.ok((await page.request.post(origin + "/api/connection", { headers: { origin }, data: {} })).ok());
	await page.goto(origin + "/welcome");
	await page.getByRole("heading", { name: "Connect AI" }).waitFor();
	await openMenu(page);
	await page.getByRole("link", { name: "Settings" }).click();
	await page.getByRole("button", { name: "More settings" }).click();
	await page.getByRole("link", { name: "MCP", exact: true }).click();
	await page.getByLabel("Agent name").fill("Test agent");
	const workspace = page.getByLabel("Allow projects, assembly checks, fit tests and remixes");
	assert.equal(await workspace.isChecked(), false);
	await workspace.check();
	if (process.env.PROOF) {
		await page.evaluate(() => document.fonts.ready);
		await page.screenshot({ path: join(process.env.PROOF, "mcp-permissions.png") });
	}
	await page.getByText("Create key").click();
	const key = await page.locator("#secret").innerText();
	await page.getByText("Test connection").click();
	await page.getByText(/Connected · search/).waitFor();
	await page.getByRole("button", { name: "Done", exact: true }).click();
	await page.getByLabel("Agent name").waitFor();
	await page.getByText("Design · Projects, checks and remixes · Print requests").waitFor();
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
		await cad.newDesign("Workbench clamp – adjustable mounting plate");
		await cad.command("parameters.change",{name:"plateWidth",value:"20 mm"});
		await cad.command("parameters.change",{name:"plate_length",value:"2 * plateWidth - 20 mm"});
		await cad.command("solid.box",{length:"plate_length",width:"plateWidth",height:5});
		const volume=(await cad.measure()).total.volume_mm3;
		await cad.screenshot({view:"iso"});
		return {volume};
	`);
	assert.equal(parts[1].type, "image");
	assert.equal(JSON.parse(parts[0].text).volume, 2000);
	// Projects shows the agent's draft while it is unsaved, with its picture, and the version once it is saved.
	await page.goto(origin + "/projects");
	const draft = page.locator(".project-drafts li", { hasText: "Workbench clamp" });
	await draft.getByText("Draft by Test agent", { exact: true }).waitFor();
	assert.ok(await draft.locator("img").evaluate((img) => img.decode().then(() => img.naturalWidth > 0)));
	const { saved } = JSON.parse((await run(`return {saved:await designs.save("Workbench clamp – adjustable mounting plate","First version")}`))[0].text);
	await page.getByRole("link", { name: /Workbench clamp/ }).click();
	await page.getByText("v1", { exact: true }).waitFor();
	await page.evaluate(() => document.fonts.ready);
	assert.ok((await page.locator(".design .bar").boundingBox()).height <= 64);
	assert.equal(await page.locator(".next-steps").evaluate((row) => new Set([...row.children].map((child) => child.offsetTop)).size), 1);
	assert.equal(await page.getByRole("button", { name: /Design version/ }).count(), 0);
	await page.getByRole("button", { name: "Design actions" }).click();
	await page.getByText("Share", { exact: true }).click();
	const sharing = page.getByRole("dialog", { name: "Share" });
	await sharing.getByRole("button", { name: "Create link" }).click();
	const url = await sharing.getByRole("link", { name: "All versions", exact: true }).getAttribute("href");
	// A link to one version lists its sizes, with a formula in words.
	const links = (data) => page.request.post(origin + "/links", { headers: { origin }, data });
	const { id: single } = await (await links({ design: "workbench-clamp-adjustable-mounting-plate", version: 1, days: 1 })).json();
	const visitor = await browser.newPage();
	await visitor.goto(origin + "/s/" + single);
	await visitor.locator(".row").first().waitFor();
	assert.deepEqual(await visitor.locator(".row").allTextContents(), ["plate width20 mm", "plate length2 * plate width - 20 mm"]);
	await visitor.close();
	await links({ revoke: single });
	await other.goto(origin + url);
	// A visitor who opens the link has nothing to go back to.
	await other.getByText("Sign in to save a copy").waitFor();
	assert.equal(await other.getByRole("link", { name: "Back" }).count(), 0);
	await other.getByText("Sign in to save a copy").click();
	await other.waitForURL(/\/login\?next=/);
	await other.getByRole("heading", { name: "Connect this browser" }).waitFor();
	await pair(other);
	await other.getByRole("link", { name: "Choose another provider" }).click();
	await other.getByRole("button", { name: "Other OpenAI API compatible" }).click();
	await other.getByLabel("API key", { exact: true }).fill(token);
	await other.getByRole("button", { name: "Check and save" }).click();
	await other.getByRole("button", { name: /Other OpenAI API compatible · Connected/ }).waitFor();
	await other.getByRole("link", { name: "New chat" }).click();
	// The printer is set up already, by the other device.
	await other.getByLabel("Message", { exact: true }).waitFor();
	await other.reload();
	await other.getByLabel("Message", { exact: true }).waitFor();
	// Both devices are the owner's, with the one agent key.
	assert.deepEqual(
		(await (await other.request.get(origin + "/settings")).json()).keys.map((key) => key.name),
		["Test agent"],
	);
	await other.goto(origin + url);
	await other.getByText("Save a copy").click();
	await other.waitForURL(new RegExp(origin + "/designs/workbench-clamp-adjustable-mounting-plate-"));
	// Reached from the studio's own page, the shared page leads back there.
	const copy = other.url();
	await other.goto(origin + url);
	await other.getByRole("link", { name: "Back" }).click();
	await other.waitForURL(copy);
	await sharing.getByRole("button", { name: "Revoke" }).click();
	await sharing.getByText("No links yet.").waitFor();
	assert.equal((await other.request.get(origin + url.replace("/s/", "/shared/"))).status(), 404);
	await other.reload();
	await other.getByRole("heading", { name: "Workbench clamp – adjustable mounting plate", exact: true }).waitFor();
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
	await other.goto(origin + "/account");
	await other.getByRole("region", { name: "Devices" }).waitFor();
	assert.equal(await other.getByRole("button", { name: "Disconnect", exact: true }).count(), 0);
	await other.getByRole("link", { name: "Agents", exact: true }).click();
	await other.getByRole("button", { name: /Other OpenAI API compatible · Connected/ }).click();
	const disconnect = other.getByRole("button", { name: "Disconnect", exact: true });
	await disconnect.click();
	await disconnect.waitFor({ state: "detached" });
	await other.getByRole("button", { name: "Other OpenAI API compatible", exact: true }).waitFor();
	await page.goto(approval);
	await page.getByText("Approve print").click();
	await until("printer received one start", async () => printer.starts.length === 1, 20);
	await page.reload();
	assert.equal(printer.starts.length, 1);
	await page.goto(origin + "/agents");
	await page.getByRole("heading", { name: "ChatGPT" }).waitFor();
	assert.equal(await page.getByText("Connect an agent").count(), 0);
	await page.goto(origin + "/account");
	await page.getByRole("button", { name: "More settings" }).click();
	await page.getByRole("link", { name: "MCP", exact: true }).click();
	await page.getByRole("button", { name: "Revoke" }).click();
	await page.getByText("No agents connected yet.", { exact: false }).waitFor();
	await page.getByRole("link", { name: "Devices", exact: true }).click();
	// This device signs the other out, then itself.
	await page.locator('button[data-do="revoke"]').click();
	await page.locator('button[data-do="revoke"]').waitFor({ state: "detached" });
	assert.equal((await other.request.get(origin + "/api/designs")).status(), 401);
	await page.locator('button[data-do="logout"]').click();
	await page.waitForURL(origin + "/login");
	assert.equal((await page.request.get(origin + "/api/designs")).status(), 401);
});
