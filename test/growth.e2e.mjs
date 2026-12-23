// A design that the AI sends in two batches grows step by step in the chat and on its page, with the real CAD program.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

const box = (corner, length, width, height, operation) => ({ command: "solid.box", params: { corner, length, width, height, operation } });
const windows = [10, 32, 54].map((x) => box([x, -1, 14], 16, 6, 24, "cut"));
const steps = [
	["new_design", { name: "Desk holder" }],
	[
		"batch",
		{ commands: [box([0, 0, 0], 80, 50, 4, "new"), box([0, 0, 4], 80, 4, 44, "join"), box([0, 4, 4], 4, 30, 30, "join"), box([76, 4, 4], 4, 30, 30, "join")] },
	],
	["batch", { commands: [...windows, box([12, 18, -1], 56, 20, 6, "cut"), box([0, 46, 4], 80, 4, 8, "join")] }],
	["save_version", { name: "Desk holder", kind: "one-off", note: "First shape." }],
	// It corrects itself, which is still the same request.
	["batch", { commands: [box([0, 0, 48], 80, 4, 6, "join")] }],
	["save_version", { design_id: "desk-holder", name: "Desk holder", kind: "one-off", note: "Higher back." }],
];

test("a design grows on the page as it was built", { timeout: 90000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-growth-"));
	const left = [...steps];
	// The AI's next steps wait until both pages show the ones before, however slow this computer is.
	const [areOpen, showFirst, showAll] = [0, 0, 0].map(() => Promise.withResolvers());
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		const call = input.tools && left.shift();
		await [undefined, areOpen, showFirst, showAll][steps.indexOf(call)]?.promise;
		const delta = call
			? {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + left.length, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }],
				}
			: { role: "assistant", content: "The holder is 80 × 50 × 54 mm and prints flat." };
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
			COHERE_HELPER: "",
		},
	});
	t.after(async () => {
		const exited = once(server, "exit");
		server.kill();
		await exited;
		await rm(data, { force: true, recursive: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie } = await signInOwner(server, origin);
	const browser = await launch();
	t.after(() => browser.close());
	const open = async (width, height) => {
		const page = await browser.newPage({ viewport: { width, height } });
		page.setDefaultTimeout(20000);
		await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		await page.addInitScript(() => {
			window.seen = [];
			new MutationObserver((changes) => changes.forEach(({ target }) => window.seen.push(target.dataset.step))).observe(document, {
				subtree: true,
				attributeFilter: ["data-step"],
			});
		});
		return page;
	};
	const phone = await open(390, 844);
	const desktop = await open(1280, 850);
	const post = (path, options) => phone.request.post(origin + path, { headers: { origin }, ...options });
	assert.ok((await post("/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const { chat } = await (await post("/api/messages", { multipart: { id: crypto.randomUUID(), text: "Design a desk holder for pens and cards" } })).json();
	await Promise.all([phone.goto(`${origin}/chats/${chat}`), desktop.goto(`${origin}/chats/${chat}/draft`)]);
	await Promise.all([
		phone.locator(".entry.user").getByText("Design a desk holder for pens and cards").waitFor(),
		desktop.getByText("The shape appears here as it is built.").waitFor(),
	]);
	areOpen.resolve();
	const proof = async (page, name) => process.env.PROOF && page.screenshot({ path: join(process.env.PROOF, name + ".png") });
	/** Every shape was shown, in order. Two changes at once may be reported together, so they are compared without repeats. */
	const shows = (page, steps) => page.waitForFunction((steps) => window.seen.filter((step, i) => step !== window.seen[i - 1]).join() === steps, steps);
	const both = (steps, name) =>
		Promise.all(
			[phone, desktop].map(async (page, i) => {
				await shows(page, steps).catch(async (error) => {
					throw new Error(`${["phone", "desktop"][i]} showed ${await page.evaluate(() => window.seen.join())}`, { cause: error });
				});
				await proof(page, ["phone", "desktop"][i] + name);
			}),
		);
	await both("1,2,3,4", "-1");
	showFirst.resolve();
	await both("1,2,3,4,1,2,3,4,5", "-2");
	await phone.evaluate(() => (window.first = document.querySelector(".chat-design canvas")));
	showAll.resolve();
	await phone.getByText("The holder is 80 × 50 × 54 mm and prints flat.", { exact: true }).waitFor();
	// The view it grew in became the design, with the correction in it.
	const card = phone.locator(".chat-design");
	await card.getByText("v2 · 80 × 50 × 54 mm").waitFor();
	assert.equal(await card.count(), 1);
	assert.ok(await phone.evaluate(() => document.querySelector(".chat-design canvas") === window.first));
	assert.equal(await phone.locator(".pictures img").count(), 0);
	await proof(phone, "phone-3");
	// Opening the page later shows the design as it is.
	await desktop.reload();
	await desktop.locator("canvas[data-triangles]").waitFor();
	assert.equal(await desktop.locator("canvas[data-step]").count(), 0);
});
