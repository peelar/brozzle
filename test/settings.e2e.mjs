import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, openMenu } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

test("choose a ChatGPT model and manage memories across visits from workspace settings", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-settings-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, DATA_DIR: data, AGENT_MODEL: "", DESIGNER_MODEL: "", PORT: "0", BROZZLE_DESKTOP: "1", COHERE_HELPER: "" },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const [port] = await once(server, "message");
	const origin = "http://127.0.0.1:" + port;
	const { cookie, workspace } = await signInOwner(server, origin);
	// Connected to a ChatGPT plan, as a sign-in leaves it, so that Settings offers its models.
	const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } })).toString("base64url");
	const chatgpt = { type: "oauth", access: `x.${claims}.x`, refresh: "r", expires: Date.now() + 3600_000 };
	mkdirSync(join(data, "workspaces", workspace), { recursive: true });
	writeFileSync(join(data, "workspaces", workspace, "auth.json"), JSON.stringify({ credentials: { openai: chatgpt } }));
	const browser = await launch();
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
	page.setDefaultTimeout(7500);
	const [name, value] = cookie.split(";")[0].split("=");
	await page.context().addCookies([{ url: origin, name, value }]);
	const button = (name) => page.getByRole("button", { name, exact: true });
	const shot = async (step) => {
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		if (process.env.BROZZLE_SETTINGS_PROOF)
			await page.screenshot({ path: join(process.env.BROZZLE_SETTINGS_PROOF, "settings-" + step + ".png"), animations: "disabled" });
	};
	await page.goto(origin + "/designs");
	await openMenu(page);
	const menu = page.getByRole("dialog", { name: "Menu" });
	const settings = menu.getByRole("link", { name: "Settings", exact: true });
	await settings.waitFor();
	assert.equal(await menu.getByRole("link", { name: "Agents" }).count(), 0);
	assert.equal(await settings.evaluate((link) => !!link.closest("footer") && !!link.querySelector("svg") && !link.innerText.trim()), true);
	await shot("menu");
	await settings.click();
	await page.waitForURL(origin + "/devices");
	await menu.waitFor({ state: "detached" });
	await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
	const tabs = page.getByRole("navigation", { name: "Settings tabs" });
	const tab = (name) => tabs.getByRole("link", { name, exact: true });
	const more = button("More settings");
	const extra = (name) => page.getByRole("link", { name, exact: true });
	const primary = ["Devices", "Agents", "Printer"];
	await more.waitFor();
	assert.deepEqual(await tabs.getByRole("link").allTextContents(), primary);
	const model = page.getByRole("combobox", { name: "Conversation", exact: true });
	// The studio, and this browser joined to it with its sign-out. Alone, it is offered another device.
	const devices = page.getByRole("region", { name: "Devices" });
	await devices.getByText("In the Brozzle app on this Mac", { exact: true }).waitFor();
	const signedIn = devices.getByRole("list", { name: /^Signed in to / }).getByRole("listitem");
	assert.equal(await signedIn.count(), 1);
	await signedIn.getByText("This device", { exact: true }).waitFor();
	await signedIn.getByRole("button", { name: "Sign out", exact: true }).waitFor();
	// The settings cards share a left edge, including the ones mounted in shadow roots.
	const headingLeft = (name) => page.getByRole("heading", { name, exact: true, level: 2 }).evaluate((heading) => heading.getBoundingClientRect().left);
	const inset = await headingLeft("Connect a device");
	assert.equal(await headingLeft("Notifications on this device"), inset);
	assert.equal(await model.count(), 0);
	assert.equal(await page.getByText(/password/i).count(), 0);
	await shot("devices");
	await tab("Printer").click();
	assert.equal(await headingLeft("Printer"), inset);
	assert.equal(await headingLeft("MakerWorld"), inset);
	await shot("printer");
	// Links from before go to Devices.
	await page.goto(origin + "/account");
	await devices.waitFor();
	assert.equal(await tab("Devices").getAttribute("aria-current"), "page");
	await tab("Agents").click();
	await page.waitForURL(origin + "/agents");
	await model.waitFor();
	assert.equal(await headingLeft("Providers"), inset);
	assert.equal(await headingLeft("Default models"), inset);
	await button("ChatGPT Connected").click();
	await page.getByRole("region", { name: "ChatGPT" }).getByRole("button", { name: "Disconnect", exact: true }).waitFor();
	await button("Use another account").waitFor();
	await button("Other OpenAI API compatible").waitFor();
	await shot("agents");
	await more.click();
	await extra("Memories").waitFor();
	await extra("MCP").waitFor();
	await shot("more");
	await page.keyboard.press("Escape");
	await extra("MCP").waitFor({ state: "hidden" });
	assert.equal(new URL(page.url()).pathname, "/agents");
	assert.equal(await model.locator("option:checked").innerText(), "GPT-6.2 Sol (default) · For everyday designs");
	const designer = page.getByRole("combobox", { name: "Design", exact: true });
	assert.equal(await designer.locator("option:checked").innerText(), "GPT-6.3 Astra (default) · For complex designs");
	const fallback = page.getByRole("combobox", { name: "Fallback", exact: true });
	assert.equal(await fallback.locator("option:checked").innerText(), "None");
	for (const [id, design, fb] of [
		["chatgpt/gpt-6.1-terra", "chatgpt/gpt-6.2-astra", "chatgpt/gpt-6-sol"],
		["chatgpt/gpt-6.2-sol", "chatgpt/gpt-6.3-astra", ""],
	]) {
		await model.selectOption(id);
		await designer.selectOption(design);
		await fallback.selectOption(fb);
		await button("Save").click();
		await page.getByText(/^Saved\./).waitFor();
		await page.reload();
		assert.equal(await model.inputValue(), id);
		assert.equal(await designer.inputValue(), design);
		assert.equal(await fallback.inputValue(), fb);
	}
	await more.click();
	await extra("Memories").click();
	const enabled = page.getByRole("switch", { name: "Use memories" });
	await enabled.waitFor();
	assert.equal(await enabled.getAttribute("aria-checked"), "true");
	await page.getByText("No saved memories yet.").waitFor();
	assert.equal(await headingLeft("Use memories"), inset);
	const first = "I prefer rounded corners on storage trays.";
	const second = "Use PETG for outdoor parts.";
	for (const text of [first, second]) {
		await page.getByRole("button", { name: /^Add (first )?memory$/ }).click();
		await page.getByLabel("New memory").fill(text);
		await button("Save memory").click();
		await page.getByText(text, { exact: true }).waitFor();
	}
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await button("Edit memory").first().click();
	await page.getByRole("textbox", { name: "Edit memory" }).fill("Show dimensions in millimetres.");
	await button("Save memory").click();
	await page.getByText("Show dimensions in millimetres.").waitFor();
	await enabled.click();
	await page.getByRole("switch", { checked: false }).waitFor();
	await page.reload();
	await page.getByRole("switch", { checked: false }).waitFor();
	await page.getByText(/won’t save preferences or look up past chats/).waitFor();
	await shot("recall-off");
	assert.equal(await page.getByText(first).count(), 0);
	await button("Delete memory").last().click();
	const confirm = page.getByRole("dialog", { name: "Delete this memory?" });
	await confirm.getByText(`“${second}”`).waitFor();
	await shot("memory-delete");
	await confirm.getByRole("button", { name: "Delete", exact: true }).click();
	await page.getByText(second, { exact: true }).waitFor({ state: "detached" });
	await confirm.waitFor({ state: "detached" });
	await enabled.click();
	await page.getByRole("switch", { checked: true }).waitFor();
	await page.reload();
	await page.getByText("Show dimensions in millimetres.").waitFor();
	assert.equal(await button("Edit memory").count(), 1);
	await shot("memories");

	await more.click();
	await extra("MCP").click();
	await page.waitForURL(origin + "/mcp");
	await extra("MCP").waitFor({ state: "hidden" });
	await page.reload();
	await page.getByLabel("Agent name").waitFor();
	assert.equal(await headingLeft("Connect an agent"), inset);
	assert.equal(await headingLeft("Agent keys"), inset);
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	assert.ok(
		await more.evaluate((button) => {
			const strip = button.closest("nav").getBoundingClientRect();
			const active = button.getBoundingClientRect();
			return button.hasAttribute("data-active") && active.left >= strip.left - 1 && active.right <= strip.right + 1;
		}),
		"Opening a secondary Settings tab directly keeps its active indicator in view",
	);
	await shot("mcp");
	await more.click();
	assert.equal(await extra("MCP").getAttribute("aria-current"), "page");
	await page.keyboard.press("Escape");
	await extra("MCP").waitFor({ state: "hidden" });
	await page.setViewportSize({ width: 1280, height: 900 });
	await tab("MCP").waitFor();
	assert.equal(await more.count(), 0);
	assert.deepEqual(await tabs.getByRole("link").allTextContents(), [...primary, "Memories", "MCP"]);
	assert.equal(await tab("MCP").getAttribute("aria-current"), "page");
	await button("Set up Claude Desktop").click();
	assert.equal(await page.getByLabel("Agent name").inputValue(), "Claude Desktop");
	assert.equal(await page.getByLabel(/Allow projects/).isChecked(), false);
	assert.equal(await page.getByLabel(/Allow printer/).isChecked(), false);
	const download = page.waitForEvent("download");
	await page.getByRole("link", { name: "Download brozzle.mcpb" }).click();
	const extension = await download;
	assert.equal(extension.suggestedFilename(), "brozzle.mcpb");
	assert.deepEqual(readFileSync(await extension.path()), readFileSync(new URL("../web/dist/brozzle.mcpb", import.meta.url)));
	await button("Create key").click();
	await page.getByText(origin + "/mcp", { exact: true }).waitFor();
	await button("Test connection").click();
	await page.getByText(/Connected · search/).waitFor();
	await button("Done").click();
	await page.getByText("Claude Desktop", { exact: true }).waitFor();
	assert.equal(await page.locator("#secret").count(), 0);
	await button("Revoke").click();
	await page.getByText("No agents connected yet.").waitFor();
	await tab("Agents").click();
	await model.waitFor();
	await shot("desktop");
});
