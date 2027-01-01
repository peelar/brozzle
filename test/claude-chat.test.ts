// Studio chats that run Claude Code, with a scripted CLI. The studio, its transcript and its MCP tools are real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { type Conversation, LiveDoc, type TaskId } from "@earendil-works/pi-durable";
import { until } from "./driver.ts";

type Block = { type: "text"; text: string } | { type: "image"; source: { data: string } };
/** One run of the CLI: whether it had the studio's tools, what it was asked, and with which model and instructions. */
type Run = { tools: boolean; content: Block[]; model: string; prompt: string; offered?: string[]; api?: string };

const data = mkdtempSync(join(tmpdir(), "claude-chat-"));
const LOG = join(data, "runs.jsonl");
let studio: Awaited<ReturnType<typeof import("../src/agent.ts").openStudio>>;
let context: typeof import("../src/agent.ts").context;

const runs = () =>
	readFileSync(LOG, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Run);
const chatRuns = () => runs().filter(({ tools }) => tools);
const photosOf = ({ content }: Run) => content.flatMap((block) => (block.type === "image" ? [block.source.data] : []));

async function begin(chat: Conversation, text: string, images: string[] = []) {
	await studio.chats.send(chat, {
		type: "input",
		requestId: crypto.randomUUID(),
		content: [{ type: "text", text }, ...images.map((data) => ({ type: "image" as const, data, mimeType: "image/png" }))],
		entry: { kind: "studio.message", data: { text, files: [] } },
	});
}
async function say(chat: Conversation, text: string, images: string[] = []) {
	await begin(chat, text, images);
	await chat.waitForIdle(context);
	return answer(chat);
}
async function answer(chat: Conversation) {
	const message = (await chat.context(context)).entries.at(-1)?.model?.at(-1);
	assert.equal(message?.role, "assistant");
	assert.equal(message.errorMessage, undefined);
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** The question the chat waits on, as the page gets it. */
const card = (chat: Conversation) =>
	until("the card shows", async () => {
		const live = (await studio.harness.snapshot(LiveDoc, chat.id, context)) as { tools?: { name: string; details?: { task?: string } }[] } | undefined;
		return live?.tools?.find(({ details }) => details?.task) as { name: string; details: { task: TaskId } } | undefined;
	});
const called = async (chat: Conversation) =>
	(await chat.entries({}, 100, undefined, context)).items
		.filter(({ kind }) => kind === "studio.called")
		.map(({ data }) => data as { name: string; args: unknown; text: string });

before(async () => {
	process.env.DATA_DIR = process.env.HOME = data;
	process.env.SLEEP_MINUTE_MS = "1000";
	const bin = join(data, ".local/bin");
	mkdirSync(bin, { recursive: true });
	// "call <tool> <json>" calls a tool of the studio and answers with its result. Anything else is answered "Done."
	writeFileSync(
		join(bin, "claude"),
		`#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const send = (data) => console.log(JSON.stringify(data));
if (args[0] === '--version') process.exit(0);
if (args[0] === 'auth') { send({ loggedIn: true }); process.exit(0); }
let input = ''; for await (const chunk of process.stdin) input += chunk;
const { content } = JSON.parse(input).message;
const { brozzle } = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers;
const call = async (method, params) => (await (await fetch(brozzle.url, {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.BROZZLE_MCP_TOKEN, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})).json()).result;
const seen = content.at(-1).text?.includes('The race starts.') && {
  offered: (await call('tools/list', {})).tools.map(({ name }) => name),
  api: (await call('tools/call', { name: 'search', arguments: { query: 'api' } })).content[0].text,
};
appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ ...seen, tools: !!brozzle, content, model: args[args.indexOf('--model') + 1], prompt: args[args.indexOf('--append-system-prompt') + 1] }) + '\\n');
let result = !brozzle && args[args.indexOf('--system-prompt') + 1]?.startsWith('You independently review')
	? JSON.stringify({ verdict: 'match', finding: '' }) : 'Done.';
const [, name, params] = /^(?:\\[Studio event\\] The race starts\\. The brief:\\n)?call (\\w+) (.*)$/s.exec(content.at(-1).text ?? '') ?? [];
if (brozzle && name) {
  send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Calling. ' } } });
  const response = await fetch(brozzle.url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + process.env.BROZZLE_MCP_TOKEN, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(params) } }),
    // How long the CLI waits for a server without or with its own limit, twenty times faster.
    signal: AbortSignal.timeout(Math.max(60_000, brozzle.timeout ?? 0) / 20),
  });
  const answer = (await response.json()).result;
  if (/^ask_|^offer_race$/.test(name) && !answer.isError) await new Promise(() => setInterval(() => {}, 1000)); // The studio ends the turn.
  result = answer.content[0].text;
  send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: result } } });
}
send({ type: 'result', subtype: 'success', result });
`,
		{ mode: 0o700 },
	);
	const agent = await import("../src/agent.ts");
	context = agent.context;
	studio = await agent.openStudio();
	await studio.claude.setup.connect();
});
after(async () => {
	await studio.harness.close(context);
	rmSync(data, { recursive: true, force: true });
});

it("a chat longer than Claude's memory is summarized and goes on", async () => {
	const chat = await studio.chats.start("long", "Long", false);
	// About 40k tokens each, so the fourth passes the limit.
	const filler = "The bracket needs a wider flange and two more holes. ".repeat(3_000);
	for (let turn = 1; turn <= 5; turn++) assert.equal(await say(chat, `${turn} ${filler}`), "Done.");
	const summary = runs().find(({ tools, content }) => !tools && JSON.stringify(content).length > 100_000);
	assert.ok(summary, "Claude is asked for a summary, without the studio's tools");
	assert.ok(JSON.stringify(chatRuns().at(-1)).length < JSON.stringify(chatRuns().at(-2)).length, "the summary takes the place of the first messages");
});

it("Claude still sees the photos of earlier messages, the newest when there are many", async () => {
	const chat = await studio.chats.start("photos", "Photos", false);
	await say(chat, "Make a bracket like this", ["Zmlyc3Q="]);
	await say(chat, "40 mm wide, please");
	assert.deepEqual(photosOf(chatRuns().at(-1)!), ["Zmlyc3Q="]);
	const many = Array.from({ length: 22 }, (_, i) => Buffer.from(`photo ${i}`).toString("base64"));
	await say(chat, "And these", many);
	assert.deepEqual(photosOf(chatRuns().at(-1)!), ["Zmlyc3Q=", ...many]);
	await say(chat, "Which one is best?");
	const run = chatRuns().at(-1)!;
	assert.deepEqual(photosOf(run), many.slice(-20));
	assert.deepEqual(run.content.at(-1), { type: "text", text: "Which one is best?" });
});

it("a program may run for ten minutes, as in other chats", async (t) => {
	// Limits pass a hundred times faster: two minutes in 1.2 s, ten in 6 s.
	const timeout = AbortSignal.timeout.bind(AbortSignal);
	t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms / 100));
	const chat = await studio.chats.start("slow", "Slow", false);
	const start = Date.now();
	const code = "while (true) {}";
	assert.match(await say(chat, `call execute ${JSON.stringify({ request_id: crypto.randomUUID(), code })}`), /Program timed out/);
	assert.ok(Date.now() - start > 5_000, `stopped after ${(Date.now() - start) / 10} s`);
});

it("Claude asks on the same cards as other chats, and the answer starts its next turn", async () => {
	const { Drawing, Measurements } = await import("../src/asks.ts");
	const chat = await studio.chats.start("asks", "Asks", false);
	const form = { title: "Your drawer", fields: [{ object: "Drawer", label: "Inside width" }] };
	await begin(chat, `call ask_dimensions ${JSON.stringify(form)}`);
	const asked = await card(chat);
	assert.deepEqual({ ...asked.details, task: "" }, { ...form, task: "" });
	// Nothing keeps running while it waits, so another chat can use Claude and a restart loses nothing.
	const before = chatRuns().length;
	assert.equal(await studio.harness.signal(asked.details.task, Measurements, "fit", { skip: false, values: [301] }, context), "delivered");
	await chat.waitForIdle(context);
	assert.equal(await answer(chat), "Done.");
	const run = chatRuns()[before]!;
	assert.deepEqual(run.content.at(-1), { type: "text", text: `You asked ${JSON.stringify({ ask_dimensions: form })}. Drawer inside width 301 mm` });
	assert.match(JSON.stringify(run.content[0]), /Your drawer.*Go on with the request/, "the request it was for is in the history");

	// A drawing stays visible in later turns, as a photo does.
	mkdirSync(join(data, "designs/hook/v1"), { recursive: true });
	writeFileSync(join(data, "designs/hook/design.json"), JSON.stringify({ name: "Hook", kind: "one-off" }));
	const version = { number: 1, note: "", createdAt: new Date().toISOString(), size: [1, 1, 1], libraryFileId: null };
	writeFileSync(join(data, "designs/hook/v1/version.json"), JSON.stringify(version));
	await begin(chat, `call ask_markup ${JSON.stringify({ design: "hook", version: 1, request: "Draw where it is tight" })}`);
	const { details } = await card(chat);
	const drawing = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
	await studio.harness.signal(details.task, Drawing, "markup", { skip: false, data: drawing, mimeType: "image/png" }, context);
	await chat.waitForIdle(context);
	assert.equal(photosOf(chatRuns().at(-1)!).length, 1);
	await say(chat, "Try again");
	assert.equal(photosOf(chatRuns().at(-1)!).length, 1);

	assert.match(await say(chat, 'call ask_dimensions {"title":"Which?"}'), /Invalid argument/, "a question it got wrong comes straight back");
});

it("Claude offers next steps, and comes back to a chat by itself", async () => {
	const chat = await studio.chats.start("next", "Next", false);
	const replies = ["Slice the stand"];
	await say(chat, `call suggest_replies ${JSON.stringify({ replies })}`);
	assert.deepEqual(
		(await called(chat)).map(({ name, args }) => [name, args]),
		[["suggest_replies", { replies }]],
	);
	assert.match(await say(chat, 'call sleep {"note":"Look"}'), /Give one of minutes or at/);
	assert.equal((await called(chat)).length, 1, "a call that failed leaves nothing in the chat");

	await say(chat, 'call sleep {"minutes":1,"note":"Look at the brim"}');
	assert.equal(JSON.parse((await called(chat)).find(({ name }) => name === "sleep")!.text).note, "Look at the brim");
	const run = await until("Claude is woken", async () =>
		chatRuns().find(({ content }) => /Studio event.*Look at the brim/s.test(JSON.stringify(content.at(-1)))),
	);
	assert.match(JSON.stringify(run.content[0]), /Current request/);
	await chat.waitForIdle(context);

	assert.match(await say(chat, 'call notify_user {"title":"Brim lifts","body":"Look at it"}'), /No phone or browser has notifications on/);
	await say(chat, 'call sleep {"minutes":60,"note":"Later"}');
	assert.match(await say(chat, "call cancel_sleep {}"), /Cancelled/);
});

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
it("Claude offers a race, and its own models run in it with the tools to model only", { skip: !hasCad && "solidcraft-cli is not installed" }, async (t) => {
	const { RaceOffer, checkRacers } = await import("../src/race.ts");
	const { RacesDoc } = await import("../src/races.ts");
	const chat = await studio.chats.start("race", "Race", false);
	t.after(async () => (await import("../src/draft.ts")).closeDraft(chat.id));
	const code = `const denied = [];
await designs.open("base");
for (const call of [() => slicer.slice({}), () => printers.status(), () => designs.list(), () => designs.save("Base", "Over the one the person has")]) try { await call(); denied.push(""); } catch (error) { denied.push(error.message); }
return { denied, saved: await designs.save("Box", "A box", "one-off", { new_design: true }) };`;
	const base = `await cad.newDesign("Base"); await cad.command("solid.box", { length: 20, width: 20, height: 20 }); return designs.save("Base", "A box");`;
	await say(chat, `call execute ${JSON.stringify({ request_id: crypto.randomUUID(), code: base })}`);
	const brief = `call execute ${JSON.stringify({ request_id: crypto.randomUUID(), code })}`;
	const racers = ["opus", "sonnet"].map((model) => ({ model, why: "Strong at shapes" }));
	await begin(chat, `call offer_race ${JSON.stringify({ title: "Box", brief, racers, asked: true })}`);
	const { details } = await card(chat);
	const offered = (details as unknown as { racers: { provider: string; model: string }[] }).racers;
	assert.deepEqual(
		offered.map(({ provider }) => provider),
		["claude-code", "claude-code"],
	);
	const before = chatRuns().length;
	const chosen = checkRacers(offered.map(({ provider, model }) => ({ provider, model })));
	await studio.harness.signal(details.task, RaceOffer, "offer", { accept: true, racers: chosen }, context);
	const race = await until(
		"the race is over",
		async () => Object.values((await studio.harness.snapshot(RacesDoc, context))!.races).find(({ endedAt }) => endedAt),
		60,
	);
	for (const { state, saved, said } of race.racers) {
		assert.deepEqual([state, saved?.version, saved?.size], ["done", 1, [20, 20, 20]], said);
		const { denied } = JSON.parse(said!.slice(said!.indexOf("{")));
		assert.ok(denied.every(Boolean), denied.join("\n"));
		assert.match(denied[3], /In a race you save a design of your own/);
	}
	assert.equal(new Set(race.racers.map(({ saved }) => saved!.design)).size, 2);
	const raced = chatRuns()
		.slice(before)
		.filter(({ content }) => JSON.stringify(content.at(-1)).includes("The race starts."));
	assert.equal(new Set(raced.map(({ model }) => model)).size, 2, "each ran on its own model");
	for (const { prompt, offered, api } of raced) {
		assert.match(prompt, /You are one of several models/);
		assert.deepEqual(offered?.toSorted(), ["execute", "search"]);
		const methods = api!.split("\n").flatMap((line) => /^((?:cad|designs|slicer|printers|queue|projects|fits|remix)\.\w+)\(/.exec(line)?.[1] ?? []);
		assert.deepEqual(
			methods.filter((name) => !name.startsWith("cad.")),
			["designs.open", "designs.save"],
		);
	}
	const { listDesigns } = await import("../src/designs.ts");
	const designs = await listDesigns();
	assert.equal(designs.find(({ id }) => id === "base")!.versions.length, 1, "the person's own design stays as it was");
	for (const id of ["base", ...race.racers.map((racer) => racer.saved!.design)]) {
		const version = designs.find((design) => design.id === id)!.versions[0]!;
		assert.equal(version.verification?.checks.find((c) => c.kind === "visual")?.status, "pass");
	}
	const reviews = runs().filter((run) => !run.tools && photosOf(run).length === 6);
	assert.deepEqual(
		reviews
			.slice(-2)
			.map((run) => run.model)
			.sort(),
		["opus", "sonnet"],
	);
	for (const { content } of reviews.slice(-2)) assert.ok(content.some((b) => b.type === "text" && b.text.includes("offer_race")));
	await chat.waitForIdle(context);
	assert.ok(
		chatRuns().some(({ content }) => JSON.stringify(content.at(-1)).includes("is over.")),
		"the chat hears how it ended",
	);
});
