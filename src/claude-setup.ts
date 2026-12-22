import { execFile } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ClaudeSetup } from "./api.ts";
import { claudeDownloadSize, installClaude } from "./claude-install.ts";
import { Refused } from "./portable.ts";

const run = promisify(execFile);
const home = process.env.CLAUDE_HOST_HOME ?? process.env.HOME;
const bin = home && join(home, ".local/bin");
export const claudeEnv = {
	HOME: home,
	TMPDIR: process.env.TMPDIR,
	PATH: [bin, "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].filter(Boolean).join(delimiter),
};

async function probe(cwd: string) {
	mkdirSync(cwd, { recursive: true, mode: 0o700 });
	const options = { cwd, env: claudeEnv, timeout: 10_000, maxBuffer: 64 * 1024, killSignal: "SIGKILL" as const };
	const version = await run("claude", ["--version"], options).then(
		() => "working" as const,
		(error: { code?: string }) => {
			// ENOENT also means a broken symlink or an executable whose interpreter is missing.
			const present = claudeEnv.PATH.split(delimiter).some((path) => lstatSync(resolve(cwd, path, "claude"), { throwIfNoEntry: false }));
			return error.code === "ENOENT" && !present ? ("missing" as const) : ("broken" as const);
		},
	);
	if (version !== "working") return version;
	const result = await run("claude", ["auth", "status", "--json"], options).then(
		({ stdout }) => ({ code: 0, stdout }),
		(error: { code?: number; stdout?: string }) => error,
	);
	const status = JSON.parse(result.stdout || "null");
	if (result.code === 0 && status?.loggedIn === true) return "ready";
	if ((result.code === 0 || result.code === 1) && status?.loggedIn === false) return "sign-in";
	return "broken";
}

export function createClaudeSetup(cwd: string, enable: () => Promise<void>) {
	let checking = false;
	// Only the studio user runs `claude auth login`. Brozzle checks its status and never handles the sign-in.
	async function check(): Promise<ClaudeSetup> {
		const status = await probe(cwd).catch(() => "broken");
		if (status === "ready") {
			await enable();
			return { step: "connected" };
		}
		if (status === "broken")
			return {
				step: "manual",
				error:
					"Claude Code is installed, but the studio couldn’t check it. Run claude --version and claude auth status --json as the studio user, then check again.",
			};
		if (status === "missing") {
			if (bin && claudeDownloadSize) return { step: "missing", downloadMB: claudeDownloadSize };
			return { step: "manual", error: "This studio can’t install Claude Code automatically. Install it as the studio user, then check again." };
		}
		return { step: "sign-in" };
	}
	return {
		busy: () => checking,
		async step(action: "check" | "install"): Promise<ClaudeSetup> {
			if (checking) throw new Refused("Wait for the current Claude Code setup to finish.");
			checking = true;
			try {
				const current = await check();
				if (action !== "install" || current.step !== "missing" || !bin) return current;
				try {
					await installClaude(join(bin, "claude"));
				} catch {
					return { ...current, error: "The studio couldn’t install Claude Code. Check its internet connection and disk space, then try again." };
				}
				return await check();
			} finally {
				checking = false;
			}
		},
	};
}
