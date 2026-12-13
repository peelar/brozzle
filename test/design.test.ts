// The design helper, with a scripted model. Opening the studio needs a Bambuddy and the CAD program.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createStudio, until } from "./driver.ts";

const BAMBUDDY = process.env.TEST_BAMBUDDY_URL;
type Result = { text: string; isError: boolean };

describe("a design is made by a helper of the agent", { skip: !BAMBUDDY && "TEST_BAMBUDDY_URL is not set" }, () => {
	let studio: ReturnType<typeof createStudio>;
	const open = () => studio.open({ BAMBUDDY_URL: BAMBUDDY! });
	const isWorking = async () => (await studio.ask<number>("working")) > 0;

	beforeEach(async () => {
		studio = createStudio();
		await open();
	});
	afterEach(() => studio.kill());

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
