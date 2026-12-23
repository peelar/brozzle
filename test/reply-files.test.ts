// Pictures an answer shows by their place on the studio's disk. The studio, its CAD program and transcripts are real, the model is scripted.
import { signInOwner } from "./access.ts";
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatUpdate } from "../src/api.ts";

type Call = [name: string, args: object];
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

test(
	"an answer shows the pictures its designer took, and no other file",
	{ timeout: 60_000, skip: !hasCad && "solidcraft-cli is not installed" },
	async (t) => {
		// A space, as in the Mac app's "Application Support".
		const data = mkdtempSync(join(tmpdir(), "reply files-"));
		/** What the model does next: tool calls, then the answer as text. */
		let script: (Call | string)[] = [];
		const api = createServer(async (request, response) => {
			if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
			let body = "";
			for await (const part of request) body += part;
			const input = JSON.parse(body);
			if (!input.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
			const next = JSON.stringify(input.messages).includes("You name chats") ? "Frame" : script.shift()!;
			const delta =
				typeof next === "string"
					? { content: next }
					: { tool_calls: [{ index: 0, id: crypto.randomUUID(), type: "function", function: { name: next[0], arguments: JSON.stringify(next[1]) } }] };
			const chunk = { choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: typeof next === "string" ? "stop" : "tool_calls" }] };
			response.writeHead(200, { "Content-Type": "text/event-stream" }).end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
		});
		api.listen(0, "127.0.0.1");
		await once(api, "listening");
		const studio = fork(new URL("../src/server.ts", import.meta.url), [], {
			env: {
				...process.env,
				HOST: "127.0.0.1",
				PORT: "0",
				DATA_DIR: data,
				BROZZLE_DESKTOP: "1",
				OPENAI_BASE_URL: `http://127.0.0.1:${(api.address() as { port: number }).port}/v1`,
				OPENAI_MODEL: "test-model",
			},
		});
		t.after(async () => {
			const exit = once(studio, "exit");
			studio.kill();
			await exit;
			api.closeAllConnections();
			api.close();
			rmSync(data, { recursive: true, force: true });
		});
		const origin = "http://127.0.0.1:" + (await once(studio, "message"))[0];
		const { cookie, workspace } = await signInOwner(studio, origin);
		const headers = { origin, cookie };
		assert.ok((await fetch(origin + "/api/token", { method: "POST", headers, body: JSON.stringify({ key: "test" }) })).ok);

		const folder = join(data, "workspaces", workspace);
		const front = join(folder, "draft", "front.png");
		const iso = join(folder, "draft", "iso.png");
		/** Every answer of a chat, as a page that opens it now gets them. */
		const answers = async (chat: string) => {
			const events = await fetch(`${origin}/api/events?chat=${chat}`, { headers });
			const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
			const texts: string[] = [];
			for (let text = ""; ;) {
				text += (await reader.read()).value;
				const blocks = text.split("\n\n");
				text = blocks.pop()!;
				for (const block of blocks) {
					if (!block.startsWith("event: chat\n")) continue;
					const update: ChatUpdate = JSON.parse(block.slice(block.indexOf("data: ") + 6));
					for (const entry of update.entries) if (entry.type === "assistant") for (const part of entry.parts) if (part.type === "text") texts.push(part.text);
					if (update.busy || script.length) continue;
					await reader.cancel();
					return texts;
				}
			}
		};
		const say = async (next: typeof script, chat?: string) => {
			script = next;
			const form = new FormData();
			form.set("id", crypto.randomUUID());
			form.set("text", "Go on");
			if (chat) form.set("chat", chat);
			const sent = await fetch(origin + "/api/messages", { method: "POST", headers, body: form });
			assert.equal(sent.status, 200);
			const id: string = (await sent.json()).chat;
			return { chat: id, answer: (await answers(id)).at(-1)! };
		};
		const picture = async (address: string | undefined) => {
			const response = await fetch(`${origin}/${address}`, { headers });
			assert.equal(response.headers.get("content-type"), "image/png");
			return Buffer.from(await response.arrayBuffer());
		};
		const design = (follow_up: boolean): Call => ["design", { task: "A frame", follow_up }];
		const box = (length: number): Call => ["call_command", { id: "solid.box", params: { length, width: 10, height: 5 } }];
		const shot = (view: string, path: string): Call => ["screenshot", { view, path }];

		const first = await say([
			design(false),
			["new_design", { name: "Frame" }],
			box(20),
			shot("front", front),
			shot("iso", iso),
			"Kept two pictures.",
			`A draft.\n\n![Front view](sandbox:${front})\n\n[Angled view](<sandbox:${iso}>), \`![code](sandbox:${front})\``,
		]);
		const [, frontUrl, isoUrl] =
			/^A draft\.\n\n!\[Front view\]\((api\/images\/\d+\/\d+)\)\n\n\[Angled view\]\((api\/images\/\d+\/\d+)\), `!\[code\]\(sandbox:.*\)`$/.exec(first.answer) ??
			assert.fail(first.answer);
		const before = readFileSync(front);
		assert.deepEqual(await picture(frontUrl), before);
		assert.deepEqual(await picture(isoUrl), readFileSync(iso));

		// The next design takes its picture under the same name and is saved. Each answer keeps the one it was written about.
		const second = await say(
			[
				design(true),
				box(60),
				shot("front", front),
				["save_version", { name: "Frame", kind: "one-off", note: "Wider." }],
				"Saved.",
				`Wider: ![Front view](${front.replaceAll(" ", "%20")})`,
			],
			first.chat,
		);
		const after = readFileSync(front);
		assert.notDeepEqual(after, before);
		rmSync(join(folder, "draft"), { recursive: true });
		const wider = /^Wider: !\[Front view\]\((.*)\)$/.exec(second.answer)?.[1];
		assert.deepEqual(await picture(wider), after);
		assert.ok((await answers(first.chat)).includes(first.answer));
		assert.deepEqual(await picture(frontUrl), before);

		// Another chat's picture, a secret and a file that never was stay on the disk, and the answer still reads as one.
		const other = await say([
			`![Front view](sandbox:${front}) and [the key](sandbox:${join(folder, "auth.json")}), ![](file:///etc/passwd). See [the docs](https://example.com/a).`,
		]);
		assert.equal(other.answer, "Front view (not available) and the key (not available), Picture (not available). See [the docs](https://example.com/a).");
	},
);
