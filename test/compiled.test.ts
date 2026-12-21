import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the compiled studio can use a saved ChatGPT sign-in", async () => {
	const dir = mkdtempSync(join(tmpdir(), "br-"));
	const binary = join(dir, "studio");
	const socket = join(dir, "sock");
	try {
		execFileSync("bun", ["run", "compile", "--outfile", binary], { stdio: "inherit" });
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
