import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("the compiled studio runs the CLI and can use a saved ChatGPT sign-in", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "br-"));
	const binary = join(dir, "studio");
	const socket = join(dir, "sock");
	try {
		execFileSync("bun", ["run", "compile", "--outfile", binary], { stdio: "inherit" });
		await t.test("status checks for a studio, and argument errors respect --json", async () => {
			const origin = new URL("https://studio.example.test");
			let studio = false;
			const health = createServer((req, res) => {
				if (req.headers.host !== origin.host) return res.writeHead(403).end();
				res.setHeader("content-type", "application/json");
				return res.end(JSON.stringify(studio ? { signedIn: false } : { status: "ok" }));
			});
			health.listen(0, "127.0.0.1");
			await once(health, "listening");
			const env = { PATH: process.env.PATH, HOME: dir, DATA_DIR: dir, ORIGIN: origin.origin, PORT: String((health.address() as AddressInfo).port) };
			const cli = (...args: string[]) => promisify(execFile)(binary, ["--brozzle-cli", ...args, "--json"], { env });
			try {
				assert.equal(JSON.parse((await cli("status")).stdout).studio.running, false);
				studio = true;
				assert.equal(JSON.parse((await cli("status")).stdout).studio.running, true);
				for (const args of [[], ["status", "--unknown"]]) {
					await assert.rejects(cli(...args), (error: { code?: number; stdout?: string }) => {
						assert.equal(error.code, 2);
						assert.equal(typeof JSON.parse(error.stdout!).error, "string");
						return true;
					});
				}
			} finally {
				health.close();
				await once(health, "close");
			}
		});

		await t.test("keeps JSC's WebAssembly JIT enabled so the slicer doesn't fall back to WasmIPInt", async () => {
			// AOT builds strip the JIT and refuse BUN_JSC_useWasmIPInt=0 on startup.
			const { stdout } = await promisify(execFile)(binary, ["--brozzle-cli", "--help"], {
				env: { PATH: process.env.PATH, BUN_JSC_useWasmIPInt: "0" },
			});
			assert.match(stdout, /Usage: brozzle/);
		});

		// A model that checks an assembly when asked, and keeps what it was sent.
		const heard: string[] = [];
		const named: string[] = [];
		let program = "";
		const ai = createServer(async (req, res) => {
			const body = (await req.toArray()).join("");
			if (req.method === "GET") return res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }] }));
			// Chats are named by a request of their own.
			const names = body.includes("You name chats");
			(names ? named : heard).push(body);
			const calls = body.includes("CHECK-THIS") && !body.includes('"role":"tool"') && body.includes('"name":"execute"');
			const delta = calls
				? { tool_calls: [{ index: 0, id: "call", type: "function", function: { name: "execute", arguments: JSON.stringify({ code: program }) } }] }
				: { content: names ? "Named by the model" : "Done." };
			res.setHeader("content-type", "text/event-stream");
			return res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
		});
		ai.listen(0, "127.0.0.1");
		await once(ai, "listening");
		const api = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;

		const openai = { type: "oauth", access: "test", refresh: "unused", expires: Date.now() + 3600000, clientId: "test" };
		const own = { [`studio-api-${createHash("sha256").update(api).digest("hex")}`]: { type: "api_key", key: "test" } };
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ credentials: { openai, ...own } }));
		const block = fileURLToPath(new URL("../web/verify/fixtures/block.stl", import.meta.url));
		cpSync(block, join(dir, "designs/block/v1/model.stl"));
		const worker = spawn(binary, ["--brozzle-worker=workspace"], {
			env: { HOME: dir, DATA_DIR: dir, WORKSPACE_SOCKET: socket, ORIGIN: "http://localhost", OPENAI_BASE_URL: api, OPENAI_MODEL: "gpt-4.1" },
			stdio: ["ignore", "inherit", "inherit", "ipc"],
		});
		const exited = once(worker, "exit");
		try {
			const [ready] = await Promise.race([once(worker, "message", { signal: AbortSignal.timeout(15000) }), exited]);
			assert.equal(ready, "ready");
			const health = execFileSync("curl", ["-fsS", "--max-time", "5", "--unix-socket", socket, "http://localhost/api/health"]);
			assert.equal(JSON.parse(health.toString()).signedIn, true);

			// A compiled studio has no node_modules or source to load these from, so each has to be packed into it.
			const post = async (path: string, ...args: string[]) => {
				const { stdout } = await promisify(execFile)("curl", [
					"-sS",
					"--max-time",
					"20",
					"--unix-socket",
					socket,
					"-H",
					"Origin: http://localhost",
					...args,
					`http://localhost/api/${path}`,
				]);
				return JSON.parse(stdout);
			};
			const send = async (path: string, value: object) => {
				writeFileSync(join(dir, "body.json"), JSON.stringify(value));
				return post(path, "-H", "Content-Type: application/json", "--data-binary", `@${join(dir, "body.json")}`);
			};
			const asked = async (what: string, matches: (body: string) => boolean) => {
				for (let n = 0; n < 200; n++) {
					const body = heard.find(matches);
					if (body) return body;
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				throw new Error(`The model never heard ${what}`);
			};
			const ask = (text: string, ...args: string[]) =>
				post("messages", "-F", `id=${text}`, "-F", `text=${text}`, "-F", "provider=openai-api", "-F", "model=gpt-4.1", ...args);

			await t.test("shows the model a picture", async () => {
				const picture = fileURLToPath(new URL("fixtures/camera/printing.jpg", import.meta.url));
				await ask("LOOK-AT-THIS", "-F", `files=@${picture};type=image/jpeg`);
				const body = await asked("the picture", (body) => body.includes("LOOK-AT-THIS"));
				assert.ok(body.includes(readFileSync(picture).toString("base64")), "the picture was left out");
			});

			await t.test("names the chat", async () => {
				const events = spawn("curl", ["-sSN", "--max-time", "20", "--unix-socket", socket, "http://localhost/api/events"]);
				let text = "";
				for await (const part of events.stdout) if ((text += part).includes('"title":"Named by the model"')) break;
				events.kill();
				assert.match(text, /"title":"Named by the model"/);
				assert.ok(named.some((body) => body.includes("LOOK-AT-THIS")));
			});

			await t.test("inspects a mesh", async () => {
				const report = await send("remix/inspect", { stl: readFileSync(block).toString("base64") });
				assert.deepEqual(report.size, [30, 20, 10], JSON.stringify(report));
			});

			await t.test("checks an assembly", async () => {
				const board = { x: 0, y: 0, z: 0, width: 10, depth: 10, height: 5, holes: [] };
				const { id, revision } = await send("projects", {
					id: "",
					revision: 0,
					name: "Case",
					chats: [],
					designs: [{ design: "block", version: 1, requirement: "Room for the board" }],
					parts: [{ id: "board", name: "Board", variant: "", quantity: 1, owned: true, source: "", url: "", reference: board }],
				});
				program = `const { checks } = await studio.check_assembly(${JSON.stringify({ id, revision, design: "block", version: 1 })}); return "checked " + checks[0].status`;
				await ask("CHECK-THIS");
				const body = await asked("the check", (body) => body.includes("CHECK-THIS") && body.includes('"role":"tool"'));
				assert.match(body, /checked warning/);
			});
		} finally {
			ai.close();
			worker.kill("SIGKILL");
			await exited;
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
