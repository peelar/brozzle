// Designing in a chat, with a scripted model, in a studio without a printer. Needs solidcraft-cli.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Design, Draft } from "../src/api.ts";
import { createStudio, until } from "./driver.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
/** One pixel, as a PNG. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
type Result = { text: string; isError: boolean };

describe("the agent designs in its chat, without a printer", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	let studio: ReturnType<typeof createStudio>;
	const open = () => studio.open({});
	const isBusy = async () => (await studio.ask<{ busy: boolean }[]>("chats")).some(({ busy }) => busy);

	beforeEach(async () => {
		studio = createStudio();
		await open();
	});
	afterEach(() => studio.kill());

	it("has the printer's tools only with a printer", async () => {
		const tools = await studio.ask<string[]>("tools");
		for (const name of ["new_design", "batch", "save_version", "search", "execute"]) assert.ok(tools.includes(name), name);
		for (const name of ["add_to_queue", "slice_model", "request_print"]) assert.ok(!tools.includes(name), name);
		const index = await studio.ask<Result>("use", { tool: "search", args: { query: "api" } });
		assert.match(index.text, /studio.list_designs/);
		assert.doesNotMatch(index.text, /add_to_queue|slice_model|request_print/);
		const denied = await studio.ask<Result>("use", { tool: "execute", args: { code: "return await studio.add_to_queue({library_file_id:1})" } });
		assert.equal(denied.isError, true);
	});

	it("shows a design that came in one go as it was built", async () => {
		await studio.ask("say", { text: "design tower" });
		const told = await until("the page heard of every change", async () => {
			const told = await studio.ask<{ draft: Draft; shapes: number[] }[]>("told");
			return told.length === 3 && told;
		});
		const [empty, built, changed] = told;
		assert.equal(empty!.draft.bodies, 0);
		// Three boxes. The sketch between them changes nothing that can be seen.
		assert.equal(built!.draft.steps, 3);
		assert.ok(built!.shapes.every((size) => size > 0));
		// A change of an earlier step has no way to show.
		assert.equal(changed!.draft.steps, undefined);
		assert.ok(changed!.draft.revision > built!.draft.revision);
		assert.equal((await studio.ask<Draft>("draft")).steps, undefined);
	});

	it("stops when told to, and designs again", async () => {
		await studio.ask("begin", { text: "design a hook" });
		await until("it works", isBusy);
		await studio.ask("stop");
		assert.equal(await isBusy(), false);
		assert.equal(await studio.ask("say", { text: "design box 20" }), "done");
		assert.equal((await studio.ask<Design[]>("saved")).length, 1);
	});

	it("a slow review neither blocks another chat nor publishes after cancellation", { timeout: 45000 }, async () => {
		await studio.ask("begin", { text: "design box 20", userText: "hold review" });
		await until("the reviewer has the rendered box", () => studio.ask<boolean>("reviewing"), 20);
		assert.deepEqual(await studio.ask("saved"), []);
		await studio.ask("say", { chat: "other", text: "design box 30" });
		const boxes = async () => (await studio.ask<Design[]>("saved")).map((d) => d.versions[0]!.size);
		assert.deepEqual(await boxes(), [[30, 30, 5]]);
		await studio.ask("stop");
		await studio.ask("resumeReview");
		await studio.ask("idle");
		assert.deepEqual(await boxes(), [[30, 30, 5]]);
	});

	it("a malformed visual verdict stays uncertain and a reset leaves that request behind", async () => {
		const status = async (size: number) =>
			(await studio.ask<Design[]>("saved")).find((d) => d.versions[0]!.size[0] === size)?.versions[0]?.verification?.checks.find((c) => c.kind === "visual")
				?.status;
		await studio.ask("say", { text: "design box 20", userText: "broken review" });
		assert.equal(await status(20), "unknown");
		await studio.ask("reset");
		await studio.ask("say", { text: "design box 30" });
		assert.equal(await status(30), "pass");
	});

	it("takes over the open design and the design model of a studio with a separate designer", async () => {
		await studio.ask("say", { text: "design box 20" });
		const before = await studio.ask<Draft>("draft");
		const chat = await studio.ask<string>("chat");
		await studio.ask("age", { defaults: { chatModel: "gpt-6-luna", chatEffort: "low", designerModel: "gpt-6.2-sol" } });
		await studio.kill();
		// The designer's conversation came after the chat's.
		const folder = join(studio.data, "draft");
		for (const type of ["sc", "json"]) renameSync(join(folder, `${chat}.${type}`), join(folder, `999.${type}`));
		await open();
		assert.deepEqual(await studio.ask("defaults"), { chatModel: "gpt-6.2-sol", namedOld: true, joinedModels: true });
		assert.equal((await studio.ask<Draft>("draft")).revision, before.revision);
		await studio.ask("say", { text: "design copy" });
		const copy = (await studio.ask<Design[]>("saved")).find(({ name }) => name === "Copy");
		assert.deepEqual(copy?.versions[0]?.size, [20, 20, 5]);
		assert.ok(readdirSync(folder).every((name) => name.startsWith(`${chat}.`)));
	});

	it("still sees the user's pictures once a long chat was summarized, until a new topic", async () => {
		const pictures = () => studio.ask<string[]>("pictures");
		const long = "word ".repeat(20_000);
		await studio.ask("say", { text: "my sketch", picture: PIXEL });
		await studio.ask("say", { text: long });
		await studio.ask("summarize");
		await studio.ask("say", { text: "go on" });
		assert.deepEqual(await pictures(), [PIXEL]);
		// A second summary replaces the first, and a restart forgets what was looked up.
		await studio.ask("say", { text: long });
		await studio.ask("summarize");
		await studio.kill();
		await open();
		await studio.ask("say", { text: "go on" });
		assert.deepEqual(await pictures(), [PIXEL]);
		await studio.ask("reset");
		await studio.ask("say", { text: "something else" });
		assert.deepEqual(await pictures(), []);
	});

	it("keeps the design of a chat open, for that chat only", async () => {
		const draft = (chat = "first") => studio.ask<Draft | null>("draft", { chat });
		assert.equal(await draft(), null);
		await studio.ask("say", { text: "design box 20" });
		const first = (await draft())!;
		assert.equal(first.bodies, 1);
		assert.deepEqual(first.base, { id: "box", version: 1, newest: 1 });
		assert.equal(await draft("second"), null);
		assert.match(await studio.ask("change", { change: { revision: first.revision - 1, step: "back" } }), /changed since/);
		assert.match(await studio.ask("change", { chat: "second", change: { revision: first.revision, step: "back" } }), /changed since/);
		await studio.kill();
		await open();
		assert.equal((await draft())!.revision, first.revision);

		await studio.ask("say", { chat: "second", text: "design copy" });
		await studio.ask("say", { text: "design copy" });
		const copies = (await studio.ask<Design[]>("saved")).filter(({ name }) => name === "Copy");
		assert.deepEqual(
			copies.map(({ versions }) => versions.map(({ size }) => size)),
			[[[20, 20, 5]]],
		);
		assert.deepEqual((await draft())!.base, { id: "copy", version: 1, newest: 1 });
	});

	it("keeps designs apart that two chats have made at once, also across a crash", async () => {
		const busy = async () => (await studio.ask<{ busy: boolean }[]>("chats")).filter((chat) => chat.busy).length;
		const sizes = async () => (await studio.ask<Design[]>("saved")).flatMap(({ versions }) => versions.map(({ size }) => size.join(" x ")));
		await studio.ask("begin", { text: "design box 20" });
		await studio.ask("begin", { chat: "second", text: "design box 30" });
		assert.equal(await busy(), 2);
		// Each has its model open by now, and none has saved it.
		await new Promise((resolve) => setTimeout(resolve, 900));
		assert.deepEqual(await sizes(), []);
		await studio.kill();
		await open();
		// Saving takes pictures from six sides.
		await until("both are done", async () => (await busy()) === 0, 90);
		assert.deepEqual((await sizes()).sort(), ["20 x 20 x 5", "30 x 30 x 5"]);
	});

	it("goes back and forward through versions, goes on from any of them, and loses nothing", async () => {
		type Call = { text: string; isError: boolean };
		const use = async (tool: string, args: object = {}) => {
			const result = await studio.ask<Call>("use", { tool, args });
			assert.equal(result.isError, false, `${tool}: ${result.text}`);
			return result.text;
		};
		const draft = async (chat = "first") => (await studio.ask<Draft>("draft", { chat }))!;
		const width = async () => (await draft()).parameters.find(({ name }) => name === "w")!.value;
		const step = async (way: "back" | "forward") => {
			assert.equal(await studio.ask("change", { change: { revision: (await draft()).revision, step: way } }), null);
			return width();
		};
		const plate = async () => (await studio.ask<Design[]>("saved")).find(({ id }) => id === "plate")!;
		const save = (note: string) => use("save_version", { design_id: "plate", name: "Plate", kind: "one-off", note });
		const widen = (value: string) => use("call_command", { id: "parameters.change", params: { name: "w", value } });
		const tweak = async (w: string) => assert.equal(await studio.ask("change", { change: { revision: (await draft()).revision, parameters: { w } } }), null);

		await use("new_design", { name: "Plate" });
		await widen("20 mm");
		await use("call_command", { id: "solid.box", params: { length: "w", width: 20, height: 5 } });
		await use("save_version", { name: "Plate", kind: "one-off", note: "one" });
		await widen("30 mm");
		await save("two");
		await widen("40 mm");
		await save("three");
		await studio.ask("news");

		// Saved steps aren't gone through one by one.
		assert.equal(await step("back"), 30);
		assert.equal((await plate()).current, 2);
		assert.match(await studio.ask("news"), /went to v2 of plate/);
		assert.equal(await step("back"), 20);
		assert.match(await studio.ask("change", { change: { revision: (await draft()).revision, step: "back" } }), /first version/);
		assert.equal(await step("forward"), 30);

		// A change goes on from the version the design is on, without a warning. The later one stays.
		await widen("35 mm");
		await save("four, from two");
		const four = await plate();
		assert.deepEqual([four.current, four.versions[0]!.from, four.versions.length], [4, 2, 4]);
		assert.equal(four.versions[0]!.chat, await studio.ask("chat"));
		assert.equal(await step("back"), 30);
		assert.equal(await step("forward"), 35);

		// What isn't saved: step by step, and kept as a version once the person goes past it.
		await tweak("36 mm");
		await tweak("37 mm");
		assert.equal(await step("back"), 36);
		assert.equal(await step("back"), 35);
		assert.equal((await draft()).unsaved, false);
		assert.equal((await plate()).versions.length, 4);
		assert.equal(await step("back"), 30);
		assert.deepEqual([(await plate()).current, (await plate()).versions.length], [2, 5]);
		assert.equal(await step("forward"), 35);
		assert.equal(await step("forward"), 37);

		// After a crash there are no steps to go through, so it goes back in one.
		await tweak("38 mm");
		await studio.kill();
		await open();
		assert.equal(await width(), 38);
		assert.equal(await step("back"), 37);
		assert.equal(await step("forward"), 38);
		assert.equal((await draft()).name, "Plate");

		// From the page of the design, for a chat that has unsaved work.
		await tweak("39 mm");
		assert.deepEqual(await studio.ask("go", { design: "plate", to: 1 }), { design: "plate", version: 1 });
		assert.equal(await width(), 20);
		const kept = await plate();
		assert.equal(kept.current, 1);
		assert.ok(kept.versions.some(({ size }) => size[0] === 39));

		// The agent goes there when asked, and what it hadn't saved survives another design.
		assert.match(await use("go_to_version", { design_id: "plate", version: 3 }), /"version":3/);
		assert.deepEqual([await width(), (await plate()).current], [40, 3]);
		await widen("41 mm");
		assert.match(await use("new_design", { name: "Other" }), /unsaved_changes_kept_as/);
		assert.deepEqual([(await plate()).current, (await plate()).versions[0]!.size[0]], [3, 41]);
		// Opening another one with nothing to keep makes no version.
		const count = (await plate()).versions.length;
		await use("open_design", { design_id: "plate" });
		await use("open_design", { design_id: "plate", version: 1 });
		assert.equal((await plate()).versions.length, count);
		assert.equal((await studio.ask<Design[]>("saved")).length, 1);
		// An older one that the agent opened is saved without a warning too.
		await widen("21 mm");
		await save("from one");
		assert.deepEqual([(await plate()).versions[0]!.from, (await plate()).current], [1, count + 1]);

		// A chat with an older version open goes on from the one the design is on.
		await studio.ask("use", { chat: "second", tool: "open_design", args: { design_id: "plate" } });
		await widen("22 mm");
		await save("again");
		assert.match(await studio.ask("news", { chat: "second" }), new RegExp(`v${count + 2} of plate`));
		assert.equal((await draft("second")).parameters[0]!.value, 22);
	});

	it("finds the chat of versions saved before they kept it", async () => {
		await studio.ask("say", { text: "design box 20" });
		const path = join(studio.data, "designs", "box", "v1", "version.json");
		const { chat, from: _from, ...old } = JSON.parse(readFileSync(path, "utf8"));
		await studio.kill();
		writeFileSync(path, JSON.stringify(old));
		await open();
		const found = await until("it was looked up", async () => (await studio.ask<Design[]>("saved"))[0]!.versions[0]!.chat);
		assert.equal(found, chat);
	});
});
