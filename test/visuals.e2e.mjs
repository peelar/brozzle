import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { register } from "./access.ts";

test("a saved enclosure, automatic checks and a fit result across clients", { timeout: 90000 }, async t => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-checks-"));
	// Exercise the real tool registry, transcript and UI with a deterministic provider response.
	const calls = [
		["show_checks", { design: "display-case", version: 1 }],
		["propose_fit_test", { design: "display-case", version: 1, parameter: "portWidth", widths: [12.1, 12.4, 12.7], height: 8, wall: 2.4 }],
	];
	const provider = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		const call = calls.shift();
		if (call) assert.ok(input.tools.some(tool => tool.function.name === call[0]));
		const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + calls.length, type: "function",
			function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { role: "assistant", content: "Try the narrowest opening first." };
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	t.after(() => provider.close());
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port + "/v1", PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1" },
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
	const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	await oneAtATime(() => withCad(async client => {
		await command(client, "parameters.change", { name: "portWidth", value: "12 mm" });
		await command(client, "solid.box", { length: 68, width: 44, height: 22 });
		await command(client, "solid.box", { corner: [2.4, 2.4, 2.4], length: 63.2, width: 39.2, height: 22, operation: "cut" });
		await command(client, "solid.box", { corner: [28, -1, 5], length: "portWidth", width: 5, height: 8, operation: "cut" });
		await writeVersion(client, { design: null, name: "Display case", kind: "product", note: "Rear shell with a USB-C opening." });
	}));
	const browser = await launch();
	t.after(() => browser.close());
	const tab = async width => {
		const page = await browser.newPage({ viewport: { width, height: 880 } });
		page.setDefaultTimeout(15000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		page.on("pageerror", e => console.error(e));
		await page.context().addCookies(cookie.split("; ").map(s => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		await page.goto(origin + "/designs/display-case?v=1");
		await page.getByText("Wall thickness").waitFor();
		return page;
	};
	const desktop = await tab(1160);
	await desktop.getByText("Locate on model").first().click();
	await desktop.locator("canvas[data-triangles]").waitFor();
	await desktop.evaluate(() => document.fonts.ready);
	const proof = async (page, name) => {
		if (process.env.PROOF) await page.screenshot({ path: join(process.env.PROOF, name + ".png") });
	};
	await proof(desktop, "checks");
	assert.ok(await desktop.getByText("Overhangs").isVisible());
	await desktop.getByText("Hide location").click();
	const phone = await tab(390);
	await desktop.getByText("Test an opening").click();
	await desktop.getByLabel("Opening width").selectOption("portWidth");
	await desktop.getByLabel("Opening height").fill("8");
	await desktop.getByLabel("Wall thickness").fill("2.4");
	await proof(desktop, "form");
	await desktop.getByText("Make strip").click();
	await phone.getByText("Prepare strip").waitFor();
	await proof(phone, "strip");
	await desktop.getByText("Prepare strip").click();
	await desktop.getByText("Fit strip · Display case", { exact: true }).waitFor();
	await desktop.getByText("Compare time and filament").click();
	await desktop.getByText("Whole part").waitFor({ timeout: 30000 });
	await proof(desktop, "compare");
	await desktop.getByRole("button", { name: "Prepare", exact: true }).click();
	await desktop.getByRole("link", { name: "G-code" }).waitFor({ timeout: 30000 });
	await proof(desktop, "sliced");
	await phone.getByText("I have the strip").click();
	await phone.getByText("None worked").click();
	await phone.getByText("All too narrow").waitFor();
	await phone.getByRole("button", { name: "Back", exact: true }).click();
	await phone.getByRole("button", { name: "B", exact: true }).click();
	await phone.getByText("12 → 12.6 mm", { exact: false }).waitFor();
	await phone.locator(".fit-test canvas[data-triangles]").waitFor();
	await phone.getByText("Show original width").click();
	await phone.getByText("Show proposed width").click();
	await phone.locator(".fit-test").evaluate(el => el.scrollIntoView({ block: "center" }));
	await proof(phone, "picked");
	const chat = await tab(1050);
	assert.ok((await chat.request.post(origin + "/api/token", { headers: { origin }, data: { key: crypto.randomUUID() } })).ok());
	const message = await chat.request.post(origin + "/api/messages", { headers: { origin }, multipart: { id: crypto.randomUUID(), text: "Check the case and test the cable opening." } });
	const session = await message.json();
	await chat.goto(origin + "/chats/" + session.chat);
	await chat.getByText("Try the narrowest opening first.").waitFor();
	await chat.getByText("Prepare strip").waitFor();
	await chat.reload();
	await chat.getByText("Prepare strip").waitFor();
	await chat.getByText("Overhangs").waitFor();
	await chat.setViewportSize({ width: 1050, height: 1040 });
	await proof(chat, "chat-fit");
	await chat.getByText("I have the strip").click();
	await chat.getByText("None worked").click();
	await chat.getByText("All too narrow").click();
	await chat.getByText("Try larger widths.").waitFor();
	await desktop.goto(origin + "/designs/display-case?v=1");
	await desktop.getByText("Test an opening").click();
	await desktop.getByLabel("Opening width").selectOption("portWidth");
	assert.equal(await desktop.getByRole("spinbutton", { name: "A", exact: true }).inputValue(), "13.1");
	await phone.getByText("Save v2").click();
	await phone.getByText("View v2").click();
	await phone.reload();
	await phone.getByText("B fit · 12.6 mm").waitFor();
	await proof(phone, "saved");
	const [design] = await (await desktop.request.get(origin + "/api/designs")).json();
	assert.equal(design.versions.length, 2);
	assert.equal(design.versions[0].parameters[0].value, 12.6);
	assert.deepEqual(design.fits.map(f => f.result.choice).sort(), ["B", "narrow"]);
});
