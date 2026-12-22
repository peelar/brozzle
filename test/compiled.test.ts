import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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

		const openai = { type: "oauth", access: "test", refresh: "unused", expires: Date.now() + 3600000, clientId: "test" };
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ credentials: { openai } }));
		const worker = spawn(binary, ["--brozzle-worker=workspace"], {
			env: { HOME: dir, DATA_DIR: dir, WORKSPACE_SOCKET: socket },
			stdio: ["ignore", "inherit", "inherit", "ipc"],
		});
		const exited = once(worker, "exit");
		try {
			const [ready] = await Promise.race([once(worker, "message", { signal: AbortSignal.timeout(15000) }), exited]);
			assert.equal(ready, "ready");
			const health = execFileSync("curl", ["-fsS", "--max-time", "5", "--unix-socket", socket, "http://localhost/api/health"]);
			assert.equal(JSON.parse(health.toString()).signedIn, true);
		} finally {
			worker.kill("SIGKILL");
			await exited;
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
