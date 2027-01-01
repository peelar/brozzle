import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { ClaudeSetup } from "./api.ts";
import { canInstallClaude, installClaude, updateClaude } from "./claude-install.ts";
import { Refused } from "./portable.ts";

const run = promisify(execFile);
const home = process.env.CLAUDE_HOST_HOME ?? process.env.HOME;
const bin = home && join(home, ".local/bin");
export const claudeEnv = {
	HOME: home,
	// Claude looks up its macOS Keychain entry by account. A workspace starts with a clean environment.
	...(process.platform === "darwin" && { USER: userInfo().username }),
	TMPDIR: process.env.TMPDIR,
	PATH: [bin, "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].filter(Boolean).join(delimiter),
};

async function probe(cwd: string, claude = "claude") {
	mkdirSync(cwd, { recursive: true, mode: 0o700 });
	const options = { cwd, env: claudeEnv, timeout: 10_000, maxBuffer: 64 * 1024, killSignal: "SIGKILL" as const };
	const version = await run(claude, ["--version"], options).then(
		() => "working" as const,
		(error: { code?: string }) => {
			// ENOENT also means a broken symlink or an executable whose interpreter is missing.
			const present = claudeEnv.PATH.split(delimiter).some((path) => lstatSync(resolve(cwd, path, "claude"), { throwIfNoEntry: false }));
			return error.code === "ENOENT" && !present ? ("missing" as const) : ("broken" as const);
		},
	);
	if (version !== "working") return version;
	const result = await run(claude, ["auth", "status", "--json"], options).then(
		({ stdout }) => ({ code: 0, stdout }),
		(error: { code?: number; stdout?: string }) => error,
	);
	const status = JSON.parse(result.stdout || "null");
	if (result.code === 0 && status?.loggedIn === true) return "ready";
	if ((result.code === 0 || result.code === 1) && status?.loggedIn === false) return "sign-in";
	return "broken";
}

/** The installed CLI, as a key that changes when it is updated or replaced. */
export function claudeInstall() {
	for (const path of claudeEnv.PATH.split(delimiter)) {
		try {
			const file = realpathSync(join(path, "claude"));
			return `${file} ${statSync(file).mtimeMs}`;
		} catch {
			// Not in this one.
		}
	}
}

/** The version behind each alias the account can use, such as "Opus 5.6" for opus. Asks the CLI without sending a message, so it uses no tokens. */
export async function claudeVersions(cwd: string, claude = "claude") {
	const args = ["--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"];
	args.push("--no-session-persistence", "--restricted", "--tools", "", "--strict-mcp-config");
	const asked = run(claude, args, { cwd, env: claudeEnv, timeout: 5_000, killSignal: "SIGKILL" });
	asked.child.stdin?.on("error", () => {});
	asked.child.stdin?.end(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`);
	const events = (await asked).stdout.split("\n").flatMap((line) => (line ? [JSON.parse(line)] : []));
	const models: { value: string; resolvedModel?: string }[] = events.find(({ type }) => type === "control_response").response.response.models;
	const versions = new Map<string, string>();
	for (const { value, resolvedModel } of models) {
		// An older model's ID can end in a date, as in claude-haiku-4-5-20251001. CLIs before 2.1.197 give no ID.
		const [, family, major, minor] = /claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(resolvedModel ?? "") ?? [];
		if (!family) continue;
		const version = `${family[0]!.toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
		versions.set(value, version);
		// The CLI lists Fable by its ID and takes the alias all the same. The newest of a family comes first.
		if (value === resolvedModel && !versions.has(family)) versions.set(family, version);
	}
	return versions;
}

type Link = Extract<ClaudeSetup, { step: "open" }>;
const METHODS = ["claudeai", "console", "sso"] as const;
type Method = (typeof METHODS)[number];
/** Longer than T3 Code's five minutes: on a phone, signing in to Claude can mean waiting for an email. */
const EXPIRES = 10 * 60_000;
const ENDED = "That sign-in ended.";

/** The first sign-in page in what the CLI printed or opened. */
function claudeLink(text: string) {
	for (const [match] of text.matchAll(/https:\/\/[!-~]+/g)) {
		const url = URL.parse(match);
		if (url && !url.username && !url.password && /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(url.hostname)) return url.href;
	}
}

/**
 * Runs Claude Code's own `claude auth login`, which exchanges the code and keeps the credentials, as T3 Code does.
 * Brozzle only shows its link and passes the pasted one-time code to its stdin. The code and the CLI's output are never kept or logged.
 */
function startLogin(cwd: string, local: boolean, method: Method, connected: () => Promise<boolean>, changed: () => void) {
	const id = randomUUID();
	// On the studio's own computer Claude can return to the CLI by itself. This stands in for the browser to learn that link.
	const dir = local ? mkdtempSync(join(tmpdir(), "br-claude-")) : undefined;
	const helper = dir && join(dir, "browser");
	if (helper) writeFileSync(helper, '#!/bin/sh\numask 077\nprintf "%s\\n" "$@" > "$0.partial" && mv "$0.partial" "$0.url"\n', { mode: 0o700 });
	// The CLI reads BROWSER=true as "no browser".
	const child = spawn("claude", ["auth", "login", `--${method}`], { cwd, env: { ...claudeEnv, BROWSER: helper ?? "true" } });
	let link: Link | undefined;
	let error: string | undefined = "Claude Code couldn’t start the sign-in. Try again.";
	let started = false;
	let ended = false;
	let finished = false;
	const stop = (reason?: string) => {
		if (ended) return;
		ended = true;
		error = reason;
		child.kill("SIGKILL");
		if (dir) rmSync(dir, { recursive: true, force: true });
	};
	const expiry = setTimeout(() => stop("The sign-in timed out."), EXPIRES).unref();
	// Only until the link is found.
	let output = "";
	child.stdout.setEncoding("utf8").on("data", (part: string) => {
		if (!link && output.length < 64 * 1024) output += part;
	});
	child.stderr.resume();
	child.stdin.on("error", () => {});
	const done = new Promise<ClaudeSetup>((res) => {
		// `close` follows a failed spawn too.
		child.on("error", () => {});
		child.once("close", async (code) => {
			clearTimeout(expiry);
			if (dir) rmSync(dir, { recursive: true, force: true });
			link = undefined;
			const ready = !ended && code === 0 && (await connected().catch(() => false));
			finished = true;
			res(ready ? { step: "connected" } : { step: "sign-in", ...(error && { error }) });
			changed();
		});
	});
	const open = (async (): Promise<ClaudeSetup> => {
		const began = Date.now();
		let printed = 0;
		while (!ended && child.exitCode === null && Date.now() - began < 15_000) {
			const url = claudeLink(output.slice(0, output.lastIndexOf("\n") + 1));
			if (url) {
				printed ||= Date.now();
				let here: string | undefined;
				try {
					here = helper && claudeLink(readFileSync(`${helper}.url`, "utf8"));
				} catch {
					// The CLI hasn't opened it.
				}
				// Without a desktop the CLI may never open a browser. The code works there too.
				if (!helper || here || Date.now() - printed > 1000) {
					link = { step: "open", id, url, ...(here && { here }) };
					started = true;
					output = "";
					error = "Claude Code couldn’t finish the sign-in. Try again.";
					changed();
					return link;
				}
			}
			await delay(50);
		}
		stop(error);
		return done;
	})();
	return {
		id,
		method,
		open,
		running: () => !finished,
		link: () => link,
		status: (): ClaudeSetup | Promise<ClaudeSetup> => link ?? (started ? done : open),
		stop: (reason?: string) => {
			stop(reason);
			return done;
		},
		async finish(value: unknown): Promise<ClaudeSetup> {
			if (!link) return done;
			const partial = { ...link, error: "That isn’t the whole code. Copy all of it, then paste it again." };
			const code = typeof value === "string" ? value.trim() : "";
			if (!/^[!-~]{1,900}$/.test(code)) return partial;
			error = "Claude didn’t accept that code. Get a new one.";
			// The CLI exits after a code it refuses, but complains and asks again after one that isn't whole.
			const complained = new Promise<void>((res) => child.stderr.once("data", () => setTimeout(res, 1500)));
			const silent = setTimeout(() => stop("Claude Code didn’t answer. Try again."), 30_000);
			child.stdin.write(`${code}\n`);
			return Promise.race([done, complained.then(() => (link ? partial : done))]).finally(() => clearTimeout(silent));
		},
	};
}

export function createClaudeSetup(cwd: string, enable: () => Promise<void>, changed: () => void) {
	let installing: { percent: number } | undefined;
	let installError: string | undefined;
	let active: (ReturnType<typeof startLogin> & { browser: string }) | undefined;
	const signedOut = new Set<string>();
	const note = join(cwd, "installed");
	let updating = false;
	// A studio that stops doesn't leave a sign-in running.
	process.once("exit", () => void active?.stop());

	/** Only looks. Connecting takes a person's tap, so a studio they disconnected stays that way. */
	async function check(): Promise<ClaudeSetup> {
		if (installing) return { step: "installing", ...installing };
		const status = await probe(cwd).catch(() => "broken");
		if (status === "ready") return { step: "ready" };
		if (status === "broken")
			return {
				step: "manual",
				error:
					"Claude Code is installed, but the studio couldn’t check it. Run claude --version and claude auth status --json as the studio user, then check again.",
			};
		if (status === "missing") {
			if (bin && canInstallClaude) return { step: "missing", ...(installError && { error: installError }) };
			return { step: "manual", error: "This studio can’t install Claude Code automatically. Install it as the studio user, then check again." };
		}
		return { step: "sign-in" };
	}
	async function connect(): Promise<ClaudeSetup> {
		const found = await check();
		if (found.step !== "ready") return found;
		await enable();
		return { step: "connected" };
	}
	/** Runs on its own, since a phone or a proxy ends a request that waits for minutes. */
	async function install(): Promise<ClaudeSetup> {
		const found = await check();
		if (found.step !== "missing" || !bin) return found;
		if (!installing) {
			const progress = (installing = { percent: 0 });
			installError = undefined;
			void installClaude(join(bin, "claude"), note, (percent) => (progress.percent = percent))
				.catch(() => {
					installError = "The studio couldn’t install Claude Code. Check its internet connection and disk space, then try again.";
				})
				.finally(() => (installing = undefined));
		}
		return { step: "installing", ...installing };
	}
	/** Keeps the copy Brozzle installed current. That one can't update itself. */
	async function update() {
		if (!bin || !canInstallClaude || installing || updating) return;
		updating = true;
		try {
			await updateClaude(join(bin, "claude"), note, async (file) => {
				// It must find the same sign-in and answer as the studio asks.
				const [now, next] = [await probe(cwd), await probe(cwd, file)];
				return (next === "ready" || next === now) && (await claudeVersions(cwd, file)).size > 0;
			});
		} catch (error) {
			console.error("Couldn't update Claude Code, so the studio keeps the one it has:", error);
		} finally {
			updating = false;
		}
	}
	return {
		connect,
		update,
		/** The sign-in this browser started, for its row in Settings. No other device sees the link. */
		link: (browser?: string) => (active?.browser === browser ? active?.link()?.url : undefined),
		/** Ends what a removed device started. A finished sign-in belongs to the studio and stays. */
		async endSession(browser: string) {
			signedOut.add(browser);
			if (active?.browser === browser) await active.stop();
		},
		async step(browser: string, local: boolean, input: { action?: unknown; id?: unknown; code?: unknown; method?: unknown } | null): Promise<ClaudeSetup> {
			const { action, id, code, method = "claudeai" } = input ?? {};
			if (action === "status" || action === "finish" || action === "cancel") {
				if (active?.browser !== browser || active.id !== id) return { step: "sign-in", error: ENDED };
				if (action === "status") return active.status();
				return action === "finish" ? active.finish(code) : active.stop();
			}
			if (action === "install") return install();
			const known = METHODS.find((name) => name === method);
			if ((action !== "check" && action !== "connect" && action !== "login") || !known) throw new Refused("Unknown Claude Code setup step.");
			const found = await (action === "check" ? check() : connect());
			if (found.step !== "sign-in") {
				// Someone signed in another way, such as in a terminal.
				if (found.step === "connected") await active?.stop();
				return found;
			}
			if (action !== "login") {
				if (!active?.running()) return found;
				return active.browser === browser ? active.status() : { ...found, error: "Another device started signing in. Signing in here ends that." };
			}
			if (signedOut.has(browser)) throw new Refused("Sign in to the studio first.");
			// The same page asking again, such as after a reload, keeps its link. Anything else starts over.
			if (active?.running() && active.browser === browser && active.method === known) return active.status();
			void active?.stop(ENDED);
			active = { ...startLogin(cwd, local, known, async () => (await connect()).step === "connected", changed), browser };
			return active.open;
		},
	};
}
