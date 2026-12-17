// Fixed programs isolate transport and geometry behavior from model variability.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { access, signInOwner } from "./access.ts";

const data = mkdtempSync(join(tmpdir(), "brozzle-benchmark-"));
process.env.DATA_DIR = data;
process.env.HOME = data;
const { openCad, run } = await import("../src/cad.ts");
const { designTools, openDraft } = await import("../src/draft.ts");
const tools = await designTools();
await openDraft("1", 1);
const direct = await openCad([]);
const client = new Client({ name: "benchmark", version: "1" });
const server = fork(new URL("../src/server.ts", import.meta.url), [], {
	env: {
		PATH: process.env.PATH,
		SOLIDCRAFT: process.env.SOLIDCRAFT,
		DATA_DIR: join(data, "server"),
		PORT: "0",
		BROZZLE_DESKTOP: "1",
	},
});
const step = (command, params) => ({ command, params });
const plate = step("solid.box", { length: 40, width: 20, height: 12 });
const width = (value) => step("parameters.change", { name: "span", value: value + " mm" });
const parametric = step("solid.box", { length: "span", width: 10, height: 5 });
/** @type {[string, ReturnType<typeof step>[], number][]} */
const cases = [
	["Plate", [width(20), parametric], 1000],
	["Pattern", [width(20), parametric, step("solid.pattern.rectangular", { bodies: ["Body1"], dir1: [1, 0, 0], count1: 3, spacing1: 25 })], 3000],
	[
		"Drilled plate",
		[plate, ...[8, 32].map((x) => step("solid.cylinder", { radius: 2, base: [x, 10, 0], height: 12, operation: "cut" }))],
		9600 - 96 * Math.PI,
	],
	["Enclosure", [plate, step("solid.shell", { faces: [[20, 10, 12]], thickness: 2 })], 3840],
	["Edit", [width(20), parametric, width(30)], 1500],
];
const native = async (call, name, commands) => {
	await call("new_design", { name });
	await call("batch", { commands });
	const result = await call("measure", {});
	return JSON.parse(result.output[0].text).total.volume_mm3;
};
try {
	const origin = "http://127.0.0.1:" + (await once(server, "message"))[0];
	const { cookie } = await signInOwner(server, origin);
	const { key } = await (await access(origin, "/access/key", { name: "Benchmark" }, cookie)).json();
	await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", origin), { requestInit: { headers: { Authorization: "Bearer " + key } } }));
	const rows = [];
	for (const [name, commands, expected] of cases) {
		const row = { name };
		for (const [mode, operation] of Object.entries({
			direct: () => native((tool, args) => run(direct, tool, args), name, commands),
			studio: () => native((tool, args) => tools.find((t) => t.name === tool).execute(args, { conversationId: 1 }, {}), name, commands),
			execute: async () => {
				const code = `await cad.newDesign(${JSON.stringify(name)}); await cad.batch(${JSON.stringify(commands)});return (await cad.measure()).total.volume_mm3`;
				const r = await client.callTool({ name: "execute", arguments: { request_id: crypto.randomUUID(), code } });
				assert.ok(!r.isError, r.content[0].text);
				return Number(r.content[0].text);
			},
		})) {
			const start = performance.now();
			const volume = await operation();
			row[mode + " ms"] = Math.round(performance.now() - start);
			assert.ok(Math.abs(volume - expected) < 0.01, `${name} via ${mode}: ${volume}, expected ${expected}`);
		}
		rows.push(row);
	}
	console.table(rows);
	console.log("Per case: 3 native calls directly or through studio tools, 1 execute call over HTTP. All volumes within 0.01 mm³.");
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	await client.close();
	await direct.close();
	const exit = once(server, "exit");
	server.kill();
	await exit;
	rmSync(data, { recursive: true, force: true });
	process.exit(process.exitCode ?? 0);
}
