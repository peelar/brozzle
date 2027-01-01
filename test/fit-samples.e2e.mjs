import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { createPrinter } from "./printer.ts";
import { until } from "./driver.ts";
import { access, signInOwner } from "./access.ts";

test("a workshop chat samples an actual circular bore, shows the slice and records the user’s choice", { timeout: 90000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-samples-"));
	// Exercise the real tool registry, transcript and UI with a deterministic provider response.
	const calls = [
		[
			"execute",
			{
				code: `return await studio.propose_fit_test({design:"axle-mount",version:1,label:"Axle clearance",parameter:"clearance",widths:[0.1,0.2,0.3],sample:{at:[4,3,2],size:[16,14,4]}})`,
			},
		],
	];
	const reply = "I cut three samples from the axle mount. Try each on the axle.";
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-5.6-sol" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		const call = input.tools && calls.shift();
		if (call) assert.ok(input.tools.some((tool) => tool.function.name === call[0]));
		const delta = call
			? {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + crypto.randomUUID(), type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }],
				}
			: { role: "assistant", content: input.tools ? reply : "Axle fit test" };
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	t.after(() => provider.close());
	const printer = await createPrinter("03000A000000005");
	t.after(() => printer.close());
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: {
			OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port + "/v1",
			PATH: process.env.PATH,
			SOLIDCRAFT: process.env.SOLIDCRAFT,
			DATA_DIR: data,
			PORT: "0",
			POLL_MS: "100",
			BROZZLE_DESKTOP: "1",
		},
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
	await mkdir(process.env.DATA_DIR, { recursive: true });
	await writeFile(join(process.env.DATA_DIR, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Workshop", ...printer.address }] }));
	assert.ok((await access(origin, "/api/connection", {}, cookie)).ok);
	const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "parameters.change", { name: "clearance", value: "0.2 mm" });
			await command(client, "solid.box", { length: 56, width: 20, height: 12 });
			await command(client, "solid.cylinder", { base: [12, 10, -1], radius: "3 mm + clearance", height: 14, operation: "cut" });
			await command(client, "solid.cylinder", { base: [46, 10, -1], radius: 2, height: 14, operation: "cut" });
			await writeVersion(client, { design: null, name: "Axle mount", kind: "ongoing", note: "Mount for a 6 mm axle." });
		}),
	);
	const browser = await launch();
	t.after(() => browser.close());
	const tab = async (width) => {
		const page = await browser.newPage({ viewport: { width, height: 890 } });
		page.setDefaultTimeout(20000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		return page;
	};
	const desktop = await tab(1240),
		phone = await tab(390);
	const post = (path, options) => desktop.request.post(origin + path, { headers: { origin }, ...options });
	assert.ok((await post("/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const { chat } = await (
		await post("/api/messages", { multipart: { id: crypto.randomUUID(), text: "Can I test the fit of my axle before printing the whole mount?" } })
	).json();
	const panel = (page) => page.getByRole("region", { name: "Fit samples" });
	const proof = async (page, step) => {
		if (!process.env.BROZZLE_SAMPLE_PROOF) return;
		await page.evaluate(() => document.fonts.ready);
		if (await panel(page).isVisible()) await panel(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
		await page.screenshot({ path: join(process.env.BROZZLE_SAMPLE_PROOF, "samples-" + step + "-" + page.viewportSize().width + ".png") });
	};
	await desktop.goto(origin + "/chats/" + chat);
	await desktop.getByText(reply).waitFor();
	await panel(desktop).locator("canvas[data-triangles]").waitFor();
	await proof(desktop, "chat");
	await phone.goto(origin + "/chats/" + chat);
	await panel(phone).locator("canvas[data-triangles]").waitFor();
	await proof(phone, "chat");
	await panel(desktop).getByText("Slice samples").click();
	await desktop.getByText("Fit samples · Axle mount", { exact: true }).waitFor();
	const button = (name) => desktop.getByRole("button", { name, exact: true });
	await desktop.getByRole("combobox", { name: "Printer", exact: true }).selectOption("1");
	await button("PETG").click();
	await desktop.getByText("Compare time and filament").click();
	await desktop.getByText("Whole part").waitFor({ timeout: 30000 });
	await proof(desktop, "compare");
	await desktop.getByRole("button", { name: "Slice", exact: true }).click();
	await button("Add to queue").waitFor({ timeout: 30000 });
	await proof(desktop, "sliced");
	const fit = async () => (await (await desktop.request.get(origin + "/api/designs")).json())[0].fits[0];
	const { id } = await fit();
	const forged = await post("/api/fits/result", { data: { id, job: "1234567", choice: "C" } });
	assert.equal(forged.status(), 400);
	await button("Add to queue").click();
	await button("Review print").click();
	await button("Approve print").waitFor();
	assert.equal(printer.starts.length, 0);
	await button("Approve print").click();
	const review = origin + "/api" + new URL(desktop.url()).pathname;
	await until("printing samples", async () => (await (await desktop.request.get(review)).json()).status === "printing");
	assert.equal((await fit()).jobs, undefined);
	await printer.say({ gcode_state: "FINISH", mc_percent: 100 });
	await until("completed test", async () => (await fit()).jobs?.length === 1);
	const [job] = (await fit()).jobs;
	assert.equal(job.material, "PETG");
	await desktop.goto(origin + "/designs/axle-mount?v=1");
	for (const page of [phone, desktop]) {
		await panel(page).getByText("I’ve printed it").click();
		await panel(page).getByText("Which sample fit best?").waitFor();
		await panel(page).getByLabel("Which print did you try?").selectOption(job.job);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await proof(page, "choose");
		await panel(page).getByText("None worked").click();
		await panel(page).getByText("All too tight").waitFor();
		await proof(page, "miss");
		await panel(page).getByRole("button", { name: "Back", exact: true }).click();
		await panel(page).getByRole("button", { name: "C", exact: true }).click();
		await panel(page).getByText("0.2 → 0.3 mm", { exact: false }).waitFor();
		await panel(page).locator("canvas[data-triangles]").waitFor();
		await panel(page).getByText("Show original part").click();
		await panel(page).getByText("Show proposed part").click();
		await proof(page, "preview");
	}
	await panel(phone).getByText("Save v2").click();
	for (const page of [phone, desktop]) {
		await panel(page).getByText("C fits · 0.3 mm", { exact: true }).waitFor();
		await panel(page).locator("canvas[data-triangles]").waitFor();
		await proof(page, "saved");
	}
	assert.deepEqual((await fit()).result.evidence, job);
	await panel(desktop).getByText("View v2").click();
	await desktop.waitForURL(/v=2/);
});
