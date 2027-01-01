import { access, signInOwner } from "./access.ts";
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
test(
	"a token connects a printerless studio, survives restart, stays on the server, and runs with the model and effort chosen",
	{ timeout: 30000, skip: !hasCad && "solidcraft-cli is not installed" },
	async (t) => {
		const data = mkdtempSync(join(tmpdir(), "token-studio-"));
		const key = crypto.randomUUID();
		const replacement = crypto.randomUUID();
		const finished = Promise.withResolvers<void>();
		const answered = Promise.withResolvers<void>();
		const fellBack = Promise.withResolvers<void>();
		const referenced = Promise.withResolvers<string>();
		/** Which model and effort each request of the chat asked for. */
		const asked: { model: string; effort?: string }[] = [];
		const reviewed: { model: string; effort?: string }[] = [];
		const named: { model: string; reasoning_effort?: string; max_completion_tokens?: number }[] = [];
		const calls = [
			["new_design", { name: "Box" }],
			["call_command", { id: "solid.box", params: { length: 20, width: 20, height: 5 } }],
			["save_version", { name: "Box", kind: "one-off", note: "First version" }],
		] as const;
		let turn = 0;
		let exhaustPrimary = false;
		const api = createServer(async (request, response) => {
			if (![key, replacement].some((value) => request.headers.authorization === "Bearer " + value)) {
				response.writeHead(401).end(JSON.stringify({ error: request.headers.authorization }));
				return;
			}
			// A provider lists what it has, including models pi-ai doesn't know and models that don't chat.
			if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "test-model" }, { id: "gpt-5.6-sol" }, { id: "embed-small" }] }));
			let body = "";
			for await (const part of request) body += part;
			const input = JSON.parse(body);
			assert.equal(request.url, "/v1/chat/completions");
			if (!input.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
			if (exhaustPrimary && input.model === "gpt-5.6-sol") {
				response.writeHead(429, { "Content-Type": "application/json" });
				return response.end(JSON.stringify({ error: { message: "You exceeded your current quota (insufficient_quota)", type: "insufficient_quota" } }));
			}
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			if (input.messages[0]?.content?.startsWith?.("You independently review")) {
				reviewed.push({ model: input.model, effort: input.reasoning_effort });
				const content = JSON.stringify({ verdict: "match", finding: "" });
				const chunk = { choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }] };
				return response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
			}
			if (JSON.stringify(input.messages).includes("You name chats")) {
				// The chat's own model names it from the first message, with room to reason, and its Markdown never reaches the list.
				if (JSON.stringify(input.messages).includes("Design a box")) {
					assert.doesNotMatch(JSON.stringify(input.messages), /Saved\./);
					named.push(input);
				}
				const chunk = { choices: [{ index: 0, delta: { role: "assistant", content: '"**Box** for _screws_."' }, finish_reason: "stop" }] };
				return response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
			}
			asked.push({ model: input.model, effort: input.reasoning_effort });
			const call = calls[turn++];
			if (call) assert.ok(input.tools.some((tool: { function: { name: string } }) => tool.function.name === call[0]));
			const delta = call
				? {
						role: "assistant",
						tool_calls: [{ index: 0, id: "call_" + turn, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }],
					}
				: { role: "assistant", content: "Saved." };
			const chunk = { choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] };
			response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
			if (turn === 4) finished.resolve();
			if (turn === 5) answered.resolve();
			if (turn === 6) fellBack.resolve();
			if (turn === 7) referenced.resolve(JSON.stringify(input.messages));
		});
		api.listen(0, "127.0.0.1");
		await once(api, "listening");
		const address = api.address();
		assert.ok(address && typeof address !== "string");
		const start = async () => {
			const child = fork(new URL("../src/server.ts", import.meta.url), [], {
				env: {
					...process.env,
					HOST: "127.0.0.1",
					PORT: "0",
					DATA_DIR: data,
					BROZZLE_DESKTOP: "1",
					OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
					OPENAI_MODEL: "test-model",
				},
			});
			const [port] = await Promise.race([
				once(child, "message"),
				once(child, "exit").then(() => {
					throw new Error("Studio exited before listening");
				}),
			]);
			return { child, origin: "http://127.0.0.1:" + port };
		};
		t.after(() => {
			api.closeAllConnections();
			api.close();
			rmSync(data, { recursive: true, force: true });
		});
		let studio = await start();
		const { cookie, workspace } = await signInOwner(studio.child, studio.origin);
		t.after(async () => {
			if (studio.child.exitCode !== null) return;
			const exit = once(studio.child, "exit");
			studio.child.kill();
			await exit;
		});
		const browser = async (session = cookie, until = "event: connection") => {
			const events = await fetch(studio.origin + "/api/events", { headers: { cookie: session } });

			const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
			let text = "";
			while (!text.includes(until)) text += (await reader.read()).value;
			await reader.cancel();
			assert.ok(!text.includes(key) && !text.includes(replacement));
			return { cookie: session, text };
		};
		const connect = (cookie: string, key: string) =>
			fetch(studio.origin + "/api/token", {
				method: "POST",
				headers: { origin: studio.origin, cookie },
				body: JSON.stringify({ key }),
			});
		const first = await browser();
		const choice = await access(studio.origin, "/api/chat-model", { chat: { model: "gpt-6.1-terra" } }, cookie);
		assert.equal((await choice.json()).chat.model, "gpt-6.1-terra");
		assert.equal((await connect("", key)).status, 401);
		const refused = await connect(first.cookie, "rejected-value");
		assert.equal(refused.status, 400);
		assert.doesNotMatch(await refused.text(), /rejected-value/);
		assert.equal((await connect(first.cookie, key)).status, 200);
		assert.equal(statSync(join(data, "workspaces", workspace, "auth.json")).mode & 0o777, 0o600);
		const exit = once(studio.child, "exit");
		studio.child.kill();
		await exit;
		studio = await start();
		const second = await browser();
		assert.match(second.text, /"id":"openai-api"[^}]*"connected":true/);
		const settings = await (await fetch(studio.origin + "/api/chat-model", { headers: { cookie } })).json();
		assert.deepEqual(settings.providers, [{ id: "openai-api", name: "OpenAI compatible", supports: { fallback: true, watching: true, webSearch: false } }]);
		// The API key's own model first, then what its provider lists. Only a model pi-ai knows to reason has efforts.
		assert.deepEqual(
			settings.models.map(({ provider, id, efforts }: { provider: string; id: string; efforts: string[] }) => [provider, id, efforts.join(" ")]),
			[
				["openai-api", "test-model", "off"],
				["openai-api", "embed-small", "off"],
				["openai-api", "gpt-5.6-sol", "off low medium high xhigh max"],
			],
		);
		// ChatGPT's model isn't the API provider's, so chats fall back to the API provider's model.
		assert.deepEqual(settings.chat, { provider: "openai-api", model: "test-model", effort: "off" });
		const saved = await access(
			studio.origin,
			"/api/chat-model",
			{ chat: { model: "gpt-5.6-sol", effort: "max" }, fallback: { provider: "openai-api", model: "test-model" } },
			cookie,
		);
		const updated = await saved.json();
		assert.deepEqual(updated.chat, { provider: "openai-api", model: "gpt-5.6-sol", effort: "max" });
		assert.deepEqual(updated.fallback, { provider: "openai-api", model: "test-model", effort: "off" });
		const say = async (text: string, fields: Record<string, string>) => {
			const form = new FormData();
			form.set("id", crypto.randomUUID());
			form.set("text", text);
			for (const [name, value] of Object.entries(fields)) form.set(name, value);
			const response = await fetch(studio.origin + "/api/messages", { method: "POST", headers: { origin: studio.origin, cookie }, body: form });
			assert.equal(response.status, 200);
			return (await response.json()).chat as string;
		};
		// Picked in the message box of the new chat, before its first message.
		const chat = await say("Design a box", { model: "gpt-5.6-sol", effort: "high" });
		await finished.promise;
		assert.deepEqual(reviewed, [{ model: "gpt-5.6-sol", effort: "low" }]);
		assert.deepEqual(
			asked,
			Array.from({ length: 4 }, () => ({ model: "gpt-5.6-sol", effort: "high" })),
		);
		// Changed in the chat, it holds from the next message on.
		assert.ok((await access(studio.origin, "/api/chats/agent", { chat, effort: "low" }, cookie)).ok);
		assert.equal((await access(studio.origin, "/api/chats/agent", { chat, model: "gpt-6.1-terra" }, cookie)).status, 400);
		await say("Thanks", { chat });
		await answered.promise;
		assert.deepEqual(asked.at(-1), { model: "gpt-5.6-sol", effort: "low" });
		// When the primary model runs out of tokens, the request falls back to the configured fallback model.
		exhaustPrimary = true;
		await say("One more check", { chat });
		await fellBack.promise;
		assert.deepEqual(asked.at(-1), { model: "test-model", effort: undefined });
		await browser(cookie, '"title":"Box for screws"');
		assert.equal(named.length, 1);
		assert.equal(named[0]!.model, "gpt-5.6-sol");
		assert.equal(named[0]!.reasoning_effort, "low");
		assert.ok((named[0]!.max_completion_tokens ?? Infinity) > 1000);
		const [design] = await (await fetch(studio.origin + "/api/designs", { headers: { cookie } })).json();
		assert.equal(design.versions[0].libraryFileId, null);
		const stl = await fetch(studio.origin + "/" + design.versions[0].stl, { headers: { cookie } });
		assert.ok(stl.ok && (await stl.arrayBuffer()).byteLength > 84);

		// A fresh conversation has no other way to see this earlier exchange or the selected project.
		exhaustPrimary = false;
		const project = async (requirement: string) =>
			(
				await access(
					studio.origin,
					"/api/projects",
					{
						id: "",
						revision: 0,
						name: "Enclosure",
						parts: [],
						chats: [],
						designs: [{ design: design.id, version: 1, requirement }],
					},
					cookie,
				)
			).json();
		const selected = await project("Allow 0.4 mm");
		await project("Allow 0.9 mm");
		const send = (...keys: string[]) => {
			const form = new FormData();
			form.set("id", crypto.randomUUID());
			form.set("text", "Compare these");
			for (const key of keys) form.append("reference", key);
			return fetch(studio.origin + "/api/messages", { method: "POST", headers: { origin: studio.origin, cookie }, body: form });
		};
		for (const key of ["chat:999999", "chat:__proto__", `design:${design.id}:99`, "project:missing", "file:other"]) assert.equal((await send(key)).status, 400);
		assert.equal((await send(`chat:${chat}`, `design:${design.id}:1`, `project:${selected.id}`)).status, 200);
		const context = await referenced.promise;
		assert.match(context, /User: One more check/);
		assert.match(context, /First version/);
		assert.match(context, /Allow 0.4 mm/);
		assert.doesNotMatch(context, /Allow 0.9 mm/);

		assert.equal((await connect(first.cookie, replacement)).status, 200);
		assert.equal((await connect("", replacement)).status, 401);
		assert.ok((await access(studio.origin, "/api/disconnect", { provider: "openai-api" }, cookie)).ok);
		const disconnected = await browser();
		assert.match(disconnected.text, /"signedIn":false/);
		assert.match(disconnected.text, /"id":"openai-api"[^}]*"connected":false/);
	},
);
