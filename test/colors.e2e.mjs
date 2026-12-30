// The colors of a design from the agent's tools to every place that shows it, and on to a print from a spool for each
// color, or in one filament, which it says. With the real CAD program and slicer, and a simulated printer.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { launch } from "../web/test/browser/launch.ts";
import { signInOwner } from "./access.ts";
import { createPrinter } from "./printer.ts";

const [WHITE, RED, GREEN, BLUE] = ["#f2f2ee", "#d8232a", "#1f9d4d", "#1d5fd0"];
const NOTE = "Prints in one filament, without the design’s colors.";
const command = (name, params) => ({ command: name, params });
const box = (body_name, corner, [length, width, height], operation = "new") => command("solid.box", { corner, length, width, height, body_name, operation });
const save = (name, note, design_id) => ["save_version", { ...(design_id && { design_id }), name, kind: "ongoing", note }];
/** From the rim down, so that the stripes stay at the top when the tray gets taller. */
const rim = (n) => `tray_height - ${n} mm`;
const answers = {
	tray: [
		["new_design", { name: "AMS bench tray" }],
		[
			"batch",
			{
				commands: [
					command("parameters.add", { name: "tray_height", expression: "15 mm" }),
					box("Tray", [0, 0, 0], [96, 64, "tray_height"]),
					command("solid.fillet", { body: "Tray", edges: [0, 96].flatMap((x) => [0, 64].map((y) => [x, y, 7])), radius: "10 mm" }),
					command("solid.shell", { body: "Tray", faces: [[48, 32, 15]], thickness: "2.4 mm" }),
				],
			},
		],
		[
			"set_colors",
			{
				colors: [
					{ color: WHITE },
					{ color: RED, from: rim(11), to: rim(8) },
					{ color: GREEN, from: rim(8), to: rim(5) },
					{ color: BLUE, from: rim(5), to: rim(2) },
				],
			},
		],
		save("AMS bench tray", "Three stripes around the rim."),
		"The tray has three stripes around its rim.",
	],
	sign: [
		["new_design", { name: "Door sign" }],
		["batch", { commands: [box("Plate", [0, 0, 0], [80, 40, 3]), box("Bar", [10, 10, 3], [60, 20, 3])] }],
		[
			"set_colors",
			{
				colors: [
					{ color: BLUE, body: "Plate" },
					{ color: RED, body: "Bar", to: "4.5 mm" },
					{ color: GREEN, body: "Bar", from: "4.5 mm" },
				],
			},
		],
		save("Door sign", "A plate and a bar."),
		[
			"execute",
			{
				code: `return await studio.make_instructions(${JSON.stringify({
					design: "door-sign",
					version: 1,
					title: "Door sign",
					steps: [
						{ title: "Lay down the plate", text: "Flat side down.", parts: [{ body: "Plate" }] },
						{ title: "Add the bar", text: "Upside down.", from: "top", parts: [{ body: "Bar", turn: { x: 2 }, at: [10, 10, 3] }] },
					],
				})})`,
			},
		],
		"The sign is in two parts.",
	],
	plain: [
		["new_design", { name: "Plain block" }],
		["batch", { commands: [box("Block", [0, 0, 0], [40, 30, 10])] }],
		save("Plain block", "First shape."),
		"A plain block.",
	],
};

test("a design shows the colors it was given everywhere, and prints in them from the spools the person approved", { timeout: 300000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-colors-"));
	const printer = await createPrinter("03000A000000007");
	let left = [];
	/** What each tool of the last answer returned. */
	let told = [];
	const provider = createServer(async (req, res) => {
		if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
		let body = "";
		for await (const chunk of req) body += chunk;
		const input = JSON.parse(body);
		if (!input.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
		if (input.tools)
			told = input.messages.filter(({ role }) => role === "tool").map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)));
		// The request that names the chat has no tools.
		let step = input.tools ? (left.shift() ?? "Done.") : "A chat";
		if (typeof step === "function") step = step(told);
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
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: {
			OPENAI_BASE_URL: "http://127.0.0.1:" + provider.address().port + "/v1",
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			SOLIDCRAFT: process.env.SOLIDCRAFT,
			DATA_DIR: data,
			PORT: "0",
			BROZZLE_DESKTOP: "1",
			COHERE_HELPER: "",
			POLL_MS: "100",
		},
	});
	const browser = await launch();
	t.after(async () => {
		await browser.close();
		const exited = once(server, "exit");
		server.kill();
		await exited;
		await printer.close();
		provider.close();
		await rm(data, { force: true, recursive: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	const folder = join(data, "workspaces", workspace);
	await mkdir(folder, { recursive: true });
	await writeFile(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Workshop", ...printer.address }] }));
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
	page.setDefaultTimeout(30000);
	await page.context().addCookies(cookie.split("; ").map((s) => ({ name: s.slice(0, s.indexOf("=")), value: s.slice(s.indexOf("=") + 1), url: origin })));
	const post = (path, options) => page.request.post(origin + path, { headers: { origin }, ...options });
	assert.ok((await post("/api/connection", { data: {} })).ok());
	assert.ok((await post("/api/token", { data: { key: crypto.randomUUID() } })).ok());
	const say = async (text, steps, chat) => {
		left = [...steps];
		const sent = await post("/api/messages", { multipart: { id: crypto.randomUUID(), text, ...(chat && { chat: String(chat) }) } });
		return (await sent.json()).chat;
	};
	const shot = async (name) => {
		if (!process.env.PROOF) return;
		await page.screenshot({ path: join(process.env.PROOF, `phone-${name}.png`) });
		await page.setViewportSize({ width: 1280, height: 850 });
		await page.waitForTimeout(1500);
		await page.screenshot({ path: join(process.env.PROOF, `desktop-${name}.png`) });
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(500);
	};
	/** The strong colors in a picture, from the lowest to the highest, by how it looks on the screen. */
	const seen = (picture) =>
		page.evaluate(
			async (bytes) => {
				const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
				const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
				context.drawImage(image, 0, 0);
				const { data } = context.getImageData(0, 0, image.width, image.height);
				const found = { red: [0, 0], green: [0, 0], blue: [0, 0] };
				for (let i = 0; i < data.length; i += 4) {
					const [r, g, b, a] = data.subarray(i, i + 4);
					const [most, name] = [
						[r, "red"],
						[g, "green"],
						[b, "blue"],
					].sort(([x], [y]) => y - x)[0];
					const others = [r, g, b].filter((_, n) => ["red", "green", "blue"][n] !== name);
					if (a < 200 || most < 60 || Math.max(...others) > most * 0.72) continue;
					found[name][0]++;
					found[name][1] += Math.floor(i / 4 / image.width);
				}
				return Object.entries(found)
					.filter(([, [count]]) => count > (image.width * image.height) / 2000)
					.sort(([, [n, y]], [, [m, z]]) => z / m - y / n)
					.map(([name]) => name)
					.join(" ");
			},
			[...picture],
		);
	const shows = async (place, expected, what) => {
		let last;
		for (let i = 0; i < 60; i++) {
			last = await seen(await place.screenshot());
			if (last === expected) return;
			await page.waitForTimeout(250);
		}
		assert.equal(last, expected, what);
	};
	const picture = async (url) => seen(await (await page.request.get(`${origin}/${url}`)).body());
	const view = page.locator(".model-view canvas").first();
	const designs = async () => new Map((await (await page.request.get(origin + "/api/designs")).json()).map((design) => [design.id, design]));

	// Stripes in one solid body.
	const chat = await say("I want to test my AMS. Design a tray with colored stripes.", answers.tray);
	await page.goto(`${origin}/chats/${chat}`);
	await page.getByText("The tray has three stripes around its rim.").waitFor();
	const [colors, saved] = told.slice(-2);
	for (const result of [colors, saved]) for (const color of [WHITE, RED, GREEN, BLUE]) assert.ok(result.includes(color), result);
	await shows(view, "red green blue", "the chat card");
	await shot("chat-card");
	const tray = (await designs()).get("ams-bench-tray").versions[0];
	assert.deepEqual(tray.bodies[0].bands, [
		{ color: WHITE, to: 4 },
		{ color: RED, from: 4, to: 7 },
		{ color: GREEN, from: 7, to: 10 },
		{ color: BLUE, from: 10, to: 13 },
		{ color: WHITE, from: 13 },
	]);
	for (const url of tray.pictures.slice(0, 1)) assert.equal(await picture(url), "red green blue");
	await page.goto(`${origin}/designs/ams-bench-tray`);
	await shows(view, "red green blue", "the design page");
	await shot("design-page");

	// A taller tray keeps the stripes at its rim, and the version the user saves has them there.
	await page.goto(`${origin}/designs/ams-bench-tray/adjust?v=1`);
	const height = page.getByRole("textbox", { name: /tray height/i });
	await height.fill("25 mm");
	await height.press("Enter");
	await page.locator(".model-view canvas[data-triangles]").waitFor();
	await shows(view, "red green blue", "the page to adjust it");
	await shot("adjust");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
	await page.waitForURL(/ams-bench-tray(\?|$)/);
	const [taller, first] = (await designs()).get("ams-bench-tray").versions;
	assert.deepEqual(
		taller.bodies[0].bands.map(({ from }) => from),
		[undefined, 14, 17, 20, 23],
	);
	assert.deepEqual(first.paint, tray.paint);

	// Separate parts, one of them with colors of its own by height, and turned over where it is put together.
	const other = await say("Design a door sign in several colors.", answers.sign);
	await page.goto(`${origin}/chats/${other}`);
	await page.getByText("The sign is in two parts.").waitFor();
	await page.locator(".part-label", { hasText: "Bar" }).waitFor();
	await shows(view, "blue green red", "the parts put together, with the bar upside down");
	await shot("parts");
	const { bodies } = (await designs()).get("door-sign").versions[0];
	assert.deepEqual(
		bodies.map(({ color, bands }) => color ?? bands.map(({ color }) => color)),
		[BLUE, [RED, GREEN]],
	);
	await page.goto(`${origin}/designs/door-sign`);
	await shows(view, "blue red green", "the parts as they print");

	// Without chosen colors nothing changes.
	const third = await say("Design a block", answers.plain);
	await page.goto(`${origin}/chats/${third}`);
	await page.getByText("A plain block.").waitFor();
	assert.ok(told.at(-1).includes("None chosen"));
	const block = (await designs()).get("plain-block").versions[0];
	assert.ok(!("paint" in block));

	const choices = page.getByRole("group", { name: "Colors" });
	const load = (...loaded) => {
		printer.report.ams.ams[0].tray = loaded.map((tray_color, id) => ({ id: String(id), tray_type: "PLA", tray_info_idx: "GFA00", tray_color }));
		return printer.say({}, true);
	};
	const form = async (design) => {
		await page.goto(`${origin}/slicing?design=${design}`);
		await page.getByRole("button", { name: "Slice", exact: true }).waitFor();
		await page.getByRole("combobox", { name: "Printer" }).waitFor();
	};
	const slice = async () => {
		await page.getByRole("button", { name: "Prototype", exact: true }).click();
		await page.getByRole("button", { name: "Slice", exact: true }).click();
		await page.getByText("Slicing", { exact: true }).waitFor();
		if (await spools.count()) assert.equal(await note.count(), 0);
		await page.getByRole("button", { name: "Add to queue" }).waitFor({ timeout: 60000 });
	};
	const queue = async (name) => {
		await page.getByRole("button", { name: "Add to queue" }).click();
		await page.waitForURL(origin + "/prints");
		await page.locator(".column li, li", { hasText: name }).getByRole("button", { name: "Review print" }).click();
		await page.getByRole("button", { name: "Approve print" }).waitFor();
	};
	const spools = page.getByRole("list", { name: "Spools" });
	const note = page.getByText(NOTE);

	// One loaded spool is a print in one filament, and it says so.
	await form("ams-bench-tray");
	await note.waitFor();
	await page.getByText("load at least two PLA spools").waitFor();
	assert.equal(await choices.count(), 0);
	await shot("slice-one-spool");

	// Each stripe gets the spool that looks most like it, and another when the person picks one.
	await load("DE2B30FF", "00AE42FF", "0A5AC8FF", "FFFFFFFF");
	await form("ams-bench-tray");
	const spool = (color) => page.getByRole("combobox", { name: `Spool for ${color}` });
	await choices.waitFor();
	const chosen = async () => Promise.all(["white", "red", "green", "blue"].map((color) => spool(color).inputValue()));
	assert.deepEqual(await chosen(), ["3", "0", "1", "2"]);
	assert.equal(await note.count(), 0);
	await spool("blue").selectOption("1");
	assert.deepEqual(await chosen(), ["3", "0", "1", "1"]);
	await spool("green").selectOption("2");
	await choices.scrollIntoViewIfNeeded();
	await shot("slice");
	await slice();
	const pairs = ["White AMS A4 white", "Red AMS A1 red", "Green AMS A3 blue", "Blue AMS A2 green"];
	const listed = async () => (await spools.getByRole("listitem").allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
	assert.deepEqual(await listed(), pairs);
	await page.getByText(/^Color changes add \d+ min and [\d.]+ g\./).waitFor();
	assert.equal(await note.count(), 0);
	await shot("sliced");
	await queue("AMS bench tray");
	assert.deepEqual(await listed(), pairs);
	await spools.scrollIntoViewIfNeeded();
	await shot("approve");

	// Another spool in one of the trays needs a new approval, which shows it.
	await load("DE2B30FF", "00AE42FF", "FF6A13FF", "FFFFFFFF");
	await page.getByRole("button", { name: "Approve print" }).click();
	await page.getByText(/Changed after approval/).waitFor();
	await page.getByText(/Changed after approval/).scrollIntoViewIfNeeded();
	await shot("spool-changed");
	assert.equal(printer.starts.length, 0);
	await load("DE2B30FF", "00AE42FF", "0A5AC8FF", "FFFFFFFF");
	await page.goto(`${origin}/prints`);
	await page.getByRole("button", { name: "Review print" }).click();
	await page.getByRole("button", { name: "Approve print" }).click();
	for (let i = 0; i < 100 && !printer.starts.length; i++) await page.waitForTimeout(100);
	const [start] = printer.starts;
	assert.deepEqual([start.use_ams, start.ams_mapping], [true, [3, 0, 2, 1]]);
	assert.deepEqual(
		start.ams_mapping2,
		[3, 0, 2, 1].map((slot_id) => ({ ams_id: 0, slot_id })),
	);
	const board = async () => (await page.request.get(`${origin}/api/board`)).json();
	for (let i = 0; i < 100 && printer.report.gcode_state !== "RUNNING"; i++) await page.waitForTimeout(100);
	await page.waitForTimeout(500);
	await printer.say({ gcode_state: "FINISH" });

	// Printed again, it takes the same colors from where they are now, and doesn't make do with another.
	const record = async () => (await board()).done[0]?.record?.id;
	for (let i = 0; i < 100 && !(await record()); i++) await page.waitForTimeout(100);
	const again = async () => post("/api/queue/reprint", { data: { record: await record() } });
	await load("DE2B30FF", "00AE42FF", "FF6A13FF", "FFFFFFFF");
	assert.match(await (await again()).text(), /doesn't have the spools of that print/);
	await load("FFFFFFFF", "0A5AC8FF", "00AE42FF", "DE2B30FF");
	const reprint = await (await again()).json();
	await page.goto(origin + reprint.url);
	await page.getByRole("button", { name: "Approve print" }).waitFor();
	assert.deepEqual(await listed(), ["White AMS A1 white", "Red AMS A4 red", "Green AMS A2 blue", "Blue AMS A3 green"]);
	await page.getByRole("button", { name: "Decline" }).click();
	await page
		.getByText("Decision received.")
		.or(page.getByText(/Declined/))
		.first()
		.waitFor();
	await load("DE2B30FF", "00AE42FF", "0A5AC8FF", "FFFFFFFF");

	// In a chat the agent leaves the choice of spools to the studio, and the card in the chat lists them.
	const asked = await say("Print the tray in color.", [
		[
			"execute",
			{
				code: `const file = await studio.design_file({ design_id: "ams-bench-tray", version: 1 });
return await studio.prepare_print({ file_id: file.library_file_id, mode: "prototype", filament_presets: ["Bambu PLA Basic @BBL A1M"], spools: [] });`,
			},
		],
		"Approve it on the card.",
	]);
	await page.goto(`${origin}/chats/${asked}`);
	await page.getByRole("button", { name: "Plate is clear, print it" }).waitFor({ timeout: 60000 });
	assert.deepEqual(await listed(), ["White AMS A4 white", "Red AMS A1 red", "Green AMS A2 green", "Blue AMS A3 blue"]);
	await spools.scrollIntoViewIfNeeded();
	await shot("chat-approval");

	// Separate parts print in their colors the same way.
	await form("door-sign");
	assert.deepEqual(await Promise.all(["blue", "red", "green"].map((color) => spool(color).inputValue())), ["2", "0", "1"]);
	await slice();
	const sign = ["Blue AMS A3 blue", "Red AMS A1 red", "Green AMS A2 green"];
	assert.deepEqual(await listed(), sign);
	await queue("Door sign");
	assert.deepEqual(await listed(), sign);
	assert.equal(await note.count(), 0);

	// A design without colors says nothing about them.
	const noted = async () => assert.equal((await choices.count()) + (await spools.count()) + (await note.count()), 0);
	await form("plain-block");
	await noted();
	await slice();
	await noted();
	await page.getByRole("combobox", { name: "Spool" }).selectOption("0");
	await queue("Plain block");
	await noted();
	assert.equal(printer.starts.length, 1);
});
