import assert from "node:assert/strict";
import { fork, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { access, signInOwner } from "./access.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
test("one owner's devices, revocable keys, sessions and shared copies", { timeout: 60000, skip: !hasCad }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "access-"));
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, PORT: "0", BROZZLE_DESKTOP: "1", DATA_DIR: data, AGENT_MODEL: "" },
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
	// There are no passwords: only a pairing code signs a device in.
	for (const path of ["/access/signup", "/access/login", "/access/forgot"])
		assert.equal((await post(path, { email: "a@example.org", password: "x" })).status, 401);
	// The owner's laptop and phone, each paired once.
	const a = await signInOwner(server, origin);
	const b = await signInOwner(server, origin);
	assert.equal(a.workspace, b.workspace);
	assert.equal((await get("/api/designs")).status, 401);
	assert.equal((await post("/api/decisions", { job: "1", allow: true })).status, 401);
	assert.equal((await get("/api/memories")).status, 401);
	assert.equal((await post("/api/memories", { action: "add", text: "Prefer PLA" })).status, 401);
	const change = (body: object) => post("/api/memories", body, a.cookie);
	const saved = await (await change({ action: "add", text: "Prefer PLA" })).json();
	const memory = saved.memories[0].id;
	assert.deepEqual(await (await get("/api/memories", b.cookie)).json(), saved);
	assert.deepEqual(await (await get("/api/memories", a.cookie)).json(), saved);
	assert.equal((await change({ action: "edit", id: memory, text: "" })).status, 400);
	assert.deepEqual(await (await change({ action: "edit", id: memory, text: "Prefer PETG" })).json(), {
		enabled: true,
		memories: [{ id: memory, text: "Prefer PETG" }],
	});
	assert.deepEqual(await (await change({ action: "toggle", enabled: false })).json(), { enabled: false, memories: [{ id: memory, text: "Prefer PETG" }] });
	assert.deepEqual(await (await change({ action: "delete", id: memory })).json(), { enabled: false, memories: [] });
	// Refused before it has all arrived. The workspace answers while the gateway still writes to it, and the reason must survive that.
	for (let i = 0; i < 20; i++) {
		const refused = await post("/api/projects", { name: "x".repeat(3 * 1024 * 1024) }, a.cookie);
		assert.deepEqual([refused.status, await refused.json()], [413, { error: "Project upload too large." }]);
	}
	assert.equal((await get("/api/chat-model")).status, 401);
	const chatSettings = async (cookie: string) => (await get("/api/chat-model", cookie)).json();
	const defaults = await chatSettings(a.cookie);
	assert.deepEqual(defaults.chat, { provider: "chatgpt", model: "gpt-6.3-astra", effort: "medium" });
	assert.equal(defaults.fallback, null);
	assert.deepEqual(defaults.builtIn, defaults.chat);
	assert.deepEqual(defaults.providers, [{ id: "chatgpt", name: "ChatGPT", supports: { fallback: true, watching: true, webSearch: true } }]);
	assert.ok(defaults.models.some(({ id }: { id: string }) => id === defaults.chat.model));
	const choose = (change: object) => post("/api/chat-model", change, a.cookie);
	assert.deepEqual((await (await choose({ chat: { model: "gpt-6.1-terra", effort: "off" } })).json()).chat, {
		provider: "chatgpt",
		model: "gpt-6.1-terra",
		effort: "off",
	});
	// A model without "none" can't run at it: the saved effort moves to the next one it takes.
	assert.deepEqual((await (await choose({ chat: { model: "gpt-6.2-sol" } })).json()).chat, { provider: "chatgpt", model: "gpt-6.2-sol", effort: "low" });
	assert.equal((await choose({ chat: { model: "unknown" } })).status, 400);
	assert.equal((await choose({ chat: { effort: "loud" } })).status, 400);
	const both = await (
		await choose({
			chat: { model: "gpt-6.1-terra" },
			fallback: { provider: "chatgpt", model: "gpt-6-sol", effort: "medium" },
		})
	).json();
	assert.deepEqual(
		[both.chat, both.fallback],
		[
			{ provider: "chatgpt", model: "gpt-6.1-terra", effort: "off" },
			{ provider: "chatgpt", model: "gpt-6-sol", effort: "medium" },
		],
	);
	assert.deepEqual((await chatSettings(b.cookie)).chat, both.chat);
	assert.deepEqual((await chatSettings(b.cookie)).fallback, both.fallback);
	assert.deepEqual(await (await choose({ chat: { model: "", effort: "" }, fallback: null })).json(), defaults);
	const source = JSON.parse(readFileSync(new URL("../web/verify/fixtures/plate.json", import.meta.url), "utf8"));
	const save = { name: "Private part", kind: "one-off", design: null, base: null, source, request: crypto.randomUUID(), note: "private note" };
	const made = await post("/api/designs", save, a.cookie);
	assert.equal(made.status, 200, await made.clone().text());
	const version = await made.json();
	const designs = await (await get("/api/designs", a.cookie)).json();
	assert.equal(designs.length, 1);
	assert.deepEqual(await (await get("/api/designs", b.cookie)).json(), designs);
	const download = "/" + designs[0].versions[0].source;
	assert.ok((await get(download, a.cookie)).ok);
	assert.ok((await get(download, b.cookie)).ok);
	assert.equal((await get(download)).status, 401);
	const { id } = await (await post("/links", version, a.cookie)).json();
	assert.ok(id);
	const shared = await (await get("/shared/" + id + "/source.json")).json();
	assert.equal(shared.note, "");
	assert.equal(shared.name, save.name);
	assert.ok(shared.design.features.length);
	assert.ok((await post("/api/designs", { ...save, source: shared.design }, b.cookie)).ok);

	// What a design imported is in the shared file too, so a copy of it has the same shape.
	for (const name of ["block.stl", "block.step"]) {
		const base64 = readFileSync(new URL(`../web/verify/fixtures/${name}`, import.meta.url)).toString("base64");
		const opened = await (await post("/api/cad", { file: { name, base64 }, parameters: {} }, a.cookie)).json();
		const kept = await (await post("/api/designs", { ...save, source: opened.source, request: crypto.randomUUID() }, a.cookie)).json();
		const link = (await (await post("/links", kept, a.cookie)).json()).id;
		const { design } = await (await get(`/shared/${link}/source.json`)).json();
		const copy = await post("/api/designs", { ...save, source: design, request: crypto.randomUUID() }, a.cookie);
		assert.equal(copy.status, 200, await copy.clone().text());
		const { design: id } = await copy.json();
		const all = await (await get("/api/designs", a.cookie)).json();
		const sizeOf = (design: string) => all.find((d: { id: string }) => d.id === design).versions[0].size;
		assert.deepEqual(sizeOf(id), sizeOf(kept.design), name);
		for (const design of [id, kept.design]) await post("/api/designs/delete", { design }, a.cookie);
		await post("/links", { revoke: link }, a.cookie);
	}
	await post("/links", { revoke: id }, a.cookie);
	assert.equal((await get("/shared/" + id)).status, 404);
	// A design link follows the design: versions saved later show too, and nothing of other designs.
	const whole = (await (await post("/links", { design: version.design, days: 0 }, a.cookie)).json()).id;
	const second = await (await post("/api/designs", { ...save, design: version.design, base: version.version, request: crypto.randomUUID() }, a.cookie)).json();
	const page = await (await get("/shared/" + whole)).json();
	assert.deepEqual([page.kind, page.name, page.versions.map((v: { number: number }) => v.number)], ["design", save.name, [second.version, 1]]);
	assert.ok(!JSON.stringify(page).includes("private note"));
	assert.ok((await get(`/shared/${whole}/${version.design}/1/source.json`)).ok);
	assert.ok((await get(`/shared/${whole}/${version.design}/${second.version}/model.stl`)).ok);
	assert.equal((await get(`/shared/${whole}/other/1/source.json`)).status, 404);
	assert.equal((await get(`/shared/${whole}/source.json`)).status, 404);
	// A project link shows its pinned versions and parts, and no chats, requirements or costs.
	const part = { id: "screws", name: "M3 screws", variant: "8 mm", quantity: 4, owned: true, source: "", url: "https://example.com/screws", cost: "3 EUR" };
	const pinned = {
		id: "",
		revision: 0,
		name: "Desk set",
		chats: [],
		designs: [{ design: version.design, version: 1, requirement: "secret requirement" }],
		parts: [part],
	};
	const project = await (await post("/api/projects", pinned, a.cookie)).json();
	const shown = (await (await post("/links", { project: project.id }, a.cookie)).json()).id;
	const view = await (await get("/shared/" + shown)).json();
	assert.deepEqual(view, {
		kind: "project",
		name: "Desk set",
		designs: [{ design: version.design, version: 1, name: save.name, size: page.versions[1].size }],
		parts: [{ name: "M3 screws", variant: "8 mm", quantity: 4, url: "https://example.com/screws" }],
	});
	assert.ok((await get(`/shared/${shown}/${version.design}/1/iso.png`)).ok);
	assert.equal((await get(`/shared/${shown}/${version.design}/${second.version}/iso.png`)).status, 404);
	const links = await (await get("/links", a.cookie)).json();
	assert.deepEqual(
		links.map((l: { kind: string }) => l.kind),
		["project", "design"],
	);
	await post("/links", { revoke: whole }, a.cookie);
	await post("/links", { revoke: shown }, a.cookie);
	assert.equal((await get("/shared/" + whole)).status, 404);
	assert.equal((await get("/shared/" + shown)).status, 404);
	const key = await (await post("/access/key", { name: "Test" }, a.cookie)).json();
	assert.ok(key.key);
	const list = execFileSync(process.execPath, ["scripts/workspace-connect.ts", "list"], {
		env: { ...process.env, DATA_DIR: data },
		encoding: "utf8",
	});
	assert.ok(!list.includes(key.key));
	const headers = { authorization: "Bearer " + key.key, origin, accept: "application/json, text/event-stream", "content-type": "application/json" };
	const tools = () => fetch(origin + "/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }) });
	assert.equal((await tools()).status, 200);
	// The settings page shares /mcp with the endpoint: a client's stream request is refused, a browser signs in and comes back to the page.
	assert.equal((await fetch(origin + "/mcp", { headers: { authorization: headers.authorization, accept: "text/event-stream" } })).status, 405);
	assert.equal((await fetch(origin + "/mcp", { headers: { accept: "text/event-stream" } })).status, 405);
	const browser = await fetch(origin + "/mcp", { redirect: "manual" });
	assert.deepEqual([browser.status, browser.headers.get("location")], [302, "/login?next=%2Fmcp"]);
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
});
