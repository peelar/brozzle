// The design helper, with a scripted model. Needs solidcraft-cli. Without a test Bambuddy only the studio without a printer is tested.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Design, Draft } from "../src/api.ts";
import { createStudio, until } from "./driver.ts";

const BAMBUDDY = process.env.TEST_BAMBUDDY_URL;
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
type Result = { text: string; isError: boolean };

for (const [where, env, skip] of [
	["with a printer", { BAMBUDDY_URL: BAMBUDDY ?? "" }, !BAMBUDDY && "TEST_BAMBUDDY_URL is not set"],
	["without a printer", { BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "" }, false],
] as const)
	describe(`a design is made by a helper of the agent, ${where}`, { skip: skip || (!hasCad && "solidcraft-cli is not installed") }, () => {
		let studio: ReturnType<typeof createStudio>;
		const open = () => studio.open(env);
		const isWorking = async () => (await studio.ask<number>("working")) > 0;

		beforeEach(async () => {
			studio = createStudio();
			await open();
		});
		afterEach(() => studio.kill());

		it("has the printer's tools only with a printer", async () => {
			const tools = await studio.ask<string[]>("tools");
			for (const name of ["design", "list_designs", "import_makerworld"]) assert.ok(tools.includes(name), name);
			for (const name of ["add_to_queue", "slice_model", "request_print"]) assert.equal(tools.includes(name), where === "with a printer", name);
		});

		it("gives the helper's answer to the agent", async () => {
			assert.equal(await studio.ask("say", { text: "design a hook" }), "done");
			const [result] = await studio.ask<Result[]>("results");
			assert.match(result!.text, /Task 1 is done/);
			assert.match(result!.text, /What the user wrote:/);
			assert.equal(result!.isError, false);
		});

		it("designs with the model chosen in Settings from the next design on", async () => {
			await studio.ask("say", { text: "design a hook" });
			await studio.ask("choose", { designerModel: "gpt-6.2-sol" });
			await studio.ask("say", { text: "design a shelf" });
			assert.deepEqual([...new Set(await studio.ask<string[]>("designedWith"))], ["gpt-6.3-astra", "gpt-6.2-sol"]);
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

		it("goes on with the same helper after a crash", async () => {
			await studio.ask("begin", { text: "design a hook" });
			await until("the helper works", isWorking);
			await studio.kill();
			await open();
			await studio.ask("idle");
			const results = await studio.ask<Result[]>("results");
			assert.equal(results.length, 1);
			assert.match(results[0]!.text, /Task 1 is done/);
			assert.equal((await studio.ask<string[]>("designs")).length, 1);
		});

		it("stops the helper with the agent", async () => {
			await studio.ask("begin", { text: "design a hook" });
			await until("the helper works", isWorking);
			await studio.ask("stop");
			assert.equal(await isWorking(), false);
			assert.equal((await studio.ask<Result[]>("results"))[0]?.isError, true);
			assert.equal(await studio.ask("say", { text: "design a clip" }), "done");
		});

		it("remembers the last task only when told to, and only within a chat", async () => {
			const tasks = async () => (await studio.ask<Result[]>("results")).map(({ text }) => /Task (\d)/.exec(text)?.[1]);
			await studio.ask("say", { text: "design a hook" });
			await studio.ask("say", { text: "more: design a wider hook" });
			await studio.ask("say", { text: "design a clip" });
			await studio.ask("reset");
			await studio.ask("say", { text: "more: design a box" });
			assert.deepEqual(await tasks(), ["1", "2", "1", "1"]);
			const { text } = (await studio.ask<Result[]>("results"))[1]!;
			assert.match(text, /wider hook/);
			assert.doesNotMatch(text, /design a hook/);
		});

		it("knows nothing of the designs in another chat", async () => {
			await studio.ask("say", { text: "design a hook" });
			await studio.ask("say", { chat: "second", text: "more: design a clip" });
			const [result] = await studio.ask<Result[]>("results", { chat: "second" });
			assert.match(result!.text, /Task 1 is done/);
			assert.doesNotMatch(result!.text, /hook/);
		});

		it("keeps the design of a chat open, for the next designer of that chat only", async () => {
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
