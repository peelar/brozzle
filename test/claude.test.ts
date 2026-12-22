import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentChoices } from "../src/api.ts";
import { access, signInOwner } from "./access.ts";
import { createPrinter } from "./printer.ts";
import { hasSlicer } from "../src/profiles.ts";

test("Claude setup checks the studio and connects only after its CLI confirms sign-in", { timeout: 30_000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "claude-setup-"));
	const bin = join(data, ".local/bin");
	const cli = join(bin, "claude");
	mkdirSync(bin, { recursive: true });
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, HOME: data, DATA_DIR: data, BROZZLE_DESKTOP: "1", PORT: "0", PATH: "/usr/bin:/bin" },
	});
	t.after(async () => {
		const closed = once(server, "exit");
		server.kill();
		await closed;
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie } = await signInOwner(server, origin);
	const post = (body: object, session = cookie) => access(origin, "/api/claude-code", body, session);
	const step = async (action: string, session = cookie) => {
		const response = await post({ action }, session);
		assert.match(response.headers.get("cache-control") ?? "", /no-store/);
		const result = await response.json();
		assert.ok(response.ok, JSON.stringify(result));
		return result;
	};
	assert.equal((await post({ action: "install" }, "")).status, 401);
	assert.equal((await step("check")).step, "missing");
	assert.equal(existsSync(cli), false);
	symlinkSync(join(bin, "removed"), cli);
	assert.equal((await step("check")).step, "manual");
	rmSync(cli);

	writeFileSync(
		cli,
		`#!${process.execPath}
import { existsSync, writeFileSync } from 'node:fs';
const file = process.env.HOME + '/signed-in';
const args = process.argv.slice(2).join(' ');
if (args === '--version') process.exit(0);
if (args === 'auth status --json') {
  const loggedIn = existsSync(file);
  console.log(JSON.stringify({loggedIn}));
  process.exit(loggedIn ? 0 : 1);
}
if (args !== 'auth login') process.exit(2);
process.stdin.setEncoding('utf8');
for await (const line of process.stdin) {
  if (line.trim() === 'test-code') writeFileSync(file, 'test');
  process.exit(0);
}
`,
		{ mode: 0o700 },
	);
	assert.deepEqual(await step("install"), { step: "sign-in" }, "install must reuse the CLI that appeared after checking");
	for (const action of ["login", "finish", "use-code", "check"]) {
		const response = await post(action === "login" ? { action } : { action, code: "test-code" });
		assert.equal(response.status, 400);
		assert.match((await response.json()).error, /Sign in directly in the studio terminal/);
	}
	assert.deepEqual(await step("check"), { step: "sign-in" });
	const terminal = spawnSync(cli, ["auth", "login"], { env: { HOME: data }, input: "test-code\n", timeout: 5000 });
	assert.equal(terminal.status, 0);
	assert.deepEqual(await step("check"), { step: "connected" });
	const remaining = await signInOwner(server, origin);
	assert.equal((await access(origin, "/access/logout", {}, cookie)).status, 200);
	const settings = async (): Promise<AgentChoices> => (await fetch(origin + "/api/chat-model", { headers: { cookie: remaining.cookie } })).json();
	const { chat, models } = await settings();
	assert.equal(chat.provider, "claude-code");
	assert.deepEqual(
		models.filter((model) => model.recommendation).map(({ provider, id, recommendation }) => [provider, id, recommendation?.caption]),
		[
			["claude-code", "sonnet", "For everyday designs"],
			["claude-code", "opus", "For complex designs"],
			["claude-code", "haiku", "For simple designs"],
		],
	);
	assert.equal((await step("check", remaining.cookie)).step, "connected", "signing out a device leaves the completed studio login in place");
	const opus = { provider: "claude-code", model: "opus", effort: "high" };
	assert.ok((await access(origin, "/api/chat-model", { chat: opus }, remaining.cookie)).ok);
	assert.ok((await access(origin, "/api/disconnect", { provider: "claude-code" }, remaining.cookie)).ok);
	assert.ok((await settings()).models.every(({ provider }) => provider !== "claude-code"));
	assert.ok((await access(origin, "/api/chat-model", { designer: { effort: "high" } }, remaining.cookie)).ok);
	assert.equal((await step("check", remaining.cookie)).step, "connected");
	assert.deepEqual((await settings()).chat, opus, "saving another role while Claude is disconnected must leave the saved choice alone");
});

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
test("Claude Code uses the selected chat's tools, history, design and approval card", { skip: !hasCad || !hasSlicer(), timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "claude-studio-"));
	const bin = join(data, ".local/bin");
	mkdirSync(bin, { recursive: true });
	const printer = await createPrinter("03000A000000003");
	const server = fork(new URL("../src/server.ts", import.meta.url), [], {
		env: { ...process.env, HOME: data, DATA_DIR: data, BROZZLE_DESKTOP: "1", PORT: "0", POLL_MS: "100" },
	});
	t.after(async () => {
		const closed = once(server, "exit");
		server.kill();
		await closed;
		await printer.close();
		rmSync(data, { recursive: true, force: true });
	});
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie, workspace } = await signInOwner(server, origin);
	const folder = join(data, "workspaces", workspace);
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
	const provider = "claude-code";
	const connect = () => access(origin, "/api/sign-in", { provider }, cookie);
	const settings = async () => (await fetch(origin + "/api/chat-model", { headers: { cookie } })).json();
	const cli = join(bin, "claude");
	writeFileSync(cli, `#!${process.execPath}\nconsole.log('{"loggedIn":false}')`, { mode: 0o700 });
	assert.equal((await connect()).ok, false);
	// Stand in for the CLI, not its transport: the studio must serve actual MCP requests.
	writeFileSync(
		cli,
		`#!${process.execPath}
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
const send = data => console.log(JSON.stringify(data));
if(args[0]==='--version') process.exit(0);
if(args[0]==='auth'){send({loggedIn:true});process.exit(0)}
const arg = flag => args[args.indexOf(flag)+1];
assert.equal(arg('--tools'),'');
assert.ok(args.includes('--strict-mcp-config'));
assert.equal(arg('--model'),'opus');
if(args.includes('--system-prompt')) {
 // Naming the chat: no tools, and nothing to approve.
 assert.match(arg('--system-prompt'),/You name chats/);
 assert.equal(arg('--effort'),'low');
 assert.deepEqual(JSON.parse(arg('--mcp-config')),{mcpServers:{}});
 assert.ok(!args.includes('--allowedTools'));
 let input='';for await(const chunk of process.stdin) input+=chunk;
 assert.match(input,/Make a block/);
 send({type:'result',subtype:'success',result:'Solid block'});
 process.exit(0);
}
assert.equal(arg('--effort'),'high');
const {url} = JSON.parse(arg('--mcp-config')).mcpServers.brozzle;
assert.ok(!args.join(' ').includes(process.env.BROZZLE_MCP_TOKEN));
let input='';for await(const chunk of process.stdin) input+=chunk;
const {content}=JSON.parse(input).message;
if(content.at(-1).text==='Make a block') {
 const call=async (method,params)=> (await fetch(url,{method:'POST',headers:{authorization:'Bearer '+process.env.BROZZLE_MCP_TOKEN, 'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json();
 const tools=(await call('tools/list',{})).result.tools.map(t=>t.name);
 assert.deepEqual(tools.sort(),['execute','request_print','search']);
 const code='await cad.newDesign("Block");await cad.command("solid.box",{length:23,width:16,height:5});const saved=await designs.save("Block","Initial");const [{trays}]=await printers.status();return await printers.prepare({file_id:saved.library_file_id,mode:"prototype",tray_id:trays[0].tray_id,filament_presets:[trays[0].preset]})';
 const {result}=await call('tools/call',{name:'execute',arguments:{request_id:crypto.randomUUID(),code}});
 if(result.isError) {send({type:'result',subtype:'success',result:result.content[0].text});process.exit(0)}
 send({type:'stream_event',event:{delta:{type:'text_delta',text:'Saved '}}});
 await new Promise(resolve=>setTimeout(resolve,400));
 send({type:'stream_event',event:{delta:{type:'text_delta',text:'the block.'}}});
 send({type:'result',subtype:'success',result:'Saved the block.'});
} else {
 assert.match(content[0].text,/Make a block.*Saved the block/);
 send({type:'result',subtype:'success',result:'Still here.'});
}`,
	);
	const signed = await connect();
	assert.ok(signed.ok, await signed.text());
	const choices = await settings();
	assert.equal(choices.chat.provider, provider);
	assert.equal(choices.designer.model, "");
	for (const role of ["designer", "fallback"])
		assert.equal((await access(origin, "/api/chat-model", { [role]: { provider, model: "sonnet" } }, cookie)).status, 400);
	async function say(text: string, fields: Record<string, string>) {
		const form = new FormData();
		for (const [key, value] of Object.entries({ id: crypto.randomUUID(), text, ...fields })) form.set(key, value);
		const response = await fetch(origin + "/api/messages", { method: "POST", headers: { origin, cookie }, body: form });
		assert.ok(response.ok);
		return (await response.json()).chat as string;
	}
	const chat = await say("Make a block", { provider, model: "opus", effort: "high" });
	async function events(until: string) {
		const stream = await fetch(origin + "/api/events?chat=" + chat, { headers: { cookie }, signal: AbortSignal.timeout(25000) });
		let text = "";
		for await (const part of stream.body!.pipeThrough(new TextDecoderStream())) {
			text += part;
			if (text.includes('"failure":') || text.includes('"error":')) assert.fail(text.slice(-1200));
			if (text.includes(until)) break;
		}
		return text;
	}
	const first = await events("Saved the block.");
	assert.match(await events('"title":"Solid block"'), /Solid block/);
	assert.match(first, /"draft":\[\{"type":"text","text":"Saved "/);
	assert.match(first, /"saved":\{"design":"block","version":1,"size":\[23,16,5\]/);
	assert.ok(first.includes(`"chat":"${chat}","queueItemId":`));
	assert.match(first, /awaiting_approval/);
	assert.ok((await fetch(origin + "/api/designs/block/v1/iso.png", { headers: { cookie } })).ok);
	await say("Remember?", { chat });
	assert.match(await events("Still here."), /Still here/);
	assert.ok((await access(origin, "/api/disconnect", { provider }, cookie)).ok);
	assert.notEqual((await settings()).chat.provider, provider);
});
