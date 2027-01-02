// The built web app and the real server, with a scripted AI and a push service of its own: an answer reaches the phone
// once its chat is out of sight, and not while it is being read.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { access, signInOwner } from "./access.ts";
import { until } from "./driver.ts";
import { createPushService } from "./push-service.ts";

test("an answer notifies the phone only while its chat is out of sight", { timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "brozzle-replies-"));
	const service = await createPushService();
	/** Answers when the test says so, as a model that takes its time. */
	const waiting = [];
	const api = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		const input = JSON.parse(Buffer.concat(chunks));
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		const answer = (content) => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
		};
		// The request that names the chat has no tools.
		if (!input.tools) return answer("Desk hook");
		waiting.push({ answer, fail: () => res.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"No."}}') });
	});
	api.listen(0, "127.0.0.1");
	await once(api, "listening");
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: {
			...process.env,
			DATA_DIR: data,
			PORT: "0",
			BROZZLE_DESKTOP: "1",
			OPENAI_BASE_URL: `http://127.0.0.1:${api.address().port}/v1`,
			NODE_EXTRA_CA_CERTS: service.ca,
		},
	});
	const browser = await launch();
	t.after(async () => {
		await browser.close();
		const exit = once(server, "exit");
		server.kill();
		await exit;
		api.closeAllConnections();
		api.close();
		await service.close();
		rmSync(data, { recursive: true, force: true });
	});
	const [port] = await once(server, "message");
	const origin = `http://127.0.0.1:${port}`;
	const { cookie } = await signInOwner(server, origin);
	assert.ok((await access(origin, "/api/token", { key: crypto.randomUUID() }, cookie)).ok);
	assert.ok((await access(origin, "/api/notifications/subscribe", { subscription: service.subscription, device: "Phone" }, cookie)).ok);

	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	page.setDefaultTimeout(12000);
	const [name, value] = cookie.split(";")[0].split("=");
	await page.context().addCookies([{ url: origin, name, value }]);
	/** As the phone does when the person switches apps or comes back. */
	const show = async (isShown) => {
		const said = page.waitForResponse((response) => response.url().endsWith("/api/notifications/looking"));
		await page.evaluate((hidden) => {
			Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
			document.dispatchEvent(new Event("visibilitychange"));
		}, !isShown);
		assert.equal((await said).status(), 200);
	};
	const send = async (text) => {
		await page.locator("textarea").fill(text);
		await page.getByRole("button", { name: "Send" }).click();
		return until("the AI is asked", async () => waiting.shift());
	};
	const quiet = async () => {
		await new Promise((resolve) => setTimeout(resolve, 700));
		assert.deepEqual(service.received, []);
	};
	const told = async () => {
		await until("the phone is told", async () => service.received.length);
		const [{ title, body, url }] = service.received.splice(0);
		return { title, body, url };
	};

	await page.goto(origin);
	await page.getByText("Skip for now").click();
	const first = await send("Make a hook for my desk");
	await page.waitForURL(/\/chats\/\d+$/);
	const url = new URL(page.url()).pathname;
	const refused = await access(origin, "/api/chats/delete", { chat: url.split("/").at(-1) }, cookie);
	assert.equal(refused.status, 400);
	assert.match((await refused.json()).error, /agent to finish/);
	first.answer("Reading along.");
	await page.getByText("Reading along.").waitFor();
	await quiet();

	const second = await send("Make it wider");
	await show(false);
	second.answer("**Saved** v2 of the hook, 40 mm wide.");
	assert.deepEqual(await told(), { title: "Desk hook", body: "Saved v2 of the hook, 40 mm wide.", url });

	await show(true);
	const third = await send("And thicker");
	third.answer("It is 5 mm thick now.");
	await page.getByText("It is 5 mm thick now.").waitFor();
	await quiet();

	// The chat stays picked on the other pages, but nobody reads it there.
	const fourth = await send("Round the edges");
	const left = page.waitForResponse((response) => response.url().endsWith("/looking") && response.request().postDataJSON().chat === null);
	await page.getByRole("button", { name: "Menu", exact: true }).click();
	await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Projects", exact: true }).click();
	await left;
	fourth.fail();
	assert.deepEqual(await told(), { title: "Desk hook", body: "The agent couldn’t answer. Open the chat to see why.", url });

	if (process.env.PROOF) {
		for (const [width, height, size] of [
			[390, 844, "phone"],
			[1280, 850, "desktop"],
		]) {
			await page.setViewportSize({ width, height });
			await page.goto(origin + "/devices");
			await page.getByRole("heading", { name: "Notifications on this device" }).scrollIntoViewIfNeeded();
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
			await page.screenshot({ path: join(process.env.PROOF, `replies-settings-${size}.png`), animations: "disabled" });
		}
	}
});
