// A race between models, with scripted ones and the real CAD program. Needs solidcraft-cli.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { AgentModel, Chat, Design, Draft, Project, Race } from "../src/api.ts";
import { canSuggest, findModel, racersToName } from "../src/racers.ts";
import { createStudio, until } from "./driver.ts";

const model = (name: string, id = name.toLowerCase(), more: Partial<AgentModel> = {}): AgentModel => ({
	provider: "openrouter",
	providerName: "OpenRouter",
	id,
	name,
	efforts: ["off"],
	...more,
});

it("a name means the newest model of it, and the plain one of its kinds", () => {
	const models = [
		model("xAI: Grok 4.20", "x-ai/grok-4.20"),
		model("xAI: Grok 4.7 Fast", "x-ai/grok-4.7-fast"),
		model("xAI: Grok 4.7", "x-ai/grok-4.7"),
		model("Anthropic: Claude Fable 5", "anthropic/claude-fable-5"),
		model("Anthropic: Claude Fable 5.2", "anthropic/claude-fable-5.2"),
		model("OpenAI: GPT-6.3 Astra", "openai/gpt-6.3-astra", { recommendation: { rank: 0, caption: "" } }),
	];
	assert.equal(findModel(models, "grok")?.id, "x-ai/grok-4.7");
	assert.equal(findModel(models, "Fable")?.id, "anthropic/claude-fable-5.2");
	assert.equal(findModel(models, "claude fable 5")?.id, "anthropic/claude-fable-5");
	assert.equal(findModel(models, "x-ai/grok-4.20")?.id, "x-ai/grok-4.20");
	assert.equal(findModel(models, "grok 5"), undefined);
	assert.deepEqual(
		racersToName(models).map(({ id }) => id),
		["anthropic/claude-fable-5.2", "openai/gpt-6.3-astra", "x-ai/grok-4.7"],
	);
});

it("the agent offers a race by itself only between providers", () => {
	assert.equal(canSuggest([model("Claude Fable 5.2"), model("Grok 4.7")]), false);
	assert.equal(canSuggest([model("Claude Fable 5.2"), model("GPT-6.3 Astra", "gpt-6.3-astra", { provider: "chatgpt" })]), true);
});

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
type Card = { task: string; racers: { provider: string; model: string; name: string; why: string }[] };

describe("models race", { skip: !hasCad && "solidcraft-cli is not installed" }, () => {
	let studio: ReturnType<typeof createStudio>;
	const open = () => studio.open({ MODELS: "gpt-6-luna,gpt-6.2-sol" });
	beforeEach(async () => {
		studio = createStudio();
		await open();
	});
	afterEach(() => studio.kill());

	const offer = async (brief: string, asked = true) => {
		const racers = ["astra", "luna", "sol"].map((model) => ({ model, why: "Strong at shapes" }));
		await studio.ask("begin", { text: `use offer_race ${JSON.stringify({ title: "Box", brief, racers, asked })}` });
	};
	const card = () => until("the card shows", () => studio.ask<Card | undefined>("offered"));
	const race = async () => (await studio.ask<Race[]>("races"))[0]!;
	const start = async (brief: string) => {
		await offer(brief);
		const { task, racers } = await card();
		await studio.ask("race", { task, racers: racers.map(({ provider, model }) => ({ provider, model })) });
		return until("it runs", race);
	};
	const over = () => until("the race is over", async () => ((await race())?.endedAt ? race() : undefined), 60);

	it("is offered unasked only between providers, once, and after a design the person answered", async () => {
		await offer("A design box 20", false);
		await studio.ask("idle");
		assert.equal(await studio.ask("offered"), undefined);
		await studio.ask("connectAnother");
		// Nor before the person has seen a design and answered it.
		await offer("A design box 20", false);
		await studio.ask("idle");
		assert.equal(await studio.ask("offered"), undefined);
		await studio.ask("say", { text: "Please design box 20" });
		await studio.ask("idle");
		await offer("A design box 20", false);
		await studio.ask("race", { task: (await card()).task });
		await studio.ask("idle");
		// Once is enough, unless the user asks.
		await offer("A design box 20", false);
		await studio.ask("idle");
		assert.equal(await studio.ask("offered"), undefined);
		await offer("A design box 20");
		await card();
	});

	it("starts nothing before the person taps, and nothing when they say no", async () => {
		await offer("A design box 20");
		const { task, racers } = await card();
		assert.deepEqual(
			racers.map(({ model, why }) => [model, why]),
			["gpt-6.3-astra", "gpt-6-luna", "gpt-6.2-sol"].map((model) => [model, "Strong at shapes"]),
		);
		assert.deepEqual(await studio.ask("races"), []);
		await studio.ask("race", { task });
		await studio.ask("idle");
		assert.deepEqual(await studio.ask("races"), []);
	});

	it("every model makes a design of its own, and the chat goes on with the picked one", async () => {
		await studio.ask("say", { text: "A box for my desk" });
		await start("A design box 20");
		const { racers } = await over();
		for (const { state, saved, said, ranOn } of racers) assert.deepEqual([state, saved?.version, said, ranOn], ["done", 1, "Saved.", undefined]);
		const designs = await studio.ask<Design[]>("saved");
		const chat = await studio.ask<string>("chat");
		assert.equal(new Set(racers.map(({ saved }) => saved!.design)).size, 3);
		for (const { name, saved } of racers) {
			const design = designs.find(({ id }) => id === saved!.design)!;
			assert.equal(design.name, `Box (${name})`);
			assert.deepEqual([design.versions[0]!.author, design.versions[0]!.chat], [name, chat]);
		}
		// They stay out of the list of chats, and their designs are in the project of this one.
		assert.deepEqual(
			(await studio.ask<Chat[]>("chats")).map(({ id }) => id),
			[chat],
		);
		const projects = await studio.ask<Project[]>("projects");
		assert.deepEqual(
			projects.map(({ name, chats, designs }) => [name, chats, designs.length]),
			[["Box", [chat], 3]],
		);
		await studio.ask("idle");
		assert.deepEqual(await studio.ask("events"), ["The race is over. 3 designs are ready."]);
		assert.match((await studio.ask<string[]>("heard")).join(), /gpt-6-luna.*design_id/s);

		assert.equal(await studio.ask("pick", { pick: { race: (await race()).id, racer: 1 } }), null);
		await studio.ask("idle");
		assert.equal((await race()).picked, 1);
		assert.ok((await studio.ask<string[]>("events")).includes("Picked the design of gpt-6-luna."));
		assert.ok((await studio.ask<string[]>("heard")).some((text) => text.includes(racers[1]!.saved!.design) && text.includes("open_design")));
	});

	it("a racer can only model", async () => {
		const { racers } = await start("A design box 20");
		const tools = await studio.ask<string[]>("racerTools", { racer: Number(racers[0]!.chat) });
		for (const name of ["new_design", "open_design", "batch", "save_version"]) assert.ok(tools.includes(name), name);
		for (const name of ["execute", "ask_dimensions", "offer_race", "sleep", "notify_user", "request_print", "go_to_version", "list_designs"])
			assert.ok(!tools.includes(name), name);
		await over();
	});

	it("one that fails leaves the others, and says why", async () => {
		await start("A design box 20 except gpt-6-luna");
		const { racers } = await over();
		assert.deepEqual(
			racers.map(({ state }) => state),
			["done", "failed", "done"],
		);
		assert.equal(racers[1]!.error, "The model refused.");
		assert.match((await studio.ask("pick", { pick: { race: (await race()).id, racer: 1 } })) as string, /isn’t saved/);
	});

	it("stops, and keeps what was saved", async () => {
		const { id } = await start("Please design a hook");
		await studio.ask("stopRace", { race: id });
		const { racers } = await over();
		assert.deepEqual(
			racers.map(({ state }) => state),
			["stopped", "stopped", "stopped"],
		);
	});

	it("goes on when the person stops the chat's own answer", async () => {
		await start("A design box 20");
		await studio.ask("stop");
		const { racers } = await over();
		assert.deepEqual(
			racers.map(({ state }) => state),
			["done", "done", "done"],
		);
	});

	it("goes on after a crash, with one design for each model", async () => {
		await start("A design box 20");
		await until("one designs", async () => {
			const { racers } = await race();
			return (await Promise.all(racers.map(({ chat }) => studio.ask<Draft | null>("draftOf", { of: chat })))).some(Boolean);
		});
		await studio.kill();
		await open();
		const { racers } = await over();
		assert.deepEqual(
			racers.map(({ state }) => state),
			["done", "done", "done"],
		);
		assert.equal((await studio.ask<Race[]>("races")).length, 1);
		await studio.ask("idle");
		assert.equal((await studio.ask<string[]>("events")).length, 1);
	});
});
