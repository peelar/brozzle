import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, register } from "./access.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hasSlicer } from "../src/profiles.ts";
import { until } from "./driver.ts";
import { createPrinter } from "./printer.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
for (const connected of [false, true])
	test(
		`MCP without studio AI, ${connected ? "with a simulated printer" : "without a printer"}`,
		{ skip: !hasCad || !hasSlicer(), timeout: 60000 },
		async (t) => {
			const data = mkdtempSync(join(tmpdir(), "mcp-studio-"));

			const printer = connected ? await createPrinter("03000A000000003") : undefined;
			const client = new Client({ name: "test", version: "1" });

			const child = fork(new URL("../src/server.ts", import.meta.url), [], {
				env: {
					...process.env,
					DATA_DIR: data,
					PORT: "0",
					BROZZLE_DESKTOP: "1",
					BAMBUDDY_KEY: "",
					BAMBUDDY_APPROVER_KEY: "",
					POLL_MS: "100",
				},
			});
			t.after(async () => {
				await client.close();
				if (child.exitCode === null && !child.signalCode) {
					const exited = once(child, "exit");
					child.kill();
					await exited;
				}
				await printer?.close();
				rmSync(data, { recursive: true, force: true });
			});
			const [{ invitation }] = await once(child, "message");
			const [port] = await once(child, "message");
			const origin = "http://127.0.0.1:" + port;
			const { cookie, workspace } = await register(origin, invitation);
			const folder = join(data, "workspaces", workspace);
			mkdirSync(folder, { recursive: true });
			if (printer) writeFileSync(join(folder, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
			const { key: token } = await (await access(origin, "/access/key", { name: "Test", print: true }, cookie)).json();
			const url = new URL("/mcp", origin);
			const headers = { Authorization: "Bearer " + token };
			assert.equal((await fetch(url, { method: "POST" })).status, 401);
			assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://example.org" }, method: "POST" })).status, 403);
			assert.deepEqual(await (await fetch(origin + "/api/health")).json(), { signedIn: false });
			await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
			const { tools } = await client.listTools();
			assert.deepEqual(tools.map((t) => t.name).sort(), ["execute", "request_print", "search"]);
			const call = async (name: string, args: object = {}, error = false) => {
				const result = await client.callTool({ name, arguments: { ...args } });
				const parts = result.content as { text?: string }[];
				const value = parts
					.map((p) => p.text)
					.filter(Boolean)
					.join("\n");
				assert.equal(result.isError, error, name + " " + value);
				return !error && /^[[{]/.test(value) ? JSON.parse(value) : value;
			};
			await call("approve", {}, true);
			await call("request_print", { queue_item_id: 1, ignore_filament_check: true }, true);
			const run = (code: string, error = false, document = "main", request_id: string = crypto.randomUUID()) =>
				call("execute", { code, document, request_id }, error);
			assert.match(JSON.stringify(await call("search", { query: "rectangular pattern" })), /solid.pattern.rectangular/);
			await run("return process.env", true);
			await run('return await cad.command("file.open",{})', true);
			await run('return await cad.screenshot({width:100000})', true);
			await run('return await cad.batch([{command:"execute",params:{command:"file.open"}}])', true);
			const id = crypto.randomUUID();
			await run('await cad.newDesign("Block"); return await cad.command("solid.box",{length:20,width:20,height:5})', false, "main", id);
			await run("return 1", true, "main", id);
			const design = await run('return await designs.save("Block","First version")');
			assert.deepEqual(design.size_mm, [20, 20, 5]);
			assert.ok((await fetch(design.stl, { headers: { cookie } })).ok);
			assert.equal((await run("return await designs.list()"))[0].design_id, design.design_id);
			if (!printer) {
				assert.ok((await run("return await cad.inspect()")).bodies.length);
				assert.ok((await run('return JSON.stringify(await cad.reference("solidcraft-modeling")).length')) > 100);
				const estimate = await run(
					'const temp=await cad.preview([{command:"solid.pattern.rectangular",params:{bodies:["Body1"],dir1:[1,0,0],count1:2,spacing1:25}}]);return await slicer.estimate(temp,{printer:"Bambu Lab A1 mini 0.4 nozzle",filament:"Bambu PLA Basic @BBL A1M",mode:"prototype",plate:"Textured PEI Plate"})',
				);
				assert.ok(estimate.grams > 0);
				assert.equal((await run("return await cad.inspect()")).bodies.length, 1);
				await run('return await designs.open("block",1)', false, "branch");
				const result = await run('return await cad.batch([{command:"solid.box",params:{length:10,width:10,height:8}}],{dry_run:true})');
				assert.equal(result.rolled_back, true);
				const changed = await run('await cad.command("solid.box",{length:10,width:10,height:8});return await designs.save("Block","Updated")');
				assert.equal(changed.version, 2);
				assert.match(await run('return await designs.save("Block","Stale")', true, "branch"), /newer|saved after/i);
				const sliced = await run(
					'const file=await designs.file("block",1); return await slicer.slice({file_id:file.library_file_id,mode:"prototype",printer:"Bambu Lab A1 mini 0.4 nozzle",filament_presets:["Bambu PLA Basic @BBL A1M"]})',
				);
				assert.ok((await fetch(sliced.gcode, { headers: { cookie } })).ok);
				await run("return await queue.add({library_file_id:123})", true);
				return;
			}
			const { queue_item_id } = await run(`const [{trays}] = await printers.status()
	const sliced=await slicer.slice({file_id:${design.library_file_id},mode:"prototype",filament_presets:[trays[0].preset]})
	return await queue.add({library_file_id:sliced.library_file_id})`);
			const link = await call("request_print", { queue_item_id });
			const [card] = await run("return await queue.status()");
			assert.equal(card.status, "awaiting_approval");
			assert.equal(link.url, origin + "/prints/" + card.review);
			const review = (queueItemId: unknown) => access(origin, "/api/queue/review", { queueItemId }, cookie);
			assert.equal((await access(origin, "/api/queue/review", { queueItemId: queue_item_id })).status, 401);
			for (const bad of [null, 0, -1, 1.5, String(queue_item_id), {}, Number.MAX_SAFE_INTEGER + 1])
				assert.equal((await review(bad)).status, 400);
			assert.deepEqual(await (await review(queue_item_id)).json(), { url: "/prints/" + card.review });
			assert.ok((await fetch(link.url, { headers: { cookie } })).ok);
			assert.equal(printer.files.size, 0);
			for (const job of [null, "", undefined]) assert.equal((await access(origin, "/api/decisions", { job, allow: true }, cookie)).status, 400);
			assert.equal((await access(origin, "/api/decisions", { job: card.job, allow: true }, cookie)).ok, false);
			assert.ok((await access(origin, "/api/decisions", { job: card.review, allow: false }, cookie)).ok);
			await until("declined", async () => (await run("return await queue.status()"))[0].note === "Declined");
			const [a, b] = await Promise.all([review(queue_item_id), review(queue_item_id)]);
			assert.equal(a.status, 200);
			assert.deepEqual(await a.json(), await b.json());
			const history = await run("return await queue.status()");
			assert.equal(history.length, 2);
			assert.notEqual(history[0].review, card.review);
			assert.equal(history[0].agent, "Print queue");
			assert.equal(history[0].status, "awaiting_approval");
			assert.equal((await access(origin, "/api/decisions", { job: history[0].job, allow: true }, cookie)).status, 400);
			assert.equal(printer.files.size, 0);
			assert.equal(printer.starts.length, 0);
		},
	);
