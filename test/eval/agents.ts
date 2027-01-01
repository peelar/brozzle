// The two sides: Claude Code by itself, and Claude Code in a Brozzle studio of its own. Same program, model, effort and brief.
import { type ChildProcess, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatUpdate, Design } from "../../src/api.ts";
import { access, signInOwner } from "../access.ts";

export const SIDES = ["claude-code", "brozzle"] as const;
export type Side = (typeof SIDES)[number];
export type Setup = { claude: string; model: string; effort: string; minutes: number; cache: string };
/** What came of one attempt. `problem` says why there is no part. */
export type Attempt = { problem?: string; answer: string; seconds: number; turns: number; dollars: number; outputTokens: number };
type Made = { stl?: Buffer; problem?: string; answer: string };

const ALONE = "Nobody can answer questions, so decide what the brief leaves open and finish the design.";
const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

/** The whole group, since each side starts programs of its own, which would go on spending. */
function stop({ pid }: ChildProcess) {
	try {
		if (pid) process.kill(-pid, "SIGKILL");
	} catch {
		// It ended by itself.
	}
}

/** The installed Claude Code without anything its owner added: no instructions, skills, plugins or MCP servers. */
async function plain(brief: string, folder: string, log: string, { claude, model, effort, cache }: Setup, signal: AbortSignal): Promise<Made> {
	const tools = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"];
	const sandbox = {
		enabled: true,
		autoAllowBashIfSandboxed: true,
		allowUnsandboxedCommands: false,
		// It may install what it likes to model with. It can't look at Brozzle, this eval or the owner's files.
		filesystem: {
			allowWrite: [folder, cache],
			denyRead: [homedir(), REPOSITORY],
			allowRead: [folder, cache, join(homedir(), ".local/bin"), join(homedir(), ".local/share/uv")],
		},
		network: { allowedDomains: ["pypi.org", "files.pythonhosted.org", "github.com", "*.githubusercontent.com", "registry.npmjs.org"] },
	};
	const args = [
		"--print",
		"--verbose",
		"--output-format",
		"stream-json",
		"--no-session-persistence",
		"--model",
		model,
		...(effort === "off" ? [] : ["--effort", effort]),
	];
	args.push("--restricted", "--safe-mode", "--strict-mcp-config", "--permission-mode", "dontAsk", "--settings", JSON.stringify({ sandbox }));
	args.push("--tools", tools.join(), "--allowedTools", tools.join());
	const env = {
		...process.env,
		XDG_CACHE_HOME: cache,
		UV_CACHE_DIR: join(cache, "uv"),
		UV_PYTHON_INSTALL_DIR: join(cache, "python"),
		PIP_CACHE_DIR: join(cache, "pip"),
		npm_config_cache: join(cache, "npm"),
	};
	const child = spawn(claude, args, { cwd: folder, env, detached: true, stdio: ["pipe", "pipe", "ignore"] });
	const end = () => stop(child);
	signal.addEventListener("abort", end);
	child.stdout.pipe(createWriteStream(log));
	child.stdin.end(`${brief}\n\n${ALONE} Install what you need to model it in the current folder. Save the finished part there as part.stl, in mm.`);
	await once(child, "close").finally(() => signal.removeEventListener("abort", end));
	const part = join(folder, "part.stl");
	return {
		...(existsSync(part) ? { stl: readFileSync(part) } : { problem: "It saved no part.stl." }),
		answer: eventsIn(log).findLast(({ type }) => type === "result")?.result ?? "",
	};
}

/** A studio with no data, as after installing it, used over HTTP as its page does. */
async function studio(brief: string, folder: string, log: string, { claude, model, effort }: Setup, signal: AbortSignal): Promise<Made> {
	// The studio runs the `claude` in its home. This one keeps a copy of what the real one prints, since the studio drops what a turn cost.
	const bin = join(folder, "home/.local/bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(
		join(bin, "claude"),
		`#!${process.execPath}
const { spawn } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const child = spawn(${JSON.stringify(claude)}, args, { stdio: ["inherit", "pipe", "inherit"], env: { ...process.env, HOME: ${JSON.stringify(homedir())} } });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
process.stdout.on("error", () => child.kill());
child.stdout.on("data", (data) => {
	if (args.includes("--include-partial-messages")) appendFileSync(${JSON.stringify(log)}, data);
	process.stdout.write(data);
});
child.on("close", (code) => (process.exitCode = code ?? 1));
`,
		{ mode: 0o755 },
	);
	writeFileSync(log, "");
	const { PATH, TMPDIR, SOLIDCRAFT, ENGINES_DIR } = process.env;
	const server = fork(join(REPOSITORY, "src/server.ts"), [], {
		detached: true,
		env: { PATH, TMPDIR, SOLIDCRAFT, ENGINES_DIR, HOME: join(folder, "home"), DATA_DIR: join(folder, "data"), PORT: "0", BROZZLE_DESKTOP: "1" },
		stdio: ["ignore", "ignore", openSync(join(dirname(log), "studio.log"), "w"), "ipc"],
	});
	const end = () => stop(server);
	signal.addEventListener("abort", end);
	try {
		const origin = `http://127.0.0.1:${(await once(server, "message", { signal }))[0]}`;
		const { cookie } = await signInOwner(server, origin);
		const post = async (path: string, body: object) => {
			const answer = await access(origin, path, body, cookie);
			if (!answer.ok) throw new Error(`${path}: ${await answer.text()}`);
			return answer.json();
		};
		const connected = await post("/api/claude-code", { action: "connect" });
		if (connected.step !== "connected") throw new Error(`The studio couldn't connect Claude Code: ${JSON.stringify(connected)}`);
		await post("/api/chat-model", { chat: { provider: "claude-code", model, effort } });
		const form = new FormData();
		form.set("id", crypto.randomUUID());
		form.set("text", `${brief}\n\n${ALONE} Save it.`);
		const sent = await fetch(`${origin}/api/messages`, { method: "POST", headers: { origin, cookie }, body: form, signal });
		if (!sent.ok) throw new Error(`The studio refused the brief: ${await sent.text()}`);
		const { chat } = (await sent.json()) as { chat: string };

		let answer = "";
		let saved: { design: string; version: number } | undefined;
		let problem: string | undefined;
		try {
			for await (const update of updates(`${origin}/api/events?chat=${chat}`, cookie, signal)) {
				for (const entry of update.entries) {
					if (entry.type === "result" && entry.saved) saved = entry.saved;
					if (entry.type === "assistant") answer = entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") || answer;
				}
				if (update.ask) problem = "It asked a question instead of finishing.";
				if (update.failure) problem = update.failure;
				if (problem || (!update.busy && answer)) break;
			}
		} catch (error) {
			if (!signal.aborted) throw error;
		}
		if (!saved) return { problem: problem ?? "It saved no design.", answer };
		// At the time limit the studio is gone with its group, but not its files.
		if (signal.aborted) return { problem: "It ran out of time.", answer };
		const designs = (await (await fetch(`${origin}/api/designs`, { headers: { cookie } })).json()) as Design[];
		const version = designs.find(({ id }) => id === saved.design)?.versions.find(({ number }) => number === saved.version);
		if (!version) throw new Error("The saved design is missing.");
		const file = await fetch(`${origin}/${version.stl}`, { headers: { cookie } });
		if (!file.ok) throw new Error(`The studio didn't give the STL: ${file.status}`);
		return { stl: Buffer.from(await file.arrayBuffer()), answer };
	} finally {
		signal.removeEventListener("abort", end);
		end();
	}
}

async function* updates(url: string, cookie: string, signal: AbortSignal): AsyncGenerator<ChatUpdate> {
	const response = await fetch(url, { headers: { cookie }, signal });
	let text = "";
	for await (const part of response.body!.pipeThrough(new TextDecoderStream())) {
		text += part;
		const events = text.split("\n\n");
		text = events.pop()!;
		for (const event of events) {
			const data = /^event: chat\ndata: (.*)$/s.exec(event)?.[1];
			if (data && data !== "null") yield JSON.parse(data) as ChatUpdate;
		}
	}
}

type CliEvent = { type: string; result?: string; num_turns?: number; total_cost_usd?: number; usage?: { output_tokens?: number } };
/** A program that was stopped can leave half a line. */
function eventsIn(log: string): CliEvent[] {
	return readFileSync(log, "utf8")
		.split("\n")
		.flatMap((line) => {
			try {
				return [JSON.parse(line) as CliEvent];
			} catch {
				return [];
			}
		});
}

/** One attempt in a folder of its own, outside the repository. Leaves `part.stl` and the log in `output`. */
export async function attempt(side: Side, brief: string, output: string, setup: Setup): Promise<Attempt> {
	mkdirSync(output, { recursive: true });
	const folder = mkdtempSync(join(tmpdir(), "design-"));
	const log = join(output, "log.jsonl");
	const limit = AbortSignal.timeout(setup.minutes * 60_000);
	const start = Date.now();
	try {
		const made = await (side === "brozzle" ? studio : plain)(brief, folder, log, setup, limit);
		// What is there at the time limit may be half done, so neither side gets credit for it.
		if (made.stl && !limit.aborted) writeFileSync(join(output, "part.stl"), made.stl);
		const problem = limit.aborted ? "It ran out of time." : made.problem;
		const results = eventsIn(log).filter(({ type }) => type === "result");
		const sum = (read: (event: CliEvent) => number | undefined) => results.reduce((all, event) => all + (read(event) ?? 0), 0);
		return {
			...(problem && { problem }),
			answer: made.answer,
			seconds: Math.round((Date.now() - start) / 1000),
			turns: sum((event) => event.num_turns),
			dollars: sum((event) => event.total_cost_usd),
			outputTokens: sum((event) => event.usage?.output_tokens),
		};
	} finally {
		rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
	}
}
