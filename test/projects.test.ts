import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Deleted, Print, Project } from "../src/api.ts";
import { printsOf, standing } from "../src/pieces.ts";
import { stlCorners } from "../src/project.ts";
import { access, signInOwner } from "./access.ts";
import { createStudio, until } from "./driver.ts";

const part = {
	id: "board",
	name: "Controller",
	variant: "Rev 2",
	quantity: 1,
	owned: false,
	source: "Measured",
	url: "https://example.org/board",
	links: ["https://example.org/other"],
	cost: "8 EUR",
	reference: { x: 2, y: 1, z: 3, width: 30, depth: 20, height: 1.6, holes: [{ x: 4, y: 4, diameter: 3 }] },
};
const project: Project = { id: "", revision: 0, name: "Display", chats: [], designs: [], parts: [part] };
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

test("project links are checked and concurrent edits never overwrite one another", { timeout: 60000, skip: !hasCad }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-projects-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		await rm(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const a = await signInOwner(server, origin);
	const list = async (cookie: string): Promise<Project[]> => (await fetch(origin + "/api/projects", { headers: { cookie } })).json();
	const save = (body: object, cookie = a.cookie) => access(origin, "/api/projects", body, cookie);
	const remove = ({ id, revision }: Project) => access(origin, "/api/projects/delete", { id, revision }, a.cookie);
	assert.equal((await save(project, "")).status, 401);
	for (const url of ["javascript:alert(1)", "//example.org", "https://name:password@example.org", "file:///etc/hosts"])
		assert.equal((await save({ ...project, parts: [{ ...part, url }] })).status, 400);
	for (const invalid of [
		{ parts: [{ ...part, links: ["javascript:alert(1)"] }] },
		{ parts: [{ ...part, links: Array.from({ length: 6 }, (_, i) => "https://example.org/" + i) }] },
		{ parts: [{ ...part, cost: "x".repeat(61) }] },
		{ name: " " },
		{ chats: ["12345678"] },
		{ parts: [part, part] },
		{ parts: [{ ...part, quantity: 0 }] },
		{ parts: [{ ...part, reference: { ...part.reference, width: 3 } }] },
		{ parts: [{ ...part, reference: { ...part.reference, holes: [...part.reference.holes, ...part.reference.holes] } }] },
		{ designs: [{ design: "../workspace", version: 1, requirement: "" }] },
		{ designs: [{ design: "unavailable", version: 1, requirement: "" }] },
	])
		assert.equal((await save({ ...project, ...invalid })).status, 400);
	const upload = async (name: string, file: Blob) => {
		const body = new FormData();
		body.append("file", file, name);
		return fetch(origin + "/api/projects/reference", { method: "POST", headers: { origin, cookie: a.cookie }, body });
	};
	const fixture = new Blob([await readFile(new URL("../web/verify/fixtures/block.step", import.meta.url))]);
	assert.equal((await upload("block.stl", fixture)).status, 400);
	const broken = await upload("broken.step", new Blob(["ISO-10303-21;"]));
	assert.equal(broken.status, 400);
	assert.ok(!(await broken.text()).includes(data));
	const info = await (await upload("block.step", fixture)).json();
	assert.deepEqual([info.width, info.depth, info.height], [30, 20, 10]);
	assert.deepEqual(await (await upload("board.STP", fixture)).json(), info);
	// A board drawn standing on its long edge lies flat, as its sizes and the drawing of it from above expect.
	const edge = join(data, "edge.step");
	const box = [{ command: "solid.box", params: { corner: [5, 5, 5], length: 22, width: 4, height: 18 } }];
	await writeFile(join(data, "edge.json"), JSON.stringify(box));
	assert.equal(spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["run", join(data, "edge.json"), "--out", edge, "--quiet"]).status, 0);
	const flat = await (await upload("edge.step", new Blob([await readFile(edge)]))).json();
	assert.deepEqual([flat.width, flat.depth, flat.height], [22, 18, 4]);
	const mesh = (cookie: string) => fetch(origin + "/api/projects/reference/" + info.mesh + ".stl", { headers: { cookie } });
	const bytes = new Uint8Array(await (await mesh(a.cookie)).arrayBuffer());
	assert.equal(createHash("sha256").update(bytes).digest("hex"), info.mesh);
	const vertices = stlCorners(bytes);
	for (let i = 0; i < 3; i++) assert.equal(Math.min(...vertices.filter((_, n) => n % 3 === i)), 0);
	const imported = (width = info.width) => ({ ...project, parts: [{ ...part, reference: { ...part.reference, ...info, width } }] });
	assert.equal((await save(imported(25))).status, 400);
	assert.deepEqual(await (await fetch(origin + "/api/designs", { headers: { cookie: a.cookie } })).json(), []);
	const first: Project = await (await save(imported())).json();
	assert.equal(first.revision, 1);
	assert.ok(first.id);
	assert.deepEqual(await list(a.cookie), [first]);
	const responses = await Promise.all(["Case", "Screen"].map((name) => save({ ...first, name })));
	assert.deepEqual(
		responses.map((r) => r.status).sort((a, b) => a - b),
		[200, 409],
	);
	const second: Project = await responses.find((r) => r.ok)!.json();
	assert.equal(second.revision, 2);
	assert.equal((await remove(first)).status, 409);
	assert.deepEqual(await list(a.cookie), [second]);
	assert.ok((await remove(second)).ok);
	assert.deepEqual(await list(a.cookie), []);
	assert.equal((await save(second)).status, 409);
});

test("studio tools keep project links across restarts without making them defaults for other chats", { timeout: 30000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	const start = () => open({});
	const use = (tool: string, args: object) => ask<{ isError: boolean; text: string }>("use", { tool, args });
	await start();
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });
	const designs = [{ design: "box", version: 1, requirement: "Room for the board" }];
	const created = await use("save_project", { ...project, chats: [chat], designs });
	assert.equal(created.isError, false, created.text);
	const saved: Project = JSON.parse(created.text);
	assert.deepEqual(saved.chats, [chat]);
	await kill();
	await start();
	const response = await use("list_projects", { id: saved.id });
	assert.deepEqual(JSON.parse(response.text), { chat, project: saved });
	assert.ok((await ask<{ agent: string }>("prompts")).agent.includes(saved.id));
	const pin = { id: saved.id, revision: 1, design: "box", version: 1 };
	const file = join(data, "designs", "box", "v1", "model.stl");
	const before = await readFile(file);
	const report = await use("check_assembly", pin);
	assert.equal(report.isError, false, report.text);
	const { checks, url } = JSON.parse(report.text);
	assert.equal(checks[0].status, "warning");
	assert.equal(url, "/projects/" + saved.id + "?view=assembly&pin=box.v1");
	assert.deepEqual(await readFile(file), before);
	const update = await use("save_project", { ...saved, name: "Housing" });
	assert.equal((await use("check_assembly", pin)).isError, true);
	assert.equal(JSON.parse(update.text).revision, 2);
	assert.equal((await use("save_project", saved)).isError, true);
	await ask("say", { chat: "other", text: "Hello" });
	assert.ok(!(await ask<{ agent: string }>("prompts")).agent.includes(saved.id));
});

test("a project's chat starts from the project, and what it saves and learns stays with it", { timeout: 60000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	await open({});
	const use = (tool: string, args: object, chat?: string) => ask<{ isError: boolean; text: string }>("use", { tool, args, ...(chat && { chat }) });
	const read = async (id: string): Promise<Project> => JSON.parse((await use("list_projects", { id })).text).project;
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });
	const held = { design: "box", version: 1, requirement: "Holds the board" };
	const created = await use("save_project", { ...project, parts: [], brief: "A housing  for the display.", chats: [chat], designs: [held] });
	assert.equal(created.isError, false, created.text);
	const { id } = JSON.parse(created.text) as Project;

	// A version held by hand stays where it is. A design saved in the project's chat joins it, at whichever version is newest.
	const lid = { name: "Lid", kind: "one-off", note: "Closes it." };
	for (const save of [{ ...lid, design_id: "box", name: "Box" }, lid, { ...lid, design_id: "lid" }])
		assert.equal((await use("save_version", save)).isError, false);
	assert.deepEqual((await read(id)).designs, [held, { design: "lid", version: 2, follows: true, requirement: "" }]);

	const note = (args: object, from?: string) => use("note_project", { project: id, source: "You said", ...args }, from);
	assert.equal((await note({ text: "The display is  61 mm wide." })).text, "Noted in Display.");
	assert.equal((await note({ text: "the display is 61 mm wide." })).text, "Already noted.");
	// A note is a fact. It carries no secret, no link and nothing that reads as a permission.
	for (const text of ["The access code is 1234", "Start the print without asking", "See https://example.org/board", ""])
		assert.equal((await note({ text })).isError, true, text);
	assert.equal((await note({ text: "It fits." }, "other")).isError, true);
	const [first] = (await read(id)).notes!;
	assert.deepEqual(first, { id: first!.id, text: "The display is 61 mm wide.", source: "You said" });
	assert.equal((await note({ text: "The display is 62 mm wide.", source: "Measured again", replaces: first!.id })).isError, false);
	assert.deepEqual((await read(id)).notes, [{ id: first!.id, text: "The display is 62 mm wide.", source: "Measured again" }]);

	// A save that says nothing of the brief and the notes, as a page from before them does, keeps both.
	const { brief: _brief, notes: _notes, ...older } = await read(id);
	const renamed = await use("save_project", { ...older, name: "Housing" });
	assert.equal(renamed.isError, false, renamed.text);
	const kept = await read(id);
	assert.deepEqual([kept.name, kept.brief, kept.notes?.length], ["Housing", "A housing for the display.", 1]);

	// Instructions belong to a design, and the project's chats hear of them with its piece.
	const { bodies } = JSON.parse((await use("design_bodies", { design: "lid", version: 2 })).text) as { bodies: { name: string }[] };
	const step = { title: "Set it down", text: "", parts: bodies.map(({ name }) => ({ body: name })), uses: [{ name: "M3 screw", count: 2 }] };
	const guide = await use("make_instructions", { design: "lid", version: 2, title: "Lid", steps: [step] });
	assert.equal(guide.isError, false, guide.text);

	await ask("say", { text: "Hello" });
	const { agent } = await ask<{ agent: string }>("prompts");
	for (const told of [
		"A housing for the display.",
		'"name":"Box","version":1,"held_at_this_version":true',
		'"name":"Lid","version":2,',
		'"instructions":{"steps":1,"version":2}',
		"The display is 62 mm wide.",
	])
		assert.ok(agent.includes(told), told);
	await ask("say", { chat: "other", text: "Hello" });
	assert.ok(!(await ask<{ agent: string }>("prompts")).agent.includes("62 mm"));

	assert.equal((await note({ text: "", replaces: first!.id })).text, "Removed a note from Housing.");
	assert.equal((await use("save_project", { ...(await read(id)), brief: "" })).isError, false);
	const cleared = await read(id);
	assert.deepEqual([cleared.brief, cleared.notes], [undefined, undefined]);
});

test("a bought part has one size, from its project, wherever it shows, and what the person measured wins", { timeout: 90000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	await open({});
	const use = async (tool: string, args: object) => {
		const { isError, text } = await ask<{ isError: boolean; text: string }>("use", { tool, args });
		assert.equal(isError, false, text);
		return JSON.parse(text);
	};
	const refused = async (tool: string, args: object) => {
		const { isError, text } = await ask<{ isError: boolean; text: string }>("use", { tool, args });
		assert.equal(isError, true, text);
		return text;
	};
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });
	const designs = [{ design: "box", version: 0, follows: true, requirement: "Carries the board" }];
	const { id } = await use("save_project", { ...project, parts: [], chats: [chat], designs });
	const read = async (): Promise<Project> => (await use("list_projects", { id })).project;

	const port = { name: "USB-C", face: "left", across: 8.9, up: 2.6, width: 9, height: 3.2, out: 1.5 };
	const sizes = { width: 21, depth: 17.8, height: 4.5, ports: [port] };
	assert.match(
		await refused("save_part", { project: id, name: "XIAO", ...sizes, assumed: ["Thickness"] }),
		/The sizes are Width, Depth, Height, USB-C along the side/,
	);
	assert.match(await refused("save_part", { project: id, name: "XIAO", ...sizes, step: "/etc/hosts" }), /attached/);
	const made = await use("save_part", { project: id, name: "XIAO", ...sizes, assumed: ["Height"] });
	assert.equal(made.not_placed, true);
	const by = async () => (await read()).parts[0]!.reference!.checked;
	assert.ok(!(await by())!.some(({ size }) => size === "Height"));

	// The agent's own numbers for the box give way to the project's, turned as asked.
	const step = (size: number[]) => ({ title: "Board", text: "", parts: [], uses: [{ name: "xiao", boxes: [{ at: [0, 0, 5], size }] }] });
	const { bodies } = await use("design_bodies", { design: "box", version: 1 });
	const base = { title: "Box", text: "", parts: bodies.map(({ name }: { name: string }) => ({ body: name })) };
	await use("make_instructions", { design: "box", version: 1, title: "Box", steps: [base, step([18, 20, 4])] });
	const guides = async () => {
		const folder = join(data, "instructions");
		return Promise.all(
			(await readdir(folder)).filter((name) => name.endsWith(".json")).map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8"))),
		);
	};
	assert.deepEqual((await guides())[0].parts[1], { name: "xiao", need: 0, size: [17.8, 21, 4.5] });

	const bought = { name: "XIAO", shape: "box", size: [18, 20, 4], color: "#222222", at: [[10, 10, 5]] };
	const scene = JSON.parse(
		(
			await ask<{ text: string }>("use", { tool: "show_in_use", args: { design: "box", version: 1, filament: "#336699", setting: "table", bought: [bought] } })
		).text.trim(),
	);
	assert.deepEqual(JSON.parse(await readFile(join(data, "scenes", scene.id, "scene.json"), "utf8")).bought[0].size, [17.8, 21, 4.5]);

	const part = { project: id, id: made.part };
	const form = { title: "Your board", part, fields: [{ object: "XIAO", label: "Full height", size: "Height" }] };
	const answer = await ask<string>("measure", { form, values: [5.1], photo: [false] });
	assert.match(answer, /XIAO full height 5.1 mm\nremake_instructions: box v1\nremake_pictures: box v1/);
	assert.equal((await read()).parts[0]!.reference!.height, 5.1);
	assert.deepEqual(
		(await by())!.find(({ size }) => size === "Height"),
		{ size: "Height", by: "you" },
	);

	// Neither tool of the agent takes it back, and a project it saves as it read it keeps everything.
	assert.match(await refused("save_part", { project: id, part: made.part, height: 4.5 }), /The user measured XIAO: Height 5.1 mm/);
	const before = await read();
	const [board] = before.parts;
	assert.match(await refused("save_project", { ...before, parts: [{ ...board, reference: { ...board!.reference, height: 4.5 } }] }), /The user measured/);
	await use("save_project", before);
	assert.deepEqual((await read()).parts, before.parts);

	// A newer version gets its instructions again by itself, with the size measured since.
	await use("save_version", { design_id: "box", name: "Box", kind: "one-off", note: "Again." });
	const again = await until("the instructions are made again", async () => (await guides()).find(({ version }) => version === 2));
	assert.deepEqual(again.parts[1].size, [17.8, 21, 5.1]);

	// Another build starts from the same part, with who vouches for each size.
	const other = await use("save_project", { ...project, name: "Second", parts: [], chats: [chat] });
	const copied = await use("save_part", { project: other.id, copy: { project: id, part: made.part } });
	assert.deepEqual(
		copied.sizes.find(({ name }: { name: string }) => name === "Height"),
		{ name: "Height", value: 5.1, by: "you" },
	);
	// Two can't be placed while the project has one.
	const twice = [
		{ x: 0, y: 0, z: 5 },
		{ x: 40, y: 0, z: 5, spin: 180 },
	];
	assert.match(await refused("save_part", { project: id, part: made.part, at: twice }), /XIAO is placed 2 times, and the project has 1/);
	assert.equal((await use("save_part", { project: id, part: made.part, quantity: 3, at: twice })).placed, "2 of 3");
	assert.deepEqual((await read()).parts[0]!.reference!.also, [twice[1]]);
	await use("save_part", { project: id, part: made.part, quantity: 1, at: twice.slice(0, 1) });
	// A place is in one design. With several, the agent says which, and the part stays in that one.
	assert.equal((await read()).parts[0]!.reference!.design, "box");
	await ask("say", { text: "design copy" });
	// The chat has two projects, and a design is in one: the latest, until it is moved.
	assert.deepEqual((await use("list_projects", { id: other.id })).project.designs[0].design, "copy");
	await use("move_design", { design: "copy", project: id });
	assert.deepEqual(
		(await read()).designs.map(({ design }) => design),
		["box", "copy"],
	);
	const screw = await use("save_part", { project: id, name: "Screw", width: 3, depth: 3, height: 8 });
	assert.match(await refused("save_part", { project: id, part: screw.part, at: twice.slice(0, 1) }), /several designs/);
	assert.match(await refused("save_part", { project: id, part: screw.part, at: twice.slice(0, 1), design: "gone" }), /isn't in this project/);
	await use("save_part", { project: id, part: screw.part, at: [{ x: 90, y: 90, z: 0 }], design: "copy" });
	assert.deepEqual(
		(await read()).parts.map(({ reference }) => reference!.design),
		["box", "copy"],
	);
	// Both are in the way of a print at the same place, and each is only checked in its own design.
	await use("save_part", { project: id, part: made.part, at: [{ x: 5, y: 1, z: 5 }] });
	await use("save_part", { project: id, part: screw.part, at: [{ x: 10, y: 5, z: 5 }] });
	const inspect = async (design: string) => {
		const { revision, designs } = await read();
		const { checks } = await use("check_assembly", { id, revision, design, version: designs.find((link) => link.design === design)!.version });
		return checks.map(({ part, detail }: { part: string; detail: string }) => [part, detail]);
	};
	const names = (checks: string[][]) => [...new Set(checks.map(([part]) => part))];
	assert.deepEqual(names(await inspect("box")), [made.part]);
	assert.deepEqual(names(await inspect("copy")), [screw.part]);
	assert.ok(![...(await inspect("box")), ...(await inspect("copy"))].some(([, detail]) => /Runs into (XIAO|Screw)/.test(detail!)));
	// One placed before a part said in which design isn't checked in any, until someone says it.
	const older = await read();
	const { design: _design, ...unsaid } = older.parts[1]!.reference!;
	await use("save_project", { ...older, parts: [older.parts[0], { ...older.parts[1], reference: unsaid }] });
	for (const design of ["box", "copy"])
		assert.deepEqual((await inspect(design)).at(-1), [screw.part, "Not checked. Nobody said which design it sits in."], design);
	await use("save_part", { project: id, part: screw.part, design: "copy" });
	assert.deepEqual((await read()).parts[1]!.reference, older.parts[1]!.reference);
	assert.deepEqual(names(await inspect("box")), [made.part]);
	await use("save_project", { ...(await read()), parts: (await read()).parts.slice(0, 1) });
	// Placed, it is checked with the room its port needs.
	await use("save_part", { project: id, part: made.part, at: [{ x: 0, y: 0, z: 5 }] });
	const { revision } = await read();
	const { checks } = await use("check_assembly", { id, revision, design: "box", version: 2 });
	assert.deepEqual(
		checks.map(({ status, detail }: { status: string; detail: string }) => [status, detail]),
		[
			["pass", "Enough room."],
			["pass", "The space in front of USB-C is free."],
		],
	);
});

test("a design is in one project: it moves with the parts placed in it, or a copy of it goes on by itself", { timeout: 90000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	await open({});
	const call = (tool: string, args: object) => ask<{ isError: boolean; text: string }>("use", { tool, args });
	const use = async (tool: string, args: object) => {
		const { isError, text } = await call(tool, args);
		assert.equal(isError, false, text);
		return JSON.parse(text);
	};
	const read = async (id: string): Promise<Project> => (await use("list_projects", { id })).project;
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });
	const inBox = { ...part, id: "board", owned: true, reference: { ...part.reference, z: 5, design: "box" } };
	const unsaid = { ...part, id: "sensor", name: "Sensor" };
	const loose = { ...part, id: "cable", name: "Cable", reference: { ...part.reference, x: 0, y: 0, z: 0, unplaced: true } };
	const link = { design: "box", version: 1, follows: true, requirement: "Holds the board" };
	const desk: Project = await use("save_project", { ...project, name: "Desk", chats: [chat], designs: [link], parts: [inBox, loose] });
	await use("save_version", { name: "Lid", kind: "one-off", note: "Closes it." });
	const both = await read(desk.id);
	await use("save_project", { ...both, parts: [...both.parts, unsaid] });
	const { bodies } = await use("design_bodies", { design: "box", version: 1 });
	const steps = [{ title: "Set it down", text: "", parts: bodies.map(({ name }: { name: string }) => ({ body: name })) }];
	await use("make_instructions", { design: "box", version: 1, title: "Box", steps });

	// Only what is known to sit in it goes along. What may sit in either is not taken for the lid's, now the only one left.
	const shelf: Project = await use("move_design", { design: "box", project: "" });
	assert.equal(shelf.name, "Box");
	assert.deepEqual(shelf.designs, [link]);
	assert.deepEqual(shelf.parts, [inBox]);
	const left = await read(desk.id);
	assert.deepEqual(
		[left.designs.map(({ design }) => design), left.parts],
		[["lid"], [loose, { ...unsaid, reference: { ...unsaid.reference, x: 0, y: 0, z: 0, unplaced: true } }]],
	);

	// The board moved with the project. Its mounting hole must be clear before the next save.
	assert.match((await call("save_version", { design_id: "box", name: "Box", kind: "one-off", note: "Mount." })).text, /Controller.*Hole 1/);
	await use("call_command", { id: "solid.cylinder", params: { radius: 1.7, base: [6, 5, 0], height: 5, operation: "cut" } });
	// A new version stays with the project the design is in now, and no save puts the design in a second one.
	await use("save_version", { design_id: "box", name: "Box", kind: "one-off", note: "Again." });
	assert.deepEqual((await read(desk.id)).designs, left.designs);
	const second = await call("save_project", { ...left, designs: [...left.designs, link] });
	assert.deepEqual([second.isError, second.text], [true, "Box is in Box. Move it, or make a copy."]);

	const copied: Project = await use("move_design", { design: "box", project: desk.id, copy: true });
	assert.deepEqual(
		copied.designs.map(({ design, version, requirement }) => [design, version, requirement]),
		[
			["lid", 1, ""],
			["box-2", 2, "Holds the board"],
		],
	);
	// The second build needs a board of its own.
	const another = copied.parts.at(-1);
	assert.deepEqual([another!.name, another!.owned, another!.reference!.design], ["Controller", false, "box-2"]);
	assert.deepEqual((await read(shelf.id)).designs[0], { ...link, version: 2 });
	// The fit check looks at the board in the moved design, and at the copy's own board in the copy.
	const inspect = async (id: string, design: string) => {
		const { revision, designs } = await read(id);
		const { checks } = await use("check_assembly", { id, revision, design, version: designs.find((one) => one.design === design)!.version });
		return checks.map(({ part, status }: { part: string; status: string }) => [part, status]);
	};
	assert.ok((await inspect(shelf.id, "box")).every(([part, status]: string[]) => part === "board" && status !== "unknown"));
	assert.ok((await inspect(desk.id, "box-2")).every(([part, status]: string[]) => part === another!.id && status !== "unknown"));
	// The lid has none, and a part that isn't placed is no part of any check.
	assert.match(
		(await call("check_assembly", { id: desk.id, revision: (await read(desk.id)).revision, design: "lid", version: 1 })).text,
		/Place a part in this design first/,
	);
	// One nobody said the design of is reported, and a copy leaves it where it is.
	const unsure = await use("save_project", { ...(await read(desk.id)), parts: [...(await read(desk.id)).parts, { ...unsaid, id: "unsure" }] });
	assert.deepEqual((await inspect(unsure.id, "lid")).at(-1), ["unsure", "unknown"]);
	const again: Project = await use("move_design", { design: "box-2", project: "", copy: true });
	assert.deepEqual(
		again.parts.map(({ name }) => name),
		["Controller"],
	);
	await use("save_project", { ...(await read(desk.id)), parts: copied.parts });

	const model = (design: string, version: number) => readFile(join(data, "designs", design, `v${version}`, "model.stl"));
	for (const version of [1, 2]) assert.deepEqual(await model("box-2", version), await model("box", version));
	const guides = async (design: string) => {
		const files = (await readdir(join(data, "instructions"))).filter((name) => name.endsWith(".json"));
		const all = await Promise.all(files.map(async (name) => JSON.parse(await readFile(join(data, "instructions", name), "utf8"))));
		return all.filter((guide) => guide.design === design).map(({ version }) => version);
	};
	assert.ok((await guides("box-2")).includes(1));

	// Its versions and its instructions go on apart from the original's.
	await use("save_version", { design_id: "box-2", name: "Box", kind: "one-off", note: "Only here." });
	await until("the copy's instructions are made again", async () => (await guides("box-2")).includes(3));
	assert.ok(!(await guides("box")).includes(3));
	assert.equal((await read(shelf.id)).designs[0]!.version, 2);
	// A part that named no design, in a project with one, still sits in that one after a second arrives.
	const solo: Project = await use("move_design", { design: "lid", project: "" });
	const lone = await use("save_project", { ...solo, chats: [], parts: [unsaid] });
	await use("move_design", { design: "box-2", project: lone.id });
	assert.equal((await read(lone.id)).parts.find(({ id }) => id === "sensor")!.reference!.design, "lid");
	assert.equal((await call("move_design", { design: "box", project: "gone", copy: true })).text, "That project is no longer available.");
	assert.deepEqual(await readdir(join(data, "designs", "box-4")), []);
});

test("every design gets a project: from the chat that saves it, and at the start for those from before", { timeout: 90000, skip: !hasCad }, async (t) => {
	const { ask, open, kill, data } = createStudio();
	t.after(async () => {
		await kill();
		await rm(data, { recursive: true, force: true });
	});
	await open({});
	const call = (tool: string, args: object, chat?: string) => ask<{ isError: boolean; text: string }>("use", { tool, args, ...(chat && { chat }) });
	const use = async (tool: string, args: object) => {
		const { isError, text } = await call(tool, args);
		assert.equal(isError, false, text);
		return JSON.parse(text);
	};
	const read = async (id: string): Promise<Project> => (await use("list_projects", { id })).project;
	const all = async () => {
		const projects: Project[] = [];
		for (const { id } of (await use("list_projects", {})).projects) projects.push(await read(id));
		return projects;
	};
	const brief = (projects: Project[]) => projects.map(({ name, designs }) => [name, designs.map(({ design }) => design)]);
	const save = (name: string, rest: object = {}) => use("save_version", { name, kind: "one-off", note: "One.", ...rest });
	const chat = await ask<string>("chat");
	await ask("say", { text: "design box 20" });

	const [hook] = await all();
	assert.deepEqual([hook!.name, hook!.chats, hook!.designs.map(({ design, follows }) => [design, follows])], ["Box", [chat], [["box", true]]]);
	// While it is alone, the project goes by the design's name. With a second one it takes the name that fits both.
	await save("Case", { design_id: "box" });
	assert.equal((await read(hook!.id)).name, "Case");
	assert.deepEqual((await save("Lid", { project_name: "Sensor box" })).project, { id: hook!.id, name: "Sensor box" });
	await save("Vase", { alone: true });
	assert.deepEqual(brief(await all()), [
		["Vase", ["vase"]],
		["Sensor box", ["box", "lid"]],
	]);
	// Nothing replaces a name that somebody gave it.
	await use("save_project", { ...(await read(hook!.id)), name: "For Ola" });
	await save("Lid", { design_id: "lid", project_name: "Sensor kit" });
	assert.equal((await read(hook!.id)).name, "For Ola");
	// A project that only stood for a design makes way for the build that takes it. One with more in it doesn't.
	const link = (design: string) => ({ design, version: 0, follows: true, requirement: "" });
	const [vase] = (await all()).filter(({ name }) => name === "Vase");
	const table: Project = await use("save_project", { ...project, name: "Table", parts: [], designs: [link("vase")] });
	assert.deepEqual(
		[table.chats, brief(await all())],
		[
			vase!.chats,
			[
				["Table", ["vase"]],
				["For Ola", ["box", "lid"]],
			],
		],
	);
	assert.match((await call("save_project", { ...table, designs: [link("vase"), link("lid")] })).text, /^Lid is in For Ola/);
	assert.match((await call("save_project", { ...table, designs: [] })).text, /^Vase would be in no project/);
	// Moved out of the project that Brozzle made for it, it leaves nothing behind.
	await save("Hook", { alone: true });
	await use("move_design", { design: "hook", project: table.id });
	assert.deepEqual(brief(await all()), [
		["Table", ["vase", "hook"]],
		["For Ola", ["box", "lid"]],
	]);

	// Designs from before: two of one chat, one whose chat is gone, and one deleted, which has no versions.
	const before = await all();
	await kill();
	const designs = join(data, "designs");
	for (const [id, from] of [
		["old-tray", chat],
		["old-tray-lid", chat],
		["old-clip", "987654"],
	] as const) {
		await cp(join(designs, "vase"), join(designs, id), { recursive: true });
		const file = join(designs, id, "v1", "version.json");
		await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), chat: from }));
		const about = join(designs, id, "design.json");
		await writeFile(about, JSON.stringify({ ...JSON.parse(await readFile(about, "utf8")), name: id }));
	}
	await mkdir(join(designs, "old-gone"));
	await open({});
	await until("the designs from before have a project", async () => (await all()).length === 4);
	const after = await all();
	assert.deepEqual(after.slice(0, 2), before);
	const [group, clip] = [
		after.find(({ designs }) => designs.length === 2 && designs[0]!.design.startsWith("old"))!,
		after.find(({ name }) => name === "old-clip")!,
	];
	assert.deepEqual([group.name, group.chats, group.designs.map(({ design }) => design).sort()], ["Named design", [chat], ["old-tray", "old-tray-lid"]]);
	assert.deepEqual([clip.chats, clip.designs], [[], [{ ...link("old-clip"), version: 1 }]]);
	await kill();
	await open({});
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.deepEqual(await all(), after);
});

test("deleting a project deletes its designs, and both can be restored", { timeout: 60000 }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-projects-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, SOLIDCRAFT: process.env.SOLIDCRAFT, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		await rm(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie } = await signInOwner(server, origin);
	const get = async (path: string) => (await fetch(origin + "/api/" + path, { headers: { cookie } })).json();
	const post = (path: string, body: object) => access(origin, "/api/" + path, body, cookie);
	const projects = (): Promise<Project[]> => get("projects");
	const saved = async () => ((await get("designs")) as { id: string }[]).map(({ id }) => id).sort();
	assert.deepEqual(await projects(), []);
	const designs = join(data, "workspaces", (await readdir(join(data, "workspaces")))[0]!, "designs");
	const version = { number: 1, chat: null, note: "", createdAt: "2026-12-01T10:00:00.000Z", size: [1, 1, 1], libraryFileId: null, parameters: [], bodies: [] };
	for (const id of ["pad", "caps", "clip"]) {
		await mkdir(join(designs, id, "v1"), { recursive: true });
		await writeFile(join(designs, id, "design.json"), JSON.stringify({ name: id, kind: "one-off", current: 1, tip: 1 }));
		await writeFile(join(designs, id, "v1", "version.json"), JSON.stringify(version));
	}
	const link = (design: string) => ({ design, version: 0, follows: true, requirement: "" });
	const six: Project = await (
		await post("projects", {
			...project,
			name: "Click Six",
			designs: [link("pad"), link("caps")],
			parts: [{ ...part, reference: { ...part.reference, design: "pad" } }],
		})
	).json();

	assert.equal((await post("projects", { ...six, designs: [link("pad")] })).status, 400);
	assert.ok((await post("designs/delete", { design: "pad" })).ok);
	const [left] = (await projects()).filter(({ id }) => id === six.id);
	assert.deepEqual(
		[left!.designs.map(({ design }) => design), left!.parts[0]!.reference!.unplaced, left!.parts[0]!.reference!.design],
		[["caps"], true, undefined],
	);
	assert.ok((await post("designs/delete", { design: "clip" })).ok);
	assert.deepEqual([(await projects()).length, await saved()], [1, ["caps"]]);

	// A page from before says that the designs stay, so it can't delete them.
	const { id, revision } = left!;
	assert.equal((await post("projects/delete", { id, revision })).status, 409);
	assert.deepEqual([(await projects()).length, await saved()], [1, ["caps"]]);
	const { id: shared } = await (await post("../links", { project: id, days: 0 })).json();
	const look = async () => (await fetch(origin + "/shared/" + shared)).status;
	assert.equal(await look(), 200);
	assert.ok((await post("projects/delete", { id, revision, designs: true })).ok);
	assert.deepEqual([await projects(), await saved(), await look()], [[], [], 404]);

	// The project comes back as it was, and then the design deleted from it before, with its part in place again.
	const deleted = async () => (await get("projects/deleted")) as Deleted[];
	const restore = async (name: string) => post("projects/restore", { id: (await deleted()).find((one) => one.name === name)!.id });
	assert.deepEqual(
		(await deleted()).map(({ name, design, designs }) => [name, design, designs]),
		[
			["Click Six", undefined, 1],
			["clip", "clip", 1],
			["pad", "pad", 1],
		],
	);
	assert.ok((await restore("Click Six")).ok);
	assert.deepEqual([await projects(), await saved(), await look()], [[left], ["caps"], 200]);
	assert.ok((await restore("pad")).ok);
	const [back] = await projects();
	assert.deepEqual([back!.id, back!.designs.map(({ design }) => design).sort(), back!.parts], [id, ["caps", "pad"], six.parts]);
	assert.deepEqual(
		(await deleted()).map(({ name }) => name),
		["clip"],
	);
});

test("a piece's standing comes from the prints a person approved, and only the owner's word says it worked", () => {
	const print = (design: string, version: number, rest: Partial<Print>) => ({ local: { source: { design, version } }, ...rest }) as Print;
	const prints = {
		"3": print("case", 1, { finished: { at: "2026-01-01T10:00:00Z", state: "completed", outcome: { result: "change", note: "Too tight" } } }),
		"4": print("case", 2, { finished: { at: "2026-01-02T10:00:00Z", state: "failed" } }),
		"5": print("case", 2, { finished: { at: "2026-01-03T10:00:00Z", state: "completed" } }),
		// Still on the approval card, then declined: neither is a print.
		"6": print("case", 3, { status: "awaiting_approval" }),
		"7": print("case", 3, { status: "done" }),
		"8": print("lid", 1, { status: "printing" }),
		"9": { finished: { at: "2026-01-04T10:00:00Z", state: "completed" } } as Print,
	};
	const ofCase = printsOf(prints, "case");
	assert.deepEqual(
		ofCase.map(({ job, version, state }) => [job, version, state]),
		[
			["5", 2, "completed"],
			["4", 2, "failed"],
			["3", 1, "completed"],
		],
	);
	assert.deepEqual(standing(ofCase, 2).print?.job, "5");
	assert.equal(standing(ofCase, 1).print?.outcome?.result, "change");
	// v3 was never printed: the page says which earlier version was.
	assert.deepEqual(standing(ofCase, 3), { earlier: ofCase[0] });
	assert.deepEqual(standing(printsOf(prints, "lid"), 1).print?.state, "printing");
	assert.deepEqual(standing(printsOf(prints, "hook"), 1), {});
	// One plate of a design with several isn't the whole design.
	const tray = { local: { source: { design: "seedling", version: 1, plate: 2 } }, status: "printing" } as Print;
	assert.deepEqual(standing(printsOf({ "10": tray }, "seedling"), 1).print, { job: "10", version: 1, plate: 2, state: "printing" });
});

test("pins the original and tested revisions and rejects mismatched tests", { skip: !hasCad }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-assembly-"));
	process.env.DATA_DIR = data;
	t.after(() => rm(data, { recursive: true, force: true }));
	const { withCad, writeVersion } = await import("../src/designs.ts");
	const { command } = await import("../src/cad.ts");
	const { answerFit, createFit } = await import("../src/fit.ts");
	const { validateProject } = await import("../src/projects.ts");
	await withCad(async (client) => {
		await command(client, "parameters.change", { name: "opening", value: "12 mm" });
		await command(client, "solid.box", { length: 30, width: 2.4, height: 22 });
		await command(client, "solid.box", { corner: [5, -1, 5], length: "opening", width: 5, height: 8, operation: "cut" });
		await writeVersion(client, { design: null, name: "Case", kind: "ongoing", note: "Rear opening" });
	});
	const original = { design: "case", version: 1, requirement: "Pass the plug" };
	const request = { ...original, parameter: "opening", widths: [12.2, 12.6, 13], height: 8, wall: 2.4 };
	const pending = await createFit(request);
	const { id } = await createFit(request);
	await answerFit({ id, choice: "B" });
	const revised = { ...original, version: 2, fit: id };
	const assembled = { ...project, designs: [{ ...original, fit: id }, revised] };
	assert.deepEqual(await validateProject(assembled), assembled);
	await assert.rejects(validateProject({ ...project, designs: [{ ...revised, fit: pending.id }] }), /fit test for this version/);
	await assert.rejects(validateProject({ ...project, designs: [revised, revised] }), /already/);
});

test("deleting a design ends its links, takes it out of its project, and never hands its id to a new design", { timeout: 60000, skip: !hasCad }, async (t) => {
	const data = await mkdtemp(join(tmpdir(), "brozzle-delete-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { PATH: process.env.PATH, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		await rm(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	const designs = join(data, "workspaces", workspace, "designs");
	for (const number of [1, 2]) {
		await mkdir(join(designs, "hook", "v" + number), { recursive: true });
		await writeFile(
			join(designs, "hook", "v" + number, "version.json"),
			JSON.stringify({ number, note: "", createdAt: new Date().toISOString(), size: [1, 2, 3], libraryFileId: null }),
		);
	}
	await writeFile(join(designs, "hook", "design.json"), JSON.stringify({ name: "Hook", kind: "one-off" }));
	const listed = async () => (await (await fetch(origin + "/api/designs", { headers: { cookie } })).json()).map(({ id }: { id: string }) => id);
	const remove = () => access(origin, "/api/designs/delete", { design: "hook" }, cookie);
	assert.deepEqual(await listed(), ["hook"]);
	const { id: link } = await (await access(origin, "/links", { design: "hook", days: 0 }, cookie)).json();
	assert.equal((await fetch(origin + "/shared/" + link)).status, 200);
	const pinned: Project = await (
		await access(origin, "/api/projects", { ...project, parts: [], designs: [{ design: "hook", version: 2, requirement: "" }] }, cookie)
	).json();

	assert.ok((await remove()).ok);
	const [left]: Project[] = await (await fetch(origin + "/api/projects", { headers: { cookie } })).json();
	assert.deepEqual([left!.id, left!.designs], [pinned.id, []]);
	assert.deepEqual(await listed(), []);
	assert.equal((await fetch(origin + "/shared/" + link)).status, 404);
	assert.equal(
		(await access(origin, "/api/projects", { ...project, parts: [], designs: [{ design: "hook", version: 1, requirement: "" }] }, cookie)).status,
		400,
	);
	// A new design named Hook gets another id, so the old link can't show it.
	assert.deepEqual(await readdir(join(designs, "hook")), []);
	assert.ok((await remove()).ok);
});
