import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentChoices, ProviderStatus } from "../src/api.ts";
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
	const step = async (action: string, more: object = {}, session = cookie) => {
		const response = await post({ action, ...more }, session);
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

	// Behaves as Claude Code 2.1.352 does: one login takes a code or its own callback, and only a whole code ends it.
	writeFileSync(
		cli,
		`#!${process.execPath}
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
if (process.platform === 'darwin' && !process.env.USER) process.exit(1);
const file = process.env.HOME + '/signed-in';
const args = process.argv.slice(2).join(' ');
if (args === '--version') process.exit(0);
if (args === 'auth status --json') {
  const loggedIn = existsSync(file);
  console.log(JSON.stringify({loggedIn}));
  process.exit(loggedIn ? 0 : 1);
}
if (args.startsWith('--print')) {
  const [opus, sonnet] = existsSync(process.env.HOME + '/updated') ? ['claude-opus-5-6', 'claude-sonnet-6'] : ['claude-opus-5-5', undefined];
  const models = [{ value: 'opus', resolvedModel: opus }, { value: 'sonnet', resolvedModel: sonnet }, { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001' }, ...(sonnet ? ['claude-fable-5-2', 'claude-fable-5-1'].map((value) => ({ value, resolvedModel: value })) : [])];
  for await (const line of process.stdin) if (JSON.parse(line).request.subtype === 'initialize') console.log(JSON.stringify({ type: 'control_response', response: { response: { models } } }));
  process.exit(0);
}
const method = /^auth login --(claudeai|console|sso)$/.exec(args)?.[1];
if (!method) process.exit(2);
appendFileSync(process.env.HOME + '/logins', process.pid + '\\n');
const { BROWSER } = process.env;
if (BROWSER !== 'true') execFileSync(BROWSER, ['https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A57123%2Fcallback']);
console.log('If the browser didn\\'t open, visit:\\nhttps://claude.ai/oauth/authorize?' + method + process.pid);
process.stdout.write('Paste code here if prompted > ');
setInterval(() => { if (existsSync(process.env.HOME + '/callback')) { writeFileSync(file, ''); process.exit(0); } }, 50);
process.stdin.setEncoding('utf8');
for await (const line of process.stdin) {
  if (!line.includes('#')) { console.error("That doesn't look like the full code."); continue; }
  if (line.trim() === 'saves#nothing') process.exit(0);
  if (line.trim() !== 'test#code') { console.error("Couldn't log in"); process.exit(1); }
  writeFileSync(file, '');
  process.exit(0);
}
`,
		{ mode: 0o700 },
	);
	const alive = () =>
		readFileSync(join(data, "logins"), "utf8")
			.trim()
			.split("\n")
			.filter((pid) => {
				try {
					return process.kill(Number(pid), 0);
				} catch {
					return false;
				}
			}).length;
	const row = async (session = cookie): Promise<ProviderStatus> => {
		const events = await fetch(origin + "/api/events", { headers: { cookie: session } });
		let text = "";
		for await (const part of events.body!.pipeThrough(new TextDecoderStream())) {
			text += part;
			const found = /event: account\ndata: (.*)\n\n/.exec(text);
			if (found) return JSON.parse(found[1]).providers.find(({ id }: ProviderStatus) => id === "claude-code");
		}
		throw new Error("no account event");
	};
	assert.deepEqual(await step("install"), { step: "sign-in" }, "install must reuse the CLI that appeared after checking");
	assert.equal((await post({ action: "login", method: "--help" })).status, 400);

	const link = await step("login");
	assert.equal(link.step, "open");
	assert.match(link.url, /^https:\/\/claude\.ai\/oauth\/authorize\?claudeai/);
	assert.match(link.here, /localhost%3A57123/, "a browser on the studio's computer needs no code");
	assert.deepEqual(await step("check"), link, "coming back to the page finds the same sign-in");
	assert.deepEqual(await step("login"), link);
	assert.equal((await row()).link, link.url);

	const other = await signInOwner(server, origin);
	assert.equal((await row(other.cookie)).link, undefined, "another device never sees the link");
	assert.match((await step("check", {}, other.cookie)).error, /Another device/);
	assert.equal((await step("finish", { id: link.id, code: "test#code" }, other.cookie)).step, "sign-in");
	assert.deepEqual(await step("status", { id: link.id }), link);

	const partial = await step("finish", { id: link.id, code: "test" });
	assert.equal(partial.id, link.id, "part of a code keeps the sign-in");
	assert.match(partial.error, /whole code/);
	const refused = await step("finish", { id: link.id, code: "old#code" });
	assert.equal(refused.step, "sign-in");
	assert.match(refused.error, /didn’t accept/);
	const second = await step("login", { method: "console" });
	assert.match(second.url, /\?console/);
	assert.equal((await step("finish", { id: second.id, code: "saves#nothing" })).step, "sign-in", "exit zero alone does not connect an account");
	assert.deepEqual(await step("cancel", { id: (await step("login")).id }), { step: "sign-in" });
	assert.equal(alive(), 0);

	// Another device takes over, and removing that device ends what it started.
	const mine = await step("login");
	const theirs = await step("login", {}, other.cookie);
	assert.match((await step("status", { id: mine.id })).error, /ended/);
	assert.equal(alive(), 1);
	assert.equal((await post({ session: "x" })).status, 400);
	assert.equal((await access(origin, "/api/session-ended", { session: "x" }, cookie)).status, 400);
	assert.equal((await access(origin, "/access/logout", {}, other.cookie)).status, 200);
	assert.equal(alive(), 0, "signing out a device ends its unfinished sign-in");
	assert.notEqual(theirs.id, mine.id);

	const last = await step("login");
	assert.equal((await step("finish", { id: last.id, code: " test#code\n" })).step, "connected");
	assert.equal((await row()).connected, true);
	assert.equal((await row()).link, undefined);
	assert.deepEqual(await step("login"), { step: "connected" }, "a valid login needs no other");

	// Claude returning to the studio's own computer finishes without a code.
	rmSync(join(data, "signed-in"));
	const here = await step("login");
	writeFileSync(join(data, "callback"), "");
	for (let tries = 0; tries < 50 && (await step("status", { id: here.id })).step === "open"; tries++) await delay(100);
	assert.deepEqual(await step("status", { id: here.id }), { step: "connected" });
	assert.equal(alive(), 0);

	const remaining = await signInOwner(server, origin);
	assert.equal((await access(origin, "/access/logout", {}, cookie)).status, 200);
	const settings = async (): Promise<AgentChoices> => (await fetch(origin + "/api/chat-model", { headers: { cookie: remaining.cookie } })).json();
	const { chat, models } = await settings();
	assert.equal(chat.provider, "claude-code");
	assert.deepEqual(
		models.filter((model) => model.recommendation).map(({ provider, id, recommendation }) => [provider, id, recommendation?.caption]),
		[
			["claude-code", "opus", "For complex designs"],
			["claude-code", "sonnet", "For everyday designs"],
			["claude-code", "haiku", "For simple designs"],
		],
	);
	const names = async () => (await settings()).models.filter(({ provider }) => provider === "claude-code").map(({ name }) => name);
	assert.deepEqual(
		await names(),
		["Opus 5.5", "Sonnet", "Haiku 4.5"],
		"an alias the CLI gives no version for keeps its plain name, and Fable needs an account that has it",
	);
	writeFileSync(join(data, "updated"), "");
	utimesSync(cli, 1, 1);
	assert.deepEqual(await names(), ["Fable 5.2", "Opus 5.6", "Sonnet 6", "Haiku 4.5"], "updating Claude Code updates the names without a restart");
	assert.equal((await row(remaining.cookie)).connected, true, "signing out a device leaves the completed studio login in place");
	const opus = { provider: "claude-code", model: "opus", effort: "high" };
	assert.ok((await access(origin, "/api/chat-model", { chat: opus }, remaining.cookie)).ok);
	assert.ok((await access(origin, "/api/disconnect", { provider: "claude-code" }, remaining.cookie)).ok);
	assert.ok((await settings()).models.every(({ provider }) => provider !== "claude-code"));
	assert.ok((await access(origin, "/api/chat-model", { fallback: null }, remaining.cookie)).ok);
	assert.deepEqual(await step("check", {}, remaining.cookie), { step: "ready" });
	assert.equal((await row(remaining.cookie)).connected, false, "looking at a disconnected Claude Code doesn't connect it");
	assert.equal((await step("connect", {}, remaining.cookie)).step, "connected");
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
 assert.deepEqual(tools.sort(),['ask_dimensions','ask_markup','cancel_sleep','execute','notify_user','offer_race','request_print','search','sleep','suggest_replies']);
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
	assert.equal((await access(origin, "/api/chat-model", { fallback: { provider, model: "sonnet" } }, cookie)).status, 400);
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
