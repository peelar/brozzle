// A design of several parts in the chat: pulled apart with a name on each, what a request changed, put together and
// assembled from a flat layout, also for versions saved before their parts were kept. With the real CAD program.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";

const box = (body_name, corner, [length, width, height], operation = "new") => ({
	command: "solid.box",
	params: { corner, length, width, height, body_name, operation },
});
const paint = (body, color) => ({ command: "appearance.assign", params: { bodies: [body], color } });
const keys = [0, 1, 2, 3, 4, 5].map((i) => box(`Keycap ${i + 1}`, [11 + (i % 3) * 25, 14 + (i < 3 ? 25 : 0), 30], [22, 22, 9]));
const save = (name, note, design_id) => ["save_version", { ...(design_id && { design_id }), name, kind: "ongoing", note }];
const guide = {
	design: "card-box",
	version: 1,
	title: "Card box",
	steps: [
		{ title: "Set down the tray", text: "Open side up.", parts: [{ body: "Tray" }] },
		{ title: "Put in the magnet", text: "In the corner.", from: "top", parts: [], uses: [{ name: "Magnet", boxes: [{ at: [2, 2, 2], size: [10, 10, 3] }] }] },
		{ title: "Close the lid", text: "Lip down.", from: "top", parts: [{ body: "Lid", turn: { x: 2 }, at: [0, 0, 26] }] },
	],
};
const answers = {
	keyboard: [
		["new_design", { name: "Keyboard" }],
		["batch", { commands: [box("Base", [0, 0, 0], [96, 76, 3]), box("Case", [0, 0, 3], [96, 76, 25]), box("Case", [3, 3, 2], [90, 70, 23], "cut"), ...keys] }],
		save("Keyboard", "First shape."),
		"A case, a base and six keys.",
	],
	light: [
		["batch", { commands: [box("Case", [18, -1, 9], [60, 6, 10], "cut"), box("LightBar", [18.2, 0, 9.2], [59.6, 3, 9.6]), paint("LightBar", "#00c8ff")] }],
		(path) => ["screenshot", { view: "iso", path }],
		save("Keyboard", "A light bar.", "keyboard"),
		(path) => `The light bar is in. ![The parts](sandbox:${path})`,
	],
	flat: [
		["new_design", { name: "Card box" }],
		[
			"batch",
			{
				commands: [
					box("Tray", [0, 0, 0], [70, 96, 26]),
					box("Tray", [2, 2, 2], [66, 92, 26], "cut"),
					box("Lid", [80, 0, 0], [70, 96, 3]),
					box("Lid", [82.4, 2.4, 3], [65.2, 91.2, 2], "join"),
				],
			},
		],
		save("Card box", "Laid out flat."),
		["execute", { code: `return await studio.make_instructions(${JSON.stringify(guide)})` }],
		"The box prints flat.",
	],
};

test("a design shows its parts, their names and what changed", { timeout: 150000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-parts-"));
	let left = [];
	const saving = Promise.withResolvers();
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		// The request that names the chat has no tools.
		let step = input.tools ? (left.shift() ?? "Done.") : "A chat";
		// The light bar isn't saved until the page showed it.
		if (step[1]?.note === "A light bar.") await saving.promise;
		if (typeof step === "function") step = step(join(data, "workspaces", studio.workspace, "uploads", "parts.png"));
		const isWords = typeof step === "string";
		const delta = isWords
			? { role: "assistant", content: step }
			: {
					role: "assistant",
					tool_calls: [{ index: 0, id: "call_" + crypto.randomUUID(), type: "function", function: { name: step[0], arguments: JSON.stringify(step[1]) } }],
				};
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: isWords ? "stop" : "tool_calls" }] }) + "\n\ndata: [DONE]\n\n");
	});
	provider.listen(0, "127.0.0.1");
	await once(provider, "listening");
	let server;
	const stop = async () => {
		const exited = once(server, "exit");
		server.kill();
		await exited;
	};
	const browser = await launch();
	t.after(async () => {
		await browser.close();
		await stop();
		provider.close();
		await rm(data, { force: true, recursive: true });
	});
	const start = async () => {
		server = fork(new URL("../src/server.ts", import.meta.url), [], {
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
		const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
		return { origin, ...(await signInOwner(server, origin)) };
	};
	let studio = await start();
	const open = async (width, height) => {
		const page = await browser.newPage({ viewport: { width, height } });
		page.setDefaultTimeout(20000);
		const { origin, cookie } = studio;
		await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
		return page;
	};
	const post = (page, path, options) => page.request.post(studio.origin + path, { headers: { origin: studio.origin }, ...options });
	const say = async (page, text, steps, chat) => {
		left = [...steps];
		const sent = await post(page, "/api/messages", { multipart: { id: crypto.randomUUID(), text, ...(chat && { chat: String(chat) }) } });
		return (await sent.json()).chat;
	};
	const card = (page) => page.locator(".chat-design[data-open]");
	/** The labels, and which of them have a line to a part that can be seen. */
	const labels = (page) =>
		card(page)
			.locator(".part-label")
			.evaluateAll((all) => all.map((label) => label.innerText.replace(/\s+/g, " ") + (label.hasAttribute("data-behind") ? " (behind)" : "")).sort());
	const shows = async (page, expected) => {
		for (let i = 0; i < 100; i++) {
			if ((await labels(page)).join() === expected.join()) return;
			await page.waitForTimeout(100);
		}
		assert.deepEqual(await labels(page), expected);
	};
	const inside = (page) =>
		card(page).evaluate((card) => {
			const view = card.querySelector(".model-view").getBoundingClientRect();
			const boxes = [...card.querySelectorAll(".part-label")].map((label) => label.getBoundingClientRect());
			const isIn = boxes.every((box) => box.left >= view.left && box.right <= view.right && box.top >= view.top && box.bottom <= view.bottom);
			return isIn && !boxes.some((a, i) => boxes.some((b, j) => j < i && a.left < b.right && b.left < a.right && a.top < b.bottom - 1 && b.top < a.bottom - 1));
		});

	const phone = await open(390, 844);
	assert.ok((await post(phone, "/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const chat = await say(phone, "Design a keyboard", answers.keyboard);
	await phone.goto(`${studio.origin}/chats/${chat}`);
	await phone.getByText("A case, a base and six keys.").waitFor();
	await shows(phone, ["6 × Keycap", "Base", "Case"]);

	// What a request adds shows while the agent still works, and stays marked once it is saved.
	await say(phone, "Add a light bar", answers.light, chat);
	const after = ["6 × Keycap", "Base", "Case Changed", "Light bar New"];
	await card(phone).getByText("Live", { exact: true }).waitFor();
	await shows(phone, after);
	saving.resolve();
	await phone.getByText("The light bar is in.").waitFor();
	await card(phone).getByText("v2 · 96 × 76 × 39 mm").waitFor();
	await shows(phone, after);
	// The card has the parts in their colors, so the agent's picture of them would be a second one.
	assert.equal(await phone.getByRole("img", { name: "The parts" }).count(), 0);

	const desktop = await open(1280, 850);
	await desktop.goto(`${studio.origin}/chats/${chat}`);
	for (const page of [phone, desktop]) {
		await shows(page, after);
		await page.waitForTimeout(600);
		assert.ok(await inside(page), "every label is in the view and on its own");
		// Putting it together leaves the chat where it is.
		const at = () => card(page).evaluate((card) => [card.getBoundingClientRect().top, card.getBoundingClientRect().height]);
		const before = await at();
		await card(page).getByRole("button", { name: "Put together" }).click();
		await card(page).getByRole("button", { name: "Take apart" }).waitFor();
		await page.waitForTimeout(1200);
		assert.ok(await inside(page));
		assert.deepEqual(await at(), before);
		assert.equal(await page.getByRole("button", { name: "Latest" }).count(), 0);
		await card(page).getByRole("button", { name: "Take apart" }).click();
		await card(page).getByRole("button", { name: "Put together" }).waitFor();
		assert.equal(await page.getByRole("button", { name: "Latest" }).count(), 0);
	}

	// The project's bought parts show among the printed ones, and never get into the file that is printed.
	const [keyboard] = (await (await phone.request.get(studio.origin + "/api/designs")).json()).filter(({ id }) => id === "keyboard");
	const printed = async () => Buffer.from(await (await phone.request.get(`${studio.origin}/${keyboard.versions[0].stl}`)).body());
	const file = await printed();
	const part = (name, quantity, reference) => ({ id: name.toLowerCase(), name, variant: "", quantity, owned: false, source: "", url: "", reference });
	const known = ["Width", "Depth", "Height"].map((size) => ({ size, by: "maker" }));
	const spots = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 15 + (i % 3) * 25, y: 18 + (i < 3 ? 25 : 0), z: 17 }));
	const project = {
		id: "",
		revision: 0,
		name: "Keyboard",
		chats: [String(chat)],
		designs: [{ design: "keyboard", version: 0, follows: true, requirement: "" }],
		parts: [
			part("Switch", 6, { ...spots[0], also: spots.slice(1), width: 14, depth: 14, height: 12, holes: [], checked: known }),
			part("Controller", 1, { x: 6, y: 6, z: 4, width: 21, depth: 18, height: 4, holes: [], checked: known.slice(1) }),
			// Named like a printed part.
			part("Base", 1, { x: 60, y: 40, z: 4, width: 20, depth: 20, height: 5, holes: [], checked: known }),
			part("Speaker", 1, { x: 0, y: 0, z: 0, unplaced: true, width: 28, depth: 28, height: 5, holes: [], checked: known }),
		],
	};
	assert.ok((await post(phone, "/api/projects", { data: project })).ok());
	for (const page of [phone, desktop]) {
		await shows(page, ["6 × Keycap", "6 × Switch", "Base", "Base", "Case Changed", "Controller Check size", "Light bar New"]);
		await card(page).getByText("Bought, not printed").waitFor();
		await card(page).getByText("Place not known yet: Speaker").waitFor();
		await page.waitForTimeout(600);
		assert.ok(await inside(page), "the bought parts' labels fit too");
	}
	assert.ok(file.equals(await printed()));
	assert.equal(
		file.readUInt32LE(80),
		keyboard.versions[0].bodies.reduce((sum, { triangles }) => sum + triangles, 0),
	);

	// Parts laid out for printing show as the instructions put them together.
	const other = await say(phone, "Design a card box", answers.flat);
	await phone.goto(`${studio.origin}/chats/${other}`);
	await phone.getByText("The box prints flat.").waitFor();
	await shows(phone, ["Lid", "Tray"]);
	await card(phone).getByRole("button", { name: "Put together" }).waitFor();
	// So does what was bought for it, which has no place in the layout itself.
	const magnet = part("Magnet", 2, { x: 0, y: 0, z: 0, unplaced: true, width: 10, depth: 10, height: 3, holes: [], checked: known });
	const cardBox = { ...project, name: "Card box", chats: [String(other)], designs: [{ ...project.designs[0], design: "card-box" }], parts: [magnet] };
	assert.ok((await post(phone, "/api/projects", { data: cardBox })).ok());
	await shows(phone, ["Lid", "Magnet", "Tray"]);
	await card(phone).getByText("Place not known yet: Magnet").waitFor();

	// A studio from before versions kept their parts finds them when it starts.
	await stop();
	const folder = join(data, "workspaces", studio.workspace, "designs", "keyboard");
	for (const version of (await readdir(folder)).filter((name) => /^v\d+$/.test(name))) {
		const path = join(folder, version, "version.json");
		const { bodies, ...old } = JSON.parse(await readFile(path, "utf8"));
		assert.ok(bodies.length > 1);
		await writeFile(path, JSON.stringify(old));
	}
	studio = await start();
	const later = await open(390, 844);
	await later.goto(`${studio.origin}/chats/${chat}`);
	await shows(later, ["6 × Keycap", "6 × Switch", "Base", "Base", "Case Changed", "Controller Check size", "Light bar New"]);
});
