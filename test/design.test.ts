// The design helper, with a scripted model. Needs solidcraft-cli. Without a test Bambuddy only the studio without a printer is tested.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createStudio, until } from "./driver.ts";

const BAMBUDDY = process.env.TEST_BAMBUDDY_URL;
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
type Result = { text: string; isError: boolean };

for (const [where, env, skip] of [
	["with a printer", { BAMBUDDY_URL: BAMBUDDY ?? "" }, !BAMBUDDY && "TEST_BAMBUDDY_URL is not set"],
	["without a printer", { BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "" }, false],
] as const) describe(`a design is made by a helper of the agent, ${where}`, { skip: skip || (!hasCad && "solidcraft-cli is not installed") }, () => {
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
		for (const name of ["design", "list_designs"]) assert.ok(tools.includes(name), name);
		for (const name of ["add_to_queue", "slice_model", "request_print"]) assert.equal(tools.includes(name), where === "with a printer", name);
	});

	it("gives the helper's answer to the agent", async () => {
		assert.equal(await studio.ask("say", { text: "design a hook" }), "done");
		const [result] = await studio.ask<Result[]>("results");
		assert.match(result!.text, /Task 1 is done/);
		assert.match(result!.text, /What the user wrote:/);
		assert.equal(result!.isError, false);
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

	it("remembers the last task only when told to, and only within a topic", async () => {
		const tasks = async () => (await studio.ask<Result[]>("results")).map(({ text }) => /Task (\d)/.exec(text)?.[1]);
		await studio.ask("say", { text: "design a hook" });
		await studio.ask("say", { text: "more: design a wider hook" });
		await studio.ask("say", { text: "design a clip" });
		await studio.ask("topic");
		await studio.ask("say", { text: "more: design a box" });
		assert.deepEqual(await tasks(), ["1", "2", "1", "1"]);
		const { text } = (await studio.ask<Result[]>("results"))[1]!;
		assert.match(text, /wider hook/);
		assert.doesNotMatch(text, /design a hook/);
	});
});
