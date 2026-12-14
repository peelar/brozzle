import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { close, open } from "./fake-server.ts";
import { launch } from "./launch.ts";

test("printer setup verifies privately, clears rejected codes and allows a second printer", async t => {
	const url = await open();
	t.after(close);
	const browser = await launch();
	t.after(() => browser.close());
	mkdirSync("screenshots", { recursive: true });
	for (const width of [390, 320, 1440]) {
		await fetch(url + "/fake/reset?empty=1");
		await fetch(url + "/fake/account?is=" + encodeURIComponent(JSON.stringify({ signedIn: true })));
		await fetch(url + "/fake/connection?is=" + encodeURIComponent(JSON.stringify({ step: "no-printer", printers: [] })));
		const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: width < 400, hasTouch: width < 400 });
		page.setDefaultTimeout(6000);
		let verified = false;
		let attempts = 0;
		await page.route("**/api/printer-setup/*", async route => {
			const req = route.request();
			const action = req.url().split("/").pop();
			assert.equal(req.method(), "POST");
			if (action !== "begin") assert.equal(req.headers().authorization, "Bearer private");
			if (action === "connect") {
				assert.deepEqual(req.postDataJSON(), { host: "192.168.1.25", code: "abcd1234", name: "Desk" });
				return route.fulfill({ json: ++attempts === 1 ? { problem: "Check the code." } : { name: "Desk" } });
			}
			return route.fulfill({ json: action === "begin" ? { token: "private" } : verified ? { state: "verified" }
				: { state: "waiting", code: { value: "TEST-1234", url: "https://example.com/device" } } });
		});
		await page.goto(url + "/connections");
		const button = (name: string) => page.getByRole("button", { name, exact: true });
		await button("Connect printer").click();
		await page.getByText("TEST-1234").waitFor();
		assert.equal(await page.locator("input[type=password]").count(), 0);
		verified = true;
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
		await button("Connect another printer").click();
		await button("Check and save").waitFor();
		await button("Cancel").click();
		await button("Connect printer").waitFor();
		assert.equal(await page.locator("input[type=password]").count(), 0);
		await page.close();
	}
});
