import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch, openMenu } from "../web/test/browser/launch.ts";
import { register } from "./access.ts";

test("choose a ChatGPT model and manage memories across visits from workspace settings", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-settings-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, DATA_DIR: data, AGENT_MODEL: "", PORT: "0", BROZZLE_DESKTOP: "1", COHERE_HELPER: "" },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const [{ invitation }] = await once(server, "message");
	const [port] = await once(server, "message");
	const origin = "http://127.0.0.1:" + port;
	const { cookie } = await register(origin, invitation);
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
	assert.equal(await menu.getByRole("link", { name: "Connections" }).count(), 0);
	assert.equal(await settings.evaluate((link) => !!link.closest("footer") && !!link.querySelector("svg") && !link.innerText.trim()), true);
	await shot("menu");
	await settings.click();
	await page.waitForURL(origin + "/account");
	await menu.waitFor({ state: "detached" });
	await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
	const tabs = page.getByRole("navigation", { name: "Settings tabs" });
	const tab = (name) => tabs.getByRole("link", { name, exact: true });
	for (const name of ["Account", "Connections", "Memories", "Integrations", "Sharing"]) await tab(name).waitFor();
	const model = page.getByLabel("ChatGPT subscription");
	await model.waitFor();
	await shot("account");
	await tab("Connections").click();
	await page.waitForURL(origin + "/connections");
	await page.getByRole("heading", { name: "Printer", exact: true }).waitFor();
	await shot("connections");
	await tab("Account").click();
	await page.waitForURL(origin + "/account");
	assert.equal(await model.locator("option:checked").innerText(), "GPT-6.2 Sol (default)");
	for (const id of ["gpt-6.1-terra", ""]) {
		await model.selectOption(id);
		await button("Save").click();
		await page.getByText(/^Saved\./).waitFor();
		await page.reload();
		assert.equal(await model.inputValue(), id);
	}
	await tab("Memories").click();
	const enabled = page.getByRole("switch", { name: "Use memories" });
	await enabled.waitFor();
	assert.equal(await enabled.getAttribute("aria-checked"), "true");
	const first = "I prefer rounded corners on storage trays.";
	const second = "Use PETG for outdoor parts.";
	for (const text of [first, second]) {
		await button("Add memory").click();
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
	assert.equal(await page.getByText(first).count(), 0);
	page.once("dialog", (dialog) => dialog.accept());
	await button("Delete memory").last().click();
	await page.getByText(second).waitFor({ state: "detached" });
	await enabled.click();
	await page.getByRole("switch", { checked: true }).waitFor();
	await page.reload();
	await page.getByText("Show dimensions in millimetres.").waitFor();
	assert.equal(await button("Edit memory").count(), 1);
	await shot("memories");

	await page.goto(origin + "/sharing");
	await page.getByRole("heading", { name: "Share a version" }).waitFor();
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	assert.equal(await tab("Sharing").getAttribute("aria-current"), "page");
	assert.ok(await tab("Sharing").evaluate((link) => {
		const strip = link.closest("nav").getBoundingClientRect();
		const active = link.getBoundingClientRect();
		return active.left >= strip.left - 1 && active.right <= strip.right + 1;
	}), "Opening a Settings link directly keeps its active tab in view");
	await shot("sharing");
});
