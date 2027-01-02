// The measured targets only cover one slot. A separate reviewer catches the missing one before v1.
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

const save = { name: "Mounting plate", kind: "ongoing", note: "A 40 mm plate with two mounting holes." };
const brief = "Make a 40 × 20 × 4 mm plate with two 4 mm holes, 8 mm from either end, for 3.5 mm screws. Center a cable slot on each long edge.";
const finding = "The opposite long edge is missing the second cable slot.";
const span = (value) => ({ command: "parameters.change", params: { name: "span", value: value + " mm" } });
const bore = (x) => ({ command: "solid.cylinder", params: { radius: "bore_diameter / 2", base: [x, 10, 0], height: 4, operation: "cut" } });
const slot = (y) => ["batch", { commands: [{ command: "solid.box", params: { corner: [17, y, 0], length: 6, width: 3, height: 4, operation: "cut" } }] }];
const steps = [
	["new_design", { name: save.name }],
	[
		"batch",
		{
			commands: [
				span(40.4),
				{ command: "parameters.change", params: { name: "shank", value: "3.5 mm" } },
				{ command: "parameters.change", params: { name: "bore_diameter", value: "shank + 0.5 mm" } },
				{ command: "solid.box", params: { length: "span", width: 20, height: 4, body_name: "Plate" } },
				bore(8),
				bore("span - 8"),
			],
		},
	],
	[
		"save_version",
		{
			...save,
			targets: {
				x: 40,
				y: 20,
				z: 4,
				mechanics: [{ kind: "fastener", name: "Mounting screw", shank: "shank", bore: "bore_diameter", clearance: 0.2 }],
				toolpaths: [{ name: "Cable slot", kind: "clear", at: [18, 0.12, 0.4], size: [4, 0.3, 3] }],
				holes: [8, 32].map((x) => ({ body: "Plate", x, y: 10, diameter: 4 })),
				stated: ["x", "y", "z", "holes"],
			},
		},
	],
	["batch", { commands: [span(40)] }],
	["save_version", save],
	slot(-1),
	["save_version", save],
	slot(18),
	["save_version", save],
];
const stuck = "I saved it, but the cable slot on the opposite edge is still missing.";
const reply = "I checked the 40 × 20 × 4 mm plate and both cable slots. The 4 mm holes are 24 mm apart.";
test("the agent corrects measurement, slicing and independent review findings before the first version appears", { timeout: 90000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-review-"));
	const left = [...steps];
	const reviews = [];
	const uncertainty = "The views don’t show how the plug seats.";
	let followUp = false;
	let isStuck = false;
	let rejection, blocked, revision, beforeCorrection;
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// Naming the chat and reviewing the draft are separate calls without tools.
		const system = input.messages?.[0]?.content;
		const review = typeof system === "string" && system.startsWith("You independently review");
		const call = !review && input.tools && left.shift();
		let content = input.tools ? (isStuck ? stuck : followUp ? uncertainty : reply) : "Mounting plate";
		if (review) {
			reviews.push(input);
			content = JSON.stringify(
				isStuck
					? { verdict: "revise", finding }
					: followUp
						? { verdict: "uncertain", finding: uncertainty }
						: reviews.length === 1
							? { verdict: "revise", finding }
							: { verdict: "match", finding: "" },
			);
		}

		if (call === steps[3]) {
			rejection = JSON.stringify(input.messages.at(-1));
			if (!rejection.includes("Draft only")) return res.end();
		}
		if (call === steps[5]) blocked = JSON.stringify(input.messages.at(-1));
		if (call === steps[7]) {
			revision = JSON.stringify(input.messages.at(-1));
			beforeCorrection = await (await phone.request.get(origin + "/api/designs")).json();
		}
		const delta = call
			? {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + left.length, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }],
				}
			: { role: "assistant", content };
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

		return page;
	};
	const phone = await open(390, 844);
	const desktop = await open(1280, 850);
	const post = (path, options) => phone.request.post(origin + path, { headers: { origin }, ...options });
	assert.ok((await post("/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const { chat } = await (await post("/api/messages", { multipart: { id: crypto.randomUUID(), text: brief } })).json();

	await Promise.all(
		[phone, desktop].map(async (page) => {
			await page.goto(origin + "/chats/" + chat);
			await page
				.getByText(reply, { exact: true })
				// This turn runs several real trial slices before publishing its first version.
				.waitFor({ timeout: 45_000 })
				.catch(async (error) => {
					throw new Error((rejection ?? "") + (await page.locator("body").innerText()), { cause: error });
				});
		}),
	);
	assert.match(rejection, /40\.4/);
	assert.match(rejection, /32\.4/);
	assert.match(blocked, /Draft only/);
	assert.match(blocked, /Cable slot/);
	assert.equal(reviews.length, 2);
	const views = reviews.map(({ messages, tools }) => {
		assert.equal(tools?.length ?? 0, 0);
		assert.deepEqual(
			messages.map((message) => message.role),
			["system", "user"],
		);
		const parts = messages[1].content;
		assert.ok(parts.some((part) => part.type === "text" && part.text.includes(brief)));
		const images = parts.filter((part) => part.type === "image_url").map((part) => part.image_url.url);
		assert.equal(images.length, 6);
		assert.ok(new Set(images).size >= 2 && images.every((url) => url.startsWith("data:image/png;base64,")));
		return images;
	});
	assert.ok(views[1].some((image) => !views[0].includes(image)));
	assert.ok(revision.includes(finding));
	assert.deepEqual(beforeCorrection, []);
	assert.equal(left.length, 0);
	const designs = await (await phone.request.get(origin + "/api/designs")).json();
	assert.deepEqual(
		designs.map((d) => d.versions.map((v) => v.number)),
		[[1]],
	);
	assert.deepEqual((await (await phone.request.get(origin + "/api/board")).json()).planned, []);
	await Promise.all(
		[phone, desktop].map(async (page) => {
			await page.locator(".chat-design").getByText("v1 · 40 × 20 × 4 mm").waitFor();
			assert.equal(await page.getByText("Draft only", { exact: false }).count(), 0);
			assert.equal(await page.getByText(finding, { exact: false }).count(), 0);
			if (process.env.PROOF) {
				await page.locator(".chat-design canvas[data-triangles]").first().waitFor();
				await page.screenshot({ path: join(process.env.PROOF, "review-" + page.viewportSize().width + ".png") });
			}
			await page.goto(origin + "/designs/mounting-plate");
			await page.locator("canvas[data-triangles]").first().waitFor();
			const checks = page.locator(".geometry-checks");
			await checks.getByText("v1 · 11 checked").waitFor();
			await checks.locator("summary").click();
			await checks.getByText(/2 required holes match/).waitFor();
			await checks.getByText(/Mounting screw/).waitFor();
			await checks.getByText(/Cable slot/).waitFor();
			const visual = checks.locator(".finding").filter({ hasText: "Visual review" });
			await visual.getByText("Passed", { exact: true }).waitFor();
			if (process.env.PROOF) {
				await page.evaluate(() => document.fonts.ready);
				await visual.scrollIntoViewIfNeeded();
				await visual.hover();
				await page.screenshot({ path: join(process.env.PROOF, "checks-" + page.viewportSize().width + ".png") });
			}
		}),
	);

	// A question about a fit the pictures cannot prove stays a question on the saved version.
	followUp = true;
	const correction = "Keep both slots and make a copy for a different plug. Check whether it seats.";
	left.push(["save_version", { ...save, name: "Plug plate" }]);
	await post("/api/messages", { multipart: { id: crypto.randomUUID(), chat, text: correction } });
	await phone.goto(origin + "/chats/" + chat);
	await phone.getByText(uncertainty, { exact: true }).waitFor();
	assert.equal(reviews.length, 3);
	const seen = JSON.stringify(reviews[2].messages);
	assert.ok(seen.includes(brief) && seen.includes(correction));
	assert.ok(!seen.includes(finding) && !seen.includes(reply));
	await Promise.all(
		[phone, desktop].map(async (page) => {
			await page.goto(origin + "/designs/plug-plate");
			await page.locator("canvas[data-triangles]").first().waitFor();
			const checks = page.locator(".geometry-checks");
			await checks.getByText("v1 · 1 uncertain").waitFor();
			await checks.locator("summary").click();
			const visual = checks.locator(".finding").filter({ hasText: "Visual review" });
			await visual.getByText("Uncertain", { exact: true }).waitFor();
			if (process.env.PROOF) {
				await page.evaluate(() => document.fonts.ready);
				await visual.scrollIntoViewIfNeeded();
				await visual.hover();
				await page.screenshot({ path: join(process.env.PROOF, "uncertain-" + page.viewportSize().width + ".png") });
			}
		}),
	);

	// A part it can't get right is saved on the fourth try and says what is missing, in the chat, on its page and before a print.
	isStuck = true;
	const from = reviews.length;
	// Repeating an unchanged save doesn't get a fresh vote.
	left.push(slot(18), ...Array.from({ length: 4 }, () => ["save_version", { ...save, name: "Stuck plate" }]));
	await post("/api/messages", { multipart: { id: crypto.randomUUID(), chat, text: "Make another one with the slots." } });
	await phone.goto(origin + "/chats/" + chat);
	await phone.getByText(stuck, { exact: true }).waitFor({ timeout: 45_000 });
	assert.equal(reviews.length, from + 1);
	assert.equal(left.length, 0);
	await desktop.goto(origin + "/chats/" + chat);
	await Promise.all(
		[phone, desktop].map(async (page) => {
			const shot = async (name) => {
				await page.evaluate(() => document.fonts.ready);
				if (process.env.PROOF) await page.screenshot({ path: join(process.env.PROOF, name + "-" + page.viewportSize().width + ".png") });
			};
			const notMet = page.locator(".not-met");
			await notMet.getByText(finding).waitFor();
			assert.equal(await notMet.count(), 1);
			await page.locator(".chat-design canvas[data-triangles]").first().waitFor();
			await notMet.scrollIntoViewIfNeeded();
			await shot("not-met-chat");
			await page.goto(origin + "/designs/stuck-plate");
			await page.locator("canvas[data-triangles]").first().waitFor();
			await notMet.getByText(finding).waitFor();
			await shot("not-met-page");
			const checks = page.locator(".geometry-checks");
			await checks.getByText("v1 · 1 not met").waitFor();
			await checks.locator("summary").click();
			const visual = checks.locator(".finding").filter({ hasText: "Visual review" });
			await visual.getByText("Not met", { exact: true }).waitFor();
			await visual.scrollIntoViewIfNeeded();
			await shot("not-met-checks");
		}),
	);
});
