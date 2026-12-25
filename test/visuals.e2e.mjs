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
			await studio.propose_fit_test({design:"display-case",version:1,label:"USB-C plug",parameter:"portWidth",widths:[12.1,12.4,12.7],height:8,wall:2.4});
			return "Ready"`,
			},
		],
	];
	let reply = "Try the narrowest opening first.";
	/** What the agent was told in its newest request. */
	let told = "";
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-5.6-sol" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		if (input.tools) told = JSON.stringify(input.messages);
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
	// A strip from before tests were labelled still works.
	const { createFit } = await import("../src/fit.ts");
	await createFit({ design: "display-case", version: 1, parameter: "portWidth", widths: [12.2, 12.6, 13], height: 8, wall: 2.4 });
	await desktop.reload();
	await phone.reload();
	await phone.getByRole("heading", { name: "Fit test · port width" }).waitFor();
	await phone.getByText("Slice test strip").waitFor();
	await proof(phone, "strip");
	await desktop.getByText("Slice test strip").click();
	await desktop.getByText("Fit strip · Display case", { exact: true }).waitFor();
	await desktop.getByText("Compare time and filament").click();
	await desktop.getByText("Whole part").waitFor({ timeout: 30000 });
	await proof(desktop, "compare");
	await desktop.getByRole("button", { name: "Slice", exact: true }).click();
	await desktop.getByRole("link", { name: "G-code" }).waitFor({ timeout: 30000 });
	await proof(desktop, "sliced");
	await phone.getByText("I’ve printed it").click();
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
	await chat.getByText("Slice test strip").waitFor();
	await chat.reload();
	await chat.getByText("Slice test strip").waitFor();
	await checks(chat).click();
	await chat.getByText("Overhangs").waitFor();
	await chat.setViewportSize({ width: 1050, height: 1040 });
	await proof(chat, "chat-fit");
	await chat.setViewportSize({ width: 390, height: 880 });
	await chat.getByText("Slice test strip").scrollIntoViewIfNeeded();
	await proof(chat, "chat-fit-phone");
	await chat.setViewportSize({ width: 1050, height: 1040 });
	await chat.getByText("I’ve printed it").click();
	await chat.getByText("None worked").click();
	await chat.getByText("All too narrow").click();
	await chat.getByText("Ask in the chat for a strip with wider openings.").waitFor();
	await desktop.goto(origin + "/designs/display-case?v=1");
	await checks(desktop).click();
	await desktop.getByRole("heading", { name: "Fit test · USB-C plug" }).waitFor();
	await phone.getByText("Save v2").click();
	await phone.getByText("View v2").click();
	await phone.reload();
	await phone.getByText("B fits · 12.6 mm").waitFor();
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
	const link = chat.getByRole("link", { name: /E-paper calendar Fit check/ });
	await chat.getByText(reply, { exact: true }).waitFor();
	await chat.reload();
	await link.waitFor();
	assert.match(await link.innerText(), /2 to review/);
	await proof(chat, "project-chat");
	await link.click();
	await chat.locator(".project-scene canvas[data-imports='1']").waitFor();
	await chat.locator(".project-report .finding").first().waitFor();

	// A chat started on the project's page belongs to it from its first message: the agent is told what the project
	// holds, and the fact it keeps there is in the project for the next chat.
	const fact = "The display is 61 mm wide.";
	reply = "Noted.";
	calls.push(["note_project", { project: project.id, text: fact, source: "You said" }]);
	await chat.getByRole("link", { name: "Chat about this project" }).click();
	await chat.locator(".chat .bar").getByRole("link", { name: "E-paper calendar" }).waitFor();
	await chat.getByLabel("Message", { exact: true }).fill(fact);
	await chat.getByRole("button", { name: "Send" }).click();
	await chat.waitForURL(/\/chats\/\d+$/);
	await chat.getByText("Noted in E-paper calendar: " + fact).waitFor();
	await chat.getByText(reply, { exact: true }).waitFor();
	for (const held of ["A calendar on the wall that runs for months on one charge.", "Display case", "Controller", "USB-C plug clears the rear wall"])
		assert.ok(told.includes(held), held);
	await proof(chat, "project-note");
	await chat.locator(".chat .bar").getByRole("link", { name: "E-paper calendar" }).click();
	await chat.getByRole("button", { name: "Chats (2)" }).waitFor();
	await chat.getByRole("button", { name: "Notes (1)" }).click();
	assert.equal(await chat.locator(".project-notes li > div").innerText(), fact + "\n\nYou said");
	await proof(chat, "project-notes");
});

// Reuse the two saved revisions, actual fit result and conversation from the enclosure.
async function verifyProject(desktop, phone, origin, proof) {
	const mesh = async () => (await desktop.request.get(origin + "/api/designs/display-case/v2/model.stl")).body();
	const before = await mesh();
	const click = (name, page = desktop) => page.getByRole("button", { name, exact: true }).click();
	const field = (name) =>
		["Design", "Fit test", "Side to keep free", "Status"].includes(name)
			? desktop.getByRole("combobox", { name, exact: true })
			: desktop.getByRole("dialog").getByLabel(name, { exact: true });
	const save = async () => {
		await click("Save");
		await desktop.getByRole("dialog").waitFor({ state: "hidden" });
	};
	/** From the menu of the header's Add. */
	const addTo = async (what) => {
		await click("Add");
		await click(what);
	};
	const brief = "A calendar on the wall that runs for months on one charge.";
	await desktop.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Projects", exact: true }).click();
	await click("New");
	await click("Empty project");
	await field("Project name").fill("E-paper calendar");
	await field("What is it, and for whom?").fill(brief);
	await click("Create project");
	await desktop.getByRole("heading", { name: "E-paper calendar" }).waitFor();
	await desktop.getByText(brief).waitFor();
	const home = desktop.url();
	await phone.goto(home);
	// It moves here from the project it got when it was saved.
	await addTo("Design");
	assert.equal(await field("Design").locator("option:checked").innerText(), "Display case");
	await desktop.getByRole("dialog").locator("footer").getByRole("button", { name: "Move", exact: true }).click();
	await desktop.getByRole("dialog").waitFor({ state: "hidden" });
	// Kept at the version its fit test was made for. Left alone, it would follow the newest.
	await click("Edit Display case in this project");
	assert.equal(await field("Design").locator("option:checked").innerText(), "Display case · main version");
	await field("Design").selectOption({ label: "Display case · keep at v2" });
	await field("What it must do").fill("USB-C plug clears the rear wall");
	await field("Fit test").selectOption({ label: "port width · B fit · 12.6 mm · v1" });
	await save();
	await phone.getByText(/^Kept at v2 · /).waitFor();
	await phone.locator(".project-stage canvas[data-triangles]").waitFor();
	await addTo("Chat");
	await save();
	await click("Chats (1)");
	await desktop.getByRole("button", { name: "Take chat 1 out" }).waitFor();
	await click("Chats (1)");
	const add = async (name, variant, sizes) => {
		await addTo("Part to buy");
		await field("Part name").fill(name);
		await field("Exact variant").fill(variant);
		if (sizes) {
			await field("Where the sizes come from").fill("Calipers");
			await field("Place in the design").check();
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
	await field("Side to keep free").selectOption("front");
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
	// What arrived stays under Buy, ticked. The board was owned from the start.
	const owned = (name) => phone.getByRole("button", { name: "Owned · " + name, pressed: true });
	await owned("Display board").waitFor();
	await click("Owned · Socket screw", phone);
	await owned("Socket screw").waitFor();
	await proof(phone, "shopping");
	// The warnings are one closed line, which opens on the parts in place and what the check found.
	const warnings = desktop.getByRole("button", { name: /^Warnings \(\d+\)$/ });
	assert.equal(await warnings.getAttribute("aria-expanded"), "false");
	assert.equal(await desktop.locator(".project-scene").count(), 0);
	await warnings.click();
	await desktop.locator(".project-scene canvas[data-triangles]").waitFor();
	await desktop.locator(".project-report .check-warning").first().waitFor();
	await proof(desktop, "assembly");
	// A link to the check, as the agent gives, opens the line.
	await phone.goto(home + "?view=assembly&pin=display-case.v2");
	await phone.locator(".project-scene canvas[data-triangles]").waitFor();
	await phone.locator(".project-report .check-warning").first().waitFor();
	await proof(phone, "assembly-phone");
	await click("Edit USB-C plug");
	await field("X").fill("20");
	await save();
	await phone.locator(".project-report .check-warning").nth(1).waitFor();
	// Moving a part checks again without closing the line.
	await desktop.locator(".project-report .check-warning").nth(1).waitFor();
	await addTo("Part to buy");
	await desktop.getByRole("combobox", { name: "Start from" }).selectOption({ index: 1 });
	assert.equal(await field("Part name").inputValue(), "Display board");
	assert.equal(await field("Status").inputValue(), "needed");
	await click("Cancel");
	await click("Edit Display board");
	await desktop.locator('input[aria-label="STEP file"]').setInputFiles(fileURLToPath(new URL("../web/verify/fixtures/board.step", import.meta.url)));
	await desktop.getByText(/STEP file attached/).waitFor();
	await field("Part name").fill("Controller");
	await field("Where the sizes come from").fill("STEP model");
	assert.equal(await field("Width").inputValue(), "50");
	assert.equal(await field("Depth").inputValue(), "28");
	await desktop.getByText(/STEP file attached/).evaluate((e) => e.scrollIntoView({ block: "center" }));
	await proof(desktop, "step-form");
	await save();
	await phone.locator(".project-scene canvas[data-imports='1']").waitFor();
	await phone.locator(".project-report .check-warning").first().waitFor();
	await proof(phone, "step-assembly");
	await desktop.getByText("port width · B fit · 12.6 mm · v1").waitFor();
	assert.deepEqual(await mesh(), before);
	assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
}
