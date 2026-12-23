// Designing in a chat, with a scripted model, in a studio without a printer. Needs solidcraft-cli.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, renameSync } from "node:fs";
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
		assert.deepEqual(first.base, { id: "box", version: 1 });
		assert.equal(await draft("second"), null);
		assert.match(await studio.ask("change", { change: { revision: first.revision - 1, step: "undo" } }), /changed since/);
		assert.match(await studio.ask("change", { chat: "second", change: { revision: first.revision, step: "undo" } }), /changed since/);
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
		assert.deepEqual((await draft())!.base, { id: "copy", version: 1 });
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
});
