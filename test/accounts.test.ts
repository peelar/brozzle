import assert from "node:assert/strict";
import { fork, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { access, invitation, register } from "./access.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
test("two private studios, revocable keys, sessions and shared copies", { timeout: 60000, skip: !hasCad }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "accounts-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, AGENT_MODEL: "", DESIGNER_MODEL: "", OPEN_REGISTRATION: "1" },
	});
	t.after(async () => {
		const exit = once(server, "exit");
		server.kill();
		await exit;
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const get = (path: string, cookie = "") => fetch(origin + path, { headers: { cookie } });
	const post = (path: string, body: object, cookie = "") => access(origin, path, body, cookie);
	assert.equal((await post("/access/signup", {})).status, 403);
	const a = await register(origin, invitation(data));
	const b = await register(origin, "");
	assert.notEqual(a.workspace, b.workspace);
	assert.equal((await get("/api/designs")).status, 401);
	assert.equal((await post("/api/decisions", { job: "1", allow: true })).status, 401);
	assert.equal((await get("/api/memories")).status, 401);
	assert.equal((await post("/api/memories", { action: "add", text: "Prefer PLA" })).status, 401);
	const change = (body: object) => post("/api/memories", body, a.cookie);
	const saved = await (await change({ action: "add", text: "Prefer PLA" })).json();
	const memory = saved.memories[0].id;
	assert.deepEqual(await (await get("/api/memories", b.cookie)).json(), { enabled: true, memories: [] });
	assert.equal((await post("/api/memories", { action: "delete", id: memory }, b.cookie)).status, 400);
	assert.deepEqual(await (await get("/api/memories", a.cookie)).json(), saved);
	assert.equal((await change({ action: "edit", id: memory, text: "" })).status, 400);
	assert.deepEqual(await (await change({ action: "edit", id: memory, text: "Prefer PETG" })).json(), { enabled: true, memories: [{ id: memory, text: "Prefer PETG" }] });
	assert.deepEqual(await (await change({ action: "toggle", enabled: false })).json(), { enabled: false, memories: [{ id: memory, text: "Prefer PETG" }] });
	assert.deepEqual(await (await change({ action: "delete", id: memory })).json(), { enabled: false, memories: [] });
	assert.equal((await get("/api/chat-model")).status, 401);
	const chatSettings = async (cookie: string) => (await get("/api/chat-model", cookie)).json();
	const defaults = await chatSettings(a.cookie);
	assert.equal(defaults.model, "gpt-6.2-sol");
	assert.equal(defaults.designerModel, "gpt-6.3-astra");
	assert.equal(defaults.defaultDesignerModel, defaults.designerModel);
	assert.equal(defaults.defaultModel, defaults.model);
	assert.equal(defaults.usingToken, false);
	assert.ok(defaults.models.some(({ id }: { id: string }) => id === defaults.model));
	const select = (model: unknown) => post("/api/chat-model", { model }, a.cookie);
	assert.equal((await (await select("gpt-6.1-terra")).json()).model, "gpt-6.1-terra");
	assert.equal((await select("unknown")).status, 400);
	assert.equal((await select(null)).status, 400);
	assert.equal((await chatSettings(a.cookie)).model, "gpt-6.1-terra");
	const both = await (await post("/api/chat-model", { model: "gpt-6.1-terra", designerModel: "gpt-6.2-sol" }, a.cookie)).json();
	assert.deepEqual([both.model, both.designerModel], ["gpt-6.1-terra", "gpt-6.2-sol"]);
	assert.equal((await post("/api/chat-model", { model: "", designerModel: "unknown" }, a.cookie)).status, 400);
	assert.equal((await chatSettings(a.cookie)).designerModel, "gpt-6.2-sol");
	assert.equal((await chatSettings(b.cookie)).designerModel, defaults.designerModel);
	assert.equal((await select("gpt-6.1-terra")).ok, true);
	assert.equal((await chatSettings(a.cookie)).designerModel, "gpt-6.2-sol");
	assert.deepEqual(await (await post("/api/chat-model", { model: "gpt-6.1-terra", designerModel: "" }, a.cookie)).json(), { ...defaults, model: "gpt-6.1-terra" });
	assert.deepEqual(await chatSettings(b.cookie), defaults);
	assert.deepEqual(await (await select("")).json(), defaults);
	const source = JSON.parse(readFileSync(new URL("../web/verify/fixtures/plate.json", import.meta.url), "utf8"));
	const save = { name: "Private part", kind: "one-off", design: null, base: null, source, request: crypto.randomUUID(), note: "private note" };
	const made = await post("/api/designs", save, a.cookie);
	assert.equal(made.status, 200, await made.clone().text());
	const version = await made.json();
	const designs = await (await get("/api/designs", a.cookie)).json();
	assert.equal(designs.length, 1);
	assert.deepEqual(await (await get("/api/designs", b.cookie)).json(), []);
	const download = "/" + designs[0].versions[0].source;
	assert.ok((await get(download, a.cookie)).ok);
	assert.ok(!(await get(download, b.cookie)).ok);
	assert.equal((await get(download)).status, 401);
	const { id } = await (await post("/links", version, a.cookie)).json();
	assert.ok(id);
	const shared = await (await get("/shared/" + id + "/source.json")).json();
	assert.equal(shared.note, "");
	assert.equal(shared.name, save.name);
	assert.ok(shared.design.features.length);
	assert.ok((await post("/api/designs", { ...save, source: shared.design }, b.cookie)).ok);
	await post("/links", { revoke: id }, b.cookie);
	assert.ok((await get("/shared/" + id)).ok);
	await post("/links", { revoke: id }, a.cookie);
	assert.equal((await get("/shared/" + id)).status, 404);
	const key = await (await post("/access/key", { name: "Test" }, a.cookie)).json();
	assert.ok(key.key);
	const list = execFileSync(process.execPath, ["scripts/workspace-connect.ts", a.credentials.email, "list"], {
		env: { ...process.env, DATA_DIR: data },
		encoding: "utf8",
	});
	assert.ok(!list.includes(key.key));
	const headers = { authorization: "Bearer " + key.key, origin, accept: "application/json, text/event-stream", "content-type": "application/json" };
	const tools = () => fetch(origin + "/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }) });
	assert.equal((await tools()).status, 200);
	// The settings page shares /mcp with the endpoint: a client's stream request is refused, a browser gets the page.
	assert.equal((await fetch(origin + "/mcp", { headers: { authorization: headers.authorization, accept: "text/event-stream" } })).status, 405);
	assert.equal((await fetch(origin + "/mcp", { headers: { accept: "text/event-stream" } })).status, 405);
	assert.match((await get("/mcp", a.cookie)).headers.get("content-type") ?? "", /text\/html/);
	for (const [name, args] of [
		["request_print", { queue_item_id: 1 }],
		["execute", { request_id: crypto.randomUUID(), code: "return await queue.status()" }],
	]) {
		const response = await fetch(origin + "/mcp", {
			method: "POST",
			headers,
			body: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 2, params: { name, arguments: args } }),
		});
		assert.equal((await response.json()).result.isError, true);
	}
	assert.equal((await fetch(origin + "/api/decisions", { method: "POST", headers, body: "{}" })).status, 403);
	const [item] = (await (await get("/settings", a.cookie)).json()).keys;
	assert.ok(item.lastRequest);
	assert.ok(!JSON.stringify(item).includes(key.key));
	await post("/access/remove-key", { id: item.id }, b.cookie);
	assert.equal((await tools()).status, 200);
	await post("/access/remove-key", { id: item.id }, a.cookie);
	assert.equal((await tools()).status, 401);
	const stream = await get("/api/events", a.cookie);
	const reader = stream.body!.getReader();
	await reader.read();
	await post("/access/logout", {}, a.cookie);
	while (!(await reader.read()).done) {
		/* drain the initial events */
	}
	assert.equal((await get("/api/designs", a.cookie)).status, 401);
	assert.equal((await get("/api/designs", b.cookie)).status, 200);
	const password = crypto.randomUUID();
	assert.ok((await post("/access/password", { current: b.credentials.password, password }, b.cookie)).ok);
	assert.equal((await get("/settings", b.cookie)).status, 401);
	const login = await post("/access/login", { email: b.credentials.email, password });
	assert.ok(login.ok);
	const code = execFileSync(process.execPath, ["scripts/access.ts", "recover", b.credentials.email], {
		env: { ...process.env, DATA_DIR: data },
		encoding: "utf8",
	}).trim();
	assert.ok((await post("/access/reset", { code, password: b.credentials.password })).ok);
	assert.equal((await get("/settings", login.headers.getSetCookie()[0]!.split(";")[0])).status, 401);
	assert.equal((await post("/access/reset", { code, password })).ok, false);
	assert.ok((await post("/access/login", b.credentials)).ok);
});
