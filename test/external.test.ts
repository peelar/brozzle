import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hasSlicer } from "../src/profiles.ts";
import { until } from "./driver.ts";
import { createPrinter } from "./printer.ts";

const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;
for (const connected of [false, true]) test(`MCP without studio AI, ${connected ? "with a simulated printer" : "without a printer"}`, { skip: !hasCad || !hasSlicer(), timeout: 60000 }, async (t) => {
	const data = mkdtempSync(join(tmpdir(), "mcp-studio-"));
	const token = crypto.randomUUID();
	const printer = connected ? await createPrinter("03000A000000003") : undefined;
	const client = new Client({ name: "test", version: "1" });
	if (printer) writeFileSync(join(data, "printers.json"), JSON.stringify({ next: 2, printers: [{ id: 1, name: "Mini", ...printer.address }] }));
	const child = fork(new URL("../src/server.ts", import.meta.url), [], { env: {
		...process.env, DATA_DIR: data, PORT: "0", BROZZLE_DESKTOP: "1", BROZZLE_MCP_TOKEN: token,
		BAMBUDDY_KEY: "", BAMBUDDY_APPROVER_KEY: "", POLL_MS: "100",
	} });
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
	const [port] = await once(child, "message");
	const origin = "http://127.0.0.1:" + port;
	const url = new URL("/mcp", origin);
	const headers = { Authorization: "Bearer " + token };
	assert.equal((await fetch(url, { method: "POST" })).status, 401);
	assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://example.org" }, method: "POST" })).status, 403);
	assert.deepEqual(await (await fetch(origin + "/api/health")).json(), { signedIn: false });
	await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
	const { tools } = await client.listTools();
	const expected = ["build_design", "design_file", "find_commands", "find_presets", "inspect_design", "list_designs", "list_files", "print_status", "slice_model"];
	if (printer) expected.push("add_to_queue", "get_printer_status", "queue_overview", "request_print");
	assert.deepEqual(tools.map(t => t.name).sort(), expected.sort());
	const call = async (name: string, args: object = {}, error = false) => {
		const result = await client.callTool({ name, arguments: { ...args } });
		const parts = result.content as { text?: string }[];
		const value = parts.map(p => p.text).filter(Boolean).join("\n");
		assert.equal(result.isError, error, name + " " + value);
		return !error && /^[[{]/.test(value) ? JSON.parse(value) : value;
	};
	await call("approve", {}, true);
	await call("request_print", { queue_item_id: 1, ignore_filament_check: true }, true);
	const box = { name: "Block", note: "First version", steps: [{ id: "solid.box", params: { length: 20, width: 20, height: 5 } }] };
	await call("build_design", { ...box, steps: [{ id: "file.open", params: {} }] }, true);
	assert.match(JSON.stringify(await call("find_commands", { query: "solid.box" })), /solid.box/);
	const design = await call("build_design", box);
	assert.deepEqual(design.size_mm, [20, 20, 5]);
	assert.ok((await fetch(design.stl)).ok);
	assert.equal((await call("list_designs"))[0].design_id, design.design_id);
	if (!printer) {
		const edit = { design_id: design.design_id, version: 1 };
		assert.ok((await call("inspect_design", edit)).bodies.length);
		const changed = { ...box, ...edit, steps: [{ id: "solid.box", params: { length: 10, width: 10, height: 8 } }] };
		assert.equal((await call("build_design", changed)).version, 2);
		assert.match(await call("build_design", changed, true), /newer version/);
		const file = await call("design_file", edit);
		const slice = await call("slice_model", { file_id: file.library_file_id, mode: "prototype",
			printer: "Bambu Lab A1 mini 0.4 nozzle", filament_presets: ["Bambu PLA Basic @BBL A1M"] });
		assert.ok((await fetch(slice.gcode)).ok);
		await call("add_to_queue", { library_file_id: slice.library_file_id }, true);
		return;
	}
	const [{ trays }] = await call("get_printer_status");
	const sliced = await call("slice_model", { file_id: design.library_file_id, mode: "prototype", filament_presets: [trays[0].preset] });
	const { queue_item_id } = await call("add_to_queue", { library_file_id: sliced.library_file_id });
	const link = await call("request_print", { queue_item_id });
	const [card] = await call("print_status");
	assert.equal(card.status, "awaiting_approval");
	assert.ok(link.includes(origin + "/chats/" + card.chat));
	assert.equal(printer.files.size, 0);
	// A human declining through the studio leaves the external client a final status.
	const stream = await fetch(origin + "/api/events");
	const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
	let events = "";
	while (!events.includes("awaiting_approval")) {
		const part = await reader.read();
		assert.ok(!part.done);
		events += part.value;
	}
	await reader.cancel();
	const job = /"(\d+)":\{"chat":/.exec(events)![1];
	const decline = await fetch(origin + "/api/decisions", { method: "POST", headers: { Origin: origin }, body: JSON.stringify({ job, allow: false }) });
	assert.ok(decline.ok);
	await until("declined", async () => (await call("print_status"))[0].note === "Declined");
	assert.equal(printer.starts.length, 0);
});
