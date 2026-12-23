import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

test("a saved enclosure, automatic checks and a fit result across clients", { timeout: 90000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-checks-"));
	// Exercise the real tool registry, transcript and UI with a deterministic provider response.
	const calls = [
		[
			"execute",
			{
				code: `await studio.show_checks({design:"display-case",version:1});
			await studio.propose_fit_test({design:"display-case",version:1,parameter:"portWidth",widths:[12.1,12.4,12.7],height:8,wall:2.4});
			return "Ready"`,
			},
		],
	];
	let reply = "Try the narrowest opening first.";
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-5.6-sol" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		const call = input.tools && calls.shift();
		if (call) assert.ok(input.tools.some((tool) => tool.function.name === call[0]));
		const delta = call
			? {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + crypto.randomUUID(), type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }],
				}
			: { role: "assistant", content: reply };
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	t.after(() => provider.close());
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: {
			OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port + "/v1",
			PATH: process.env.PATH,
			SOLIDCRAFT: process.env.SOLIDCRAFT,
			DATA_DIR: data,
			PORT: "0",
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
	const { oneAtATime, withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	await oneAtATime(() =>
		withCad(async (client) => {
			await command(client, "parameters.change", { name: "portWidth", value: "12 mm" });
			await command(client, "solid.box", { length: 68, width: 44, height: 22 });
			await command(client, "solid.box", { corner: [2.4, 2.4, 2.4], length: 63.2, width: 39.2, height: 22, operation: "cut" });
			await command(client, "solid.box", { corner: [28, -1, 5], length: "portWidth", width: 5, height: 8, operation: "cut" });
			await writeVersion(client, { design: null, name: "Display case", kind: "ongoing", note: "Rear shell with a USB-C opening." });
		}),
	);
	const browser = await launch();
	t.after(() => browser.close());
	const checks = (page) => page.locator(".geometry-checks summary");
	const tab = async (width) => {
		const page = await browser.newPage({ viewport: { width, height: 880 } });
		page.setDefaultTimeout(15000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		page.on("pageerror", (e) => console.error(e));
		await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		await page.goto(origin + "/designs/display-case?v=1");
		await checks(page).click();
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
	await phone.locator(".fit-test").evaluate((el) => el.scrollIntoView({ block: "center" }));
	await proof(phone, "picked");
	const chat = await tab(1050);
	assert.ok((await chat.request.post(origin + "/api/token", { headers: { origin }, data: { key: crypto.randomUUID() } })).ok());
	const message = await chat.request.post(origin + "/api/messages", {
		headers: { origin },
		multipart: { id: crypto.randomUUID(), text: "Check the case and test the cable opening." },
	});
	const session = await message.json();
	await chat.goto(origin + "/chats/" + session.chat);
	await chat.getByText("Try the narrowest opening first.").waitFor();
	await chat.getByText("Prepare strip").waitFor();
	await chat.reload();
	await chat.getByText("Prepare strip").waitFor();
	await checks(chat).click();
	await chat.getByText("Overhangs").waitFor();
	await chat.setViewportSize({ width: 1050, height: 1040 });
	await proof(chat, "chat-fit");
	await chat.setViewportSize({ width: 390, height: 880 });
	await chat.getByText("Prepare strip").scrollIntoViewIfNeeded();
	await proof(chat, "chat-fit-phone");
	await chat.setViewportSize({ width: 1050, height: 1040 });
	await chat.getByText("I have the strip").click();
	await chat.getByText("None worked").click();
	await chat.getByText("All too narrow").click();
	await chat.getByText("Try larger widths.").waitFor();
	await desktop.goto(origin + "/designs/display-case?v=1");
	await checks(desktop).click();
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
	assert.deepEqual(design.fits.map((f) => f.result.choice).sort(), ["B", "narrow"]);
	await verifyProject(desktop, phone, origin, proof);
	const [project] = await (await desktop.request.get(origin + "/api/projects")).json();
	reply = "The plug intersects the case. The mounting hole is blocked too.";
	calls.push([
		"execute",
		{ code: `return await studio.check_assembly(${JSON.stringify({ id: project.id, revision: project.revision, design: "display-case", version: 2 })})` },
	]);
	const response = await chat.request.post(origin + "/api/messages", {
		headers: { origin },
		multipart: {
			id: crypto.randomUUID(),
			chat: String(session.chat),
			text: "Check the assembly against the saved case.",
		},
	});
	assert.ok(response.ok());
	const link = chat.getByRole("link", { name: /E-paper calendar Assembly checks/ });
	await chat.getByText(reply, { exact: true }).waitFor();
	await chat.reload();
	await link.waitFor();
	assert.match(await link.innerText(), /2 to review/);
	await proof(chat, "project-chat");
	await link.click();
	await chat.locator(".project-scene canvas[data-imports='1']").waitFor();
	await chat.locator(".project-report .finding").first().waitFor();
});

// Reuse the two saved revisions, actual fit result and conversation from the enclosure.
async function verifyProject(desktop, phone, origin, proof) {
	const mesh = async () => (await desktop.request.get(origin + "/api/designs/display-case/v2/model.stl")).body();
	const before = await mesh();
	const click = (name, page = desktop) => page.getByRole("button", { name, exact: true }).click();
	const field = (name) =>
		["Fit test", "Access face", "Status"].includes(name)
			? desktop.getByRole("combobox", { name, exact: true })
			: desktop.getByRole("dialog").getByLabel(name, { exact: true });
	const save = async () => {
		await click("Save");
		await desktop.getByRole("dialog").waitFor({ state: "hidden" });
	};
	await desktop.getByRole("link", { name: "Projects", exact: true }).click();
	await click("New project");
	await field("Project name").fill("E-paper calendar");
	await click("Create project");
	await desktop.getByRole("heading", { name: "E-paper calendar" }).waitFor();
	await phone.goto(desktop.url());
	await click("Add design");
	await field("Requirement").fill("USB-C plug clears the rear wall");
	await field("Fit test").selectOption({ label: "portWidth · B fit · 12.6 mm · v1" });
	await save();
	await phone.getByText("Display case · v2").waitFor();
	await click("Link chat");
	await save();
	await desktop.getByRole("button", { name: "Unlink chat 1" }).waitFor();
	const add = async (name, variant, sizes) => {
		await click("Add part");
		await field("Part name").fill(name);
		await field("Exact variant").fill(variant);
		if (sizes) {
			await field("Dimension source").fill("Calipers");
			await field("Place in assembly").check();
			for (const [i, label] of ["Width", "Depth", "Height", "X", "Y", "Z"].entries()) await field(label).fill(String(sizes[i]));
		}
	};
	await add("Display board", "Rev B", [50, 28, 1.6, 9, 8, 5]);
	await field("Status").selectOption("owned");
	await click("Add hole");
	await field("Hole X").fill("3");
	await field("Hole Y").fill("3");
	await field("Diameter").fill("2.5");
	await save();
	await phone.getByText("1 × Display board").waitFor();
	await add("USB-C plug", "Straight · 1 m", [10, 14, 6, 29, -6, 6]);
	await field("Access face").selectOption("front");
	await field("Distance").fill("18");
	await save();
	await phone.getByText("1 × USB-C plug").waitFor();
	await add("Socket screw", "M2.5 × 8 mm");
	await field("Quantity").fill("4");
	await field("Estimated unit cost").fill("0.20 EUR");
	await click("Add supplier link");
	await field("Supplier link 2").fill("https://example.org/screws");
	await field("Supplier link").fill("https://example.com/fasteners");
	await save();
	await phone.getByText("4 × Socket screw").waitFor();
	await desktop.evaluate(() => document.fonts.ready);
	await proof(desktop, "project");
	await proof(phone, "project-phone");
	await phone.getByText("Shopping list", { exact: true }).click();
	assert.equal(await phone.getByText("1 × Display board").count(), 0);
	await phone.getByText("4 × Socket screw").waitFor();
	await proof(phone, "shopping");
	await click("Owned · Socket screw", phone);
	await phone.getByText("4 × Socket screw").waitFor({ state: "hidden" });
	await desktop.getByText("Assembly", { exact: true }).click();
	await desktop.locator(".project-scene canvas[data-triangles]").waitFor();
	await desktop.locator(".project-report .check-warning").first().waitFor();
	await proof(desktop, "assembly");
	await phone.goto(desktop.url());
	await phone.locator(".project-scene canvas[data-triangles]").waitFor();
	await phone.locator(".project-report .check-warning").first().waitFor();
	await proof(phone, "assembly-phone");
	await click("USB-C plug", desktop.locator(".project-placements"));
	await field("X").fill("20");
	await save();
	await phone.locator(".project-report .check-warning").nth(1).waitFor();
	await desktop.getByText("Overview", { exact: true }).click();
	await click("Add part");
	await desktop.getByRole("combobox", { name: "Start from" }).selectOption({ index: 1 });
	assert.equal(await field("Part name").inputValue(), "Display board");
	assert.equal(await field("Status").inputValue(), "needed");
	await click("Cancel");
	await click("Edit Display board");
	await desktop.locator('input[aria-label="STEP file"]').setInputFiles(fileURLToPath(new URL("../web/verify/fixtures/board.step", import.meta.url)));
	await desktop.getByText(/STEP attached/).waitFor();
	await field("Part name").fill("Controller");
	await field("Dimension source").fill("STEP model");
	assert.equal(await field("Width").inputValue(), "50");
	assert.equal(await field("Depth").inputValue(), "28");
	await desktop.getByText(/STEP attached/).evaluate((e) => e.scrollIntoView({ block: "center" }));
	await proof(desktop, "step-form");
	await save();
	await phone.locator(".project-scene canvas[data-imports='1']").waitFor();
	await phone.locator(".project-report .check-warning").first().waitFor();
	await proof(phone, "step-assembly");
	await desktop.getByText("portWidth · B fit · 12.6 mm · v1").waitFor();
	assert.deepEqual(await mesh(), before);
	assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
}
