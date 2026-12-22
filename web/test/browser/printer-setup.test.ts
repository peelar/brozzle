import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { close, open } from "./fake-server.ts";
import { launch } from "./launch.ts";

test("printer setup works without AI, clears rejected codes and allows a second printer", async (t) => {
	const url = await open();
	t.after(close);
	const browser = await launch();
	t.after(() => browser.close());
	mkdirSync("screenshots", { recursive: true });
	for (const width of [390, 320, 1440]) {
		await fetch(url + "/fake/reset?empty=1");
		await fetch(
			url +
				"/fake/account?is=" +
				encodeURIComponent(
					JSON.stringify({
						signedIn: false,
						providers: [
							{ id: "chatgpt", name: "ChatGPT", auth: "oauth", connected: false },
							{ id: "openai-api", name: "OpenAI API", auth: "api-key", connected: false, api: { baseUrl: "https://api.openai.com/v1", modelId: "gpt-4.1" } },
						],
					}),
				),
		);
		await fetch(url + "/fake/connection?is=" + encodeURIComponent(JSON.stringify({ step: "unconfigured", printers: [] })));
		const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 400, hasTouch: width < 400 });
		page.setDefaultTimeout(6000);
		let attempts = 0;
		await page.route("**/api/printer-setup/*", async (route) => {
			const req = route.request();
			const action = req.url().split("/").pop();
			assert.equal(req.method(), "POST");
			assert.equal(action, "connect");
			assert.equal(req.headers().authorization, undefined);
			assert.deepEqual(req.postDataJSON(), { host: "192.168.1.25", code: "abcd1234", name: "Desk" });
			if (++attempts === 1) return route.fulfill({ json: { problem: "Check the code." } });
			const saved = { step: "ready", printers: [{ id: 1, name: "Desk", model: "P1S", state: "ready" }], slicer: true };
			await fetch(url + "/fake/connection?is=" + encodeURIComponent(JSON.stringify(saved)));
			return route.fulfill({ json: { name: "Desk" } });
		});
		await page.goto(url + "/printer");
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		await page.getByText("LAN Only Mode", { exact: true }).waitFor();
		await page.getByRole("link", { name: "Developer Mode" }).waitFor();
		await page.screenshot({ animations: "disabled", path: "screenshots/guide-" + width + ".png" });
		await button("Connect printer").click();
		await page.getByLabel("Printer IP address").fill("192.168.1.25");
		await page.getByLabel("Printer name").fill("Desk");
		const code = page.getByLabel("Access code", { exact: true });
		assert.equal(await code.getAttribute("type"), "password");
		await button("Check and save").scrollIntoViewIfNeeded();
		await page.screenshot({ path: "screenshots/setup-" + width + ".png" });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		for (let i = 0; i < 2; i++) {
			await code.fill("abcd1234");
			await button("Check and save").click();
			if (!i) {
				await page.getByText("Check the code.").waitFor();
				assert.equal(await code.inputValue(), "");
			}
		}
		await page.getByText("Desk connected.").waitFor();
		await button("Add printer").click();
		await button("Check and save").waitFor();
		assert.equal(await button("Add printer").getAttribute("aria-expanded"), "true");
		await button("Cancel").click();
		await code.waitFor({ state: "detached" });
		assert.equal(await button("Add printer").getAttribute("aria-expanded"), "false");
		assert.equal(await button("Connect printer").count(), 0);
		assert.equal(await page.locator("input[type=password]").count(), 0);
		await page.close();
	}
});
