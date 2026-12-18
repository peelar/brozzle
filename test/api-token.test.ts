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
	"a token connects a printerless studio, survives restart and stays on the server",
	{ timeout: 30000, skip: !hasCad && "solidcraft-cli is not installed" },
	async (t) => {
		const data = mkdtempSync(join(tmpdir(), "token-studio-"));
		const key = crypto.randomUUID();
		const replacement = crypto.randomUUID();
		const finished = Promise.withResolvers<void>();
		const calls = [
			["design", { task: "Make a small box", follow_up: false }],
			["new_design", { name: "Box" }],
			["call_command", { id: "solid.box", params: { length: 20, width: 20, height: 5 } }],
			["save_version", { name: "Box", kind: "one-off", note: "First version" }],
		] as const;
		let turn = 0;
		const api = createServer(async (request, response) => {
			let body = "";
			for await (const part of request) body += part;
			const input = JSON.parse(body);
			assert.equal(request.url, "/v1/chat/completions");
			assert.equal(input.model, "test-model");
			if (![key, replacement].some((value) => request.headers.authorization === "Bearer " + value)) {
				response.writeHead(401).end(JSON.stringify({ error: request.headers.authorization }));
				return;
			}
			if (!input.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			if (JSON.stringify(input.messages).includes("Name this chat")) {
				// It names the chat from both sides of the first exchange, and its Markdown never reaches the list.
				assert.match(JSON.stringify(input.messages), /Design a box.*Saved\./);
				const chunk = { choices: [{ index: 0, delta: { role: "assistant", content: '"**Box** for _screws_."' }, finish_reason: "stop" }] };
				return response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
			}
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
			if (turn === 6) finished.resolve();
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
					BAMBUDDY_KEY: "",
					BAMBUDDY_APPROVER_KEY: "",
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
		const choice = await access(studio.origin, "/api/chat-model", { model: "gpt-6.1-terra" }, cookie);
		assert.equal((await choice.json()).model, "gpt-6.1-terra");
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
		assert.match(second.text, /"usingToken":true/);
		const settings = await (await fetch(studio.origin + "/api/chat-model", { headers: { cookie } })).json();
		assert.equal(settings.usingToken, true);
		assert.equal(settings.apiModel, "test-model");
		assert.equal(settings.model, "gpt-6.1-terra");
		const form = new FormData();
		form.set("id", crypto.randomUUID());
		form.set("text", "Design a box");
		const response = await fetch(studio.origin + "/api/messages", { method: "POST", headers: { origin: studio.origin, cookie }, body: form });
		assert.equal(response.status, 200);
		await finished.promise;
		await browser(cookie, '"title":"Box for screws"');
		const [design] = await (await fetch(studio.origin + "/api/designs", { headers: { cookie } })).json();
		assert.equal(design.versions[0].libraryFileId, null);
		const stl = await fetch(studio.origin + "/" + design.versions[0].stl, { headers: { cookie } });
		assert.ok(stl.ok && (await stl.arrayBuffer()).byteLength > 84);

		assert.equal((await connect(first.cookie, replacement)).status, 200);
		assert.equal((await connect("", replacement)).status, 401);
		assert.ok((await access(studio.origin, "/api/disconnect", {}, cookie)).ok);
		const disconnected = await browser();
		assert.match(disconnected.text, /"signedIn":false/);
		assert.doesNotMatch(disconnected.text, /"usingToken":true/);
	},
);
