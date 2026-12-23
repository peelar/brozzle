// Studio chats that run Claude Code, with a scripted CLI. The studio, its transcript and its MCP tools are real.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import type { Conversation } from "@earendil-works/pi-durable";

type Block = { type: "text"; text: string } | { type: "image"; source: { data: string } };
/** One run of the CLI: whether it had the studio's tools, and what it was asked. */
type Run = { tools: boolean; content: Block[] };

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

async function say(chat: Conversation, text: string, images: string[] = []) {
	await studio.chats.send(chat, {
		type: "input",
		requestId: crypto.randomUUID(),
		content: [{ type: "text", text }, ...images.map((data) => ({ type: "image" as const, data, mimeType: "image/png" }))],
		entry: { kind: "studio.message", data: { text, files: [] } },
	});
	await chat.waitForIdle(context);
	return answer(chat);
}
async function answer(chat: Conversation) {
	const message = (await chat.context(context)).entries.at(-1)?.model?.at(-1);
	assert.equal(message?.role, "assistant");
	assert.equal(message.errorMessage, undefined);
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

before(async () => {
	process.env.DATA_DIR = process.env.HOME = data;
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
appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ tools: !!brozzle, content }) + '\\n');
let result = 'Done.';
const [, name, params] = /^call (\\w+) (.*)$/s.exec(content.at(-1).text ?? '') ?? [];
if (brozzle && name) {
  send({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Calling. ' } } });
  const response = await fetch(brozzle.url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + process.env.BROZZLE_MCP_TOKEN, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(params) } }),
    // How long the CLI waits for a server without or with its own limit, twenty times faster.
    signal: AbortSignal.timeout(Math.max(60_000, brozzle.timeout ?? 0) / 20),
  });
  result = (await response.json()).result.content[0].text;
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
