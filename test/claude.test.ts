import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { access, signInOwner } from "./access.ts";
import { createPrinter } from "./printer.ts";
import { hasSlicer } from "../src/profiles.ts";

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
if(args[0]==='auth'){send({loggedIn:true});process.exit(0)}
const arg = flag => args[args.indexOf(flag)+1];
assert.equal(arg('--tools'),'');
assert.ok(args.includes('--strict-mcp-config'));
assert.equal(arg('--model'),'opus');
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
