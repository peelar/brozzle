// Finding the printer, its failures and its recovery, through a proxy in front of the test Bambuddy. Nothing here may
// change anything there.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type { Connection } from "../src/api.ts";
import { createStudio } from "./driver.ts";

const { BAMBUDDY_KEY: key, BAMBUDDY_APPROVER_KEY: approverKey, TEST_BAMBUDDY_URL: real, ...env } = process.env;
const PORT = 8132;
const STUDIO = `http://localhost:${PORT}`;

/** What the proxy does to the next requests. */
let trouble: "none" | "down" | "admin" | "no-mcp" | "no-printers" | "two-printers" = "none";
let requests: string[] = [];
let proxy: Server;
let address: string;
let studio: ChildProcess | undefined;
let data: string | undefined;
let output = "";

before(async () => {
	proxy = createServer(async (request, response) => {
		const { method = "GET", url = "/", headers } = request;
		if (trouble === "down") return void request.socket.destroy();
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk);
		const body = Buffer.concat(chunks);
		requests.push(url === "/mcp" ? `MCP ${JSON.parse(body.toString() || "{}").method}` : `${method} ${url}`);
		if (trouble === "no-mcp" && url === "/mcp") return void response.writeHead(404, { "Content-Type": "application/json" }).end('{"detail":"Not Found"}');
		const picked = Object.fromEntries(
			["x-api-key", "authorization", "content-type", "accept", "mcp-protocol-version"].flatMap((name) =>
				headers[name] ? [[name, String(headers[name])]] : [],
			),
		);
		const answer = await fetch(`${real}${url}`, { method, headers: picked, ...(body.length ? { body } : {}) });
		let text = await answer.text();
		if (url === "/api/v1/printers/") {
			const [printer] = JSON.parse(text);
			if (trouble === "no-printers") text = "[]";
			if (trouble === "two-printers") text = JSON.stringify([printer, { ...printer, id: 999, name: "Second" }]);
		}
		if (trouble === "admin" && url === "/api/v1/auth/me" && headers["x-api-key"] === key) text = JSON.stringify({ ...JSON.parse(text), is_admin: true });
		response.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") ?? "application/json" }).end(text);
	});
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	address = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
});
after(() => {
	proxy.closeAllConnections();
	proxy.close();
});
afterEach(() => {
	studio?.kill("SIGKILL");
	if (data) rmSync(data, { recursive: true, force: true });
	// Reads, and listing the MCP tools. Nothing that could start, queue or clear.
	assert.deepEqual(
		requests.filter((line) => !/^GET |^MCP (?:initialize|notifications\/initialized|tools\/list|undefined)$/.test(line)),
		[],
	);
	for (const secret of [key!, approverKey!]) assert.ok(!output.includes(secret), "a key was logged");
	requests = [];
	trouble = "none";
	output = "";
});

async function start(settings: Record<string, string>) {
	data = mkdtempSync(join(tmpdir(), "brozzle-"));
	studio = spawn(process.execPath, [new URL("../test/workspace-server.ts", import.meta.url).pathname], {
		env: { ...env, DATA_DIR: data, PORT: String(PORT), ORIGIN: STUDIO, ...settings },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		studio!.stdout!.on("data", (text) => (output += text).includes("Listening") && resolve());
		studio!.stderr!.on("data", (text) => (output += text));
		studio!.once("exit", (code) => reject(new Error(`The studio exited with ${code}: ${output}`)));
	});
}
/** The first connection event with this step. */
async function until(step: Connection["step"]): Promise<Connection> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(new Error(`No "${step}" within 15 s`)), 15_000);
	let text = "";
	try {
		const response = await fetch(`${STUDIO}/api/events`, { signal: stop.signal });
		for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
			text += chunk;
			for (const [, found] of text.matchAll(/event: connection\ndata: (.*)\n\n/g)) {
				assert.ok(!found!.includes(address) && !found!.includes(key!) && !found!.includes(approverKey!), "an address or a key was sent to the page");
				const connection = JSON.parse(found!) as Connection;
				if (connection.step === step) return connection;
			}
		}
		throw new Error("The event stream ended");
	} finally {
		clearTimeout(timer);
		stop.abort();
	}
}
const check = async () =>
	assert.equal(
		(await fetch(`${STUDIO}/api/connection`, { method: "POST", headers: { origin: STUDIO, "Content-Type": "application/json" }, body: "{}" })).status,
		200,
	);

describe("the way to the printer", { skip: !real && "there is no test Bambuddy" }, () => {
	it("a studio without keys runs, says which one is missing, and finds both without a restart", async () => {
		await start({});
		assert.deepEqual(await until("unconfigured"), { step: "unconfigured", printers: [], slicer: null });
		const save = (access: object) => writeFileSync(join(data!, "bambuddy.json"), JSON.stringify({ url: address, ...access }));
		save({ key });
		await check();
		assert.match((await until("approver-key")).problem!, /missing/);
		save({ key, approverKey: key });
		await check();
		assert.match((await until("approver-key")).problem!, /same one/);
		save({ key: approverKey, approverKey: key });
		await check();
		assert.match((await until("agent-key")).problem!, /may start prints/);
		save({ key: "wrong", approverKey });
		await check();
		assert.match((await until("agent-key")).problem!, /doesn't know/);
		save({ key, approverKey });
		await check();
		const { printers } = await until("ready");
		assert.equal(printers.length, 1);
		assert.equal(printers[0]!.state, "offline");
	});

	it("a studio starts while Bambuddy is down, and recovers", async () => {
		trouble = "down";
		await start({ BAMBUDDY_URL: address, BAMBUDDY_KEY: key!, BAMBUDDY_APPROVER_KEY: approverKey! });
		await until("unreachable");
		trouble = "no-mcp";
		await check();
		assert.match((await until("mcp")).problem!, /is off/);
		trouble = "no-printers";
		await check();
		await until("no-printer");
		trouble = "two-printers";
		await check();
		const { printers, slicer } = await until("ready");
		assert.deepEqual(
			printers.map(({ name, state }) => [name, state]),
			[
				["Nowhere", "offline"],
				["Second", "offline"],
			],
		);
		assert.deepEqual(Object.keys(printers[0]!).sort(), ["id", "model", "name", "state"]);
		assert.equal(slicer, false);
	});

	it("takes the printer's tools away when the same key may suddenly start prints, and gives them back", async () => {
		const studio = createStudio();
		const operates = async () => {
			const tools = await studio.ask<string[]>("tools");
			assert.ok(tools.includes("design"), "designing is gone");
			return tools.includes("request_print") && tools.includes("add_to_queue");
		};
		try {
			await studio.open({ BAMBUDDY_URL: address });
			assert.equal(await operates(), true);
			trouble = "down";
			assert.equal(await operates(), true);
			trouble = "admin";
			assert.equal(await operates(), false);
			trouble = "none";
			assert.equal(await operates(), true);
		} finally {
			await studio.kill();
		}
	});
});
