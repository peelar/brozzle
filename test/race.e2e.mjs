// Models race in the real studio with the real CAD program: the offer, each design as it grows, and the one the person picks.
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

const proof = process.env.PROOF;
const command = (name, params) => ({ command: name, params });
const box = (corner, [length, width, height], operation) => command("solid.box", { corner, length, width, height, operation });
const cylinder = (base, diameter, height, operation) => command("solid.cylinder", { base, diameter, height, operation });
/** Each model's own stand for a phone, in two steps. */
const designs = {
	"gpt-6.3-astra": [
		[box([0, 0, 0], [80, 90, 5], "new"), box([0, 30, 5], [80, 6, 85], "join")],
		[box([0, 0, 5], [80, 5, 12], "join"), box([30, -1, 4], [20, 7, 14], "cut"), box([20, 29, 30], [40, 8, 40], "cut")],
	],
	"claude-fable-5.2": [
		[cylinder([0, 0, 0], 90, 14, "new"), box([-35, 5, 14], [70, 10, 60], "join")],
		[box([-36, -13, 6], [72, 13, 9], "cut"), cylinder([0, -20, -1], 14, 16, "cut")],
	],
	"grok-4.7": [
		[box([0, 0, 0], [20, 100, 8], "new"), box([60, 0, 0], [20, 100, 8], "join"), box([0, 40, 0], [80, 20, 8], "join")],
		[box([0, 46, 8], [20, 8, 80], "join"), box([60, 46, 8], [20, 8, 80], "join"), box([0, 0, 8], [20, 6, 10], "join"), box([60, 0, 8], [20, 6, 10], "join")],
	],
};
const MODELS = Object.keys(designs);
/** As the page names them. */
const [ASTRA, FABLE, GROK] = ["GPT-6.3 Astra", "Claude Fable 5.2", "Grok 4.7"];
const offer = {
	title: "Phone stand",
	brief: "A stand that holds a phone upright on a desk and leaves room for the charging cable. Prints without supports.",
	racers: [
		{ model: "fable", why: "Careful with fits and comfort" },
		{ model: "astra", why: "Strong at clean shapes" },
		{ model: "grok", why: "Tends to try something else" },
	],
	asked: true,
};
const words = ({ content }) => (typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("\n"));

test("models race for a design, and the chat goes on with the picked one", { timeout: 120000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-race-"));
	const gates = Object.fromEntries(["first", "second", "rest"].map((name) => [name, Promise.withResolvers()]));
	/** The next step of whoever asks, by the model and by what it was told last. */
	const answer = async ({ model, messages }) => {
		// Pictures in a tool's result follow it as a message of their own.
		const asked = messages.findLastIndex((message) => message.role === "user" && !words(message).startsWith("Attached image"));
		const said = words(messages[asked]);
		const step = messages.slice(asked + 1).filter(({ role }) => role === "tool").length;
		if (said.includes("The race starts.")) {
			const [first, second] = designs[model];
			const steps = [
				["new_design", { name: "Phone stand" }],
				["batch", { commands: first }],
				["batch", { commands: second }],
				["save_version", { name: "Phone stand", kind: "one-off", note: "A stand with room for the cable." }],
			];
			// Each stage waits until the page shows the one before, however slow this computer is.
			if (step === 1) await gates.first.promise;
			if (step === 2) await (model === MODELS[0] ? gates.second : gates.rest).promise;
			return steps[step] ?? `My stand from ${model}: one piece, flat on the bed, and the cable passes below the phone.`;
		}
		if (said.includes("is over.")) return "All three stand on their own. I would take the one with the cut-out back, since it prints fastest.";
		if (said.includes("The user picked"))
			return step ? "This is the one we go on with. Shall I fit it to your phone?" : ["open_design", { design_id: /: (\S+) v1\./.exec(said)[1] }];
		return step ? "They’re off." : ["offer_race", offer];
	};
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: MODELS.map((id) => ({ id })) }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		const next = input.tools ? await answer(input) : "Phone stand";
		const isText = typeof next === "string";
		const delta = isText
			? { role: "assistant", content: next }
			: {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + crypto.randomUUID(), type: "function", function: { name: next[0], arguments: JSON.stringify(next[1]) } }],
				};
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: isText ? "stop" : "tool_calls" }] }) + "\n\ndata: [DONE]\n\n");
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
	const open = async (name, width, height) => {
		const viewport = { width, height };
		const context = await browser.newContext({ viewport, ...(proof && { recordVideo: { dir: join(proof, name), size: viewport } }) });
		t.after(() => context.close());
		await context.addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		const page = await context.newPage();
		page.setDefaultTimeout(30000);
		return page;
	};
	const phone = await open("phone", 390, 844);
	const desktop = await open("desktop", 1280, 850);
	const pages = { phone, desktop };
	const shot = async (name) => {
		if (!proof) return;
		for (const [width, page] of Object.entries(pages)) await page.screenshot({ path: join(proof, `${width}-${name}.png`) });
	};
	const post = (path, options) => phone.request.post(origin + path, { headers: { origin }, ...options });
	assert.ok((await post("/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const { chat } = await (
		await post("/api/messages", { multipart: { id: crypto.randomUUID(), text: "Let three models try a nice phone stand for my desk" } })
	).json();
	const both = (act) => Promise.all(Object.values(pages).map(act));
	await both((page) => page.goto(`${origin}/chats/${chat}`));
	await both((page) => page.getByRole("button", { name: "Start the race" }).waitFor());
	await shot("1-offer");
	assert.deepEqual(await phone.locator(".race-entrants select").evaluateAll((all) => all.map(({ selectedOptions }) => selectedOptions[0].textContent)), [
		FABLE,
		ASTRA,
		GROK,
	]);
	await phone.getByRole("button", { name: "Start the race" }).click();

	const lane = (page, name) => page.locator(".race-lane").filter({ hasText: name });
	await both((page) => page.getByText("The shape appears here as it is built.").waitFor());
	await shot("2-thinking");
	gates.first.resolve();
	await both((page) => page.waitForFunction(() => document.querySelectorAll(".race-still img:not([hidden])").length === 3));
	await both((page) => page.locator(".race-stage canvas[data-triangles]").waitFor());
	await shot("3-designing");
	gates.second.resolve();
	await both((page) => page.getByText("1 of 3 ready").waitFor());
	await both((page) =>
		lane(page, ASTRA)
			.getByText(/Ready in/)
			.waitFor(),
	);
	await both((page) => lane(page, ASTRA).click());
	await both((page) => page.getByRole("button", { name: "Pick this one" }).waitFor());
	await both((page) => page.locator(".race-stage canvas[data-triangles]").waitFor());
	await shot("4-one-ready");
	gates.rest.resolve();
	await both((page) => page.getByText("3 of 3 ready").waitFor());
	await both((page) => page.getByText("All three stand on their own.").waitFor());
	await both((page) => lane(page, GROK).click());
	await both((page) => page.getByText(`My stand from ${MODELS[2]}`).waitFor());
	// Every lane has the picture of what was saved, not of a step on the way.
	await both((page) =>
		page.waitForFunction(() => {
			const stills = [...document.querySelectorAll(".race-still img:not([hidden])")];
			return stills.length === 3 && stills.every(({ src, naturalWidth }) => !src.includes("/draft/") && naturalWidth);
		}),
	);
	await both((page) => page.locator(".race-stage canvas[data-triangles]").waitFor());
	await shot("5-over");
	await phone.getByRole("button", { name: "Pick this one" }).click();
	// Both pages show the pick, and the agent goes on with that design in this chat.
	await both((page) => lane(page, GROK).getByText("Your pick").waitFor());
	await both((page) => page.getByText("This is the one we go on with.").waitFor());
	await shot("6-picked");
	// The racers' own chats stay out of the list.
	assert.equal(await desktop.locator(`a[href*="/chats/"]`).filter({ hasText: "Phone stand" }).count(), 1);
	await desktop.getByRole("link", { name: "Open design" }).click();
	await desktop.getByRole("heading", { name: `Phone stand (${GROK})` }).waitFor();
	await desktop.locator("canvas[data-triangles]").waitFor();
	if (proof) await desktop.screenshot({ path: join(proof, "desktop-7-design.png") });
});
