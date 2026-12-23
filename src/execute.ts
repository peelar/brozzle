import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DATA_DIR } from "./auth.ts";
import { spawnWorker } from "./runtime.ts";

let database: DatabaseSync | undefined;
const running = new Set<string>();
/** How long a program of a studio chat may run. Comparing slices of one part can take minutes. */
export const CHAT_PROGRAM_MS = 10 * 60_000;

// Reserve the invocation before any side effects. An interrupted request is never replayed implicitly.
export async function execute(
	agent: string,
	document: string,
	request: string,
	code: string,
	methods: string[],
	dispatch: (method: string, args: unknown[], signal: AbortSignal) => Promise<unknown>,
	cancel: AbortSignal,
	timeoutMs = 120000,
) {
	const session = agent + "/" + document;
	if (running.has(session)) throw new Error("Document busy. Wait for its current operation to finish.");
	if (running.size >= 4) throw new Error("Workspace busy. Try again shortly.");
	if (!database) {
		database = new DatabaseSync(join(DATA_DIR, "executions.sqlite"));
		database.exec("CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, created INTEGER NOT NULL)");
	}
	const id = createHash("sha256")
		.update(agent + "/" + request)
		.digest("hex");
	if (!database.prepare("INSERT OR IGNORE INTO calls VALUES (?, ?)").run(id, Date.now()).changes)
		throw new Error("Already submitted. Inspect the document, versions and queue before issuing another request.");
	const child = spawnWorker("sandbox", new URL("sandbox.ts", import.meta.url), {
		env: {},
		execArgv: ["--max-old-space-size=96", "--disable-proto=throw"],
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	running.add(session);
	const controller = new AbortController();
	const timeout = AbortSignal.timeout(timeoutMs);
	const signal = AbortSignal.any([cancel, controller.signal, timeout]);
	let pending: Promise<void> | undefined;
	try {
		return await new Promise<unknown>((resolve, reject) => {
			let calls = 0;
			const abort = () => reject(new Error(timeout.aborted ? "Program timed out" : "Program cancelled"));
			if (signal.aborted) return abort();
			signal.addEventListener("abort", abort, { once: true });
			child.once("error", reject);
			child.once("exit", () => reject(new Error("Interpreter stopped or exceeded its memory limit")));
			child.on(
				"message",
				({
					done,
					result,
					method,
					args,
				}: {
					done?: boolean;
					result: { ok: boolean; value: unknown; error: { message: string } };
					method: string;
					args: unknown[];
				}) => {
					if (pending) return reject(new Error("Await every operation"));
					if (done) return result.ok ? resolve(result.value ?? null) : reject(new Error(result.error.message));
					if (++calls > 150 || !methods.includes(method) || !Array.isArray(args)) return reject(new Error("Operation not permitted or limit exceeded"));
					const send = (answer: object) => {
						if (signal.aborted) return;
						if (JSON.stringify(answer).length > 1000000) return reject(new Error("Operation returned too much data"));
						child.send(answer);
					};
					pending = dispatch(method, args, signal)
						.then(
							(value) => send({ value }),
							(error) => send({ error: String(error.message ?? error).slice(0, 8000) }),
						)
						.catch(reject)
						.finally(() => {
							pending = undefined;
						});
				},
			);
			// Let the host's AbortSignal.timeout fire first so callers see TimeoutError rather than an opaque cancellation.
			child.send({ code, methods, timeoutMs: timeoutMs + 1000 });
		});
	} finally {
		controller.abort();
		child.kill("SIGKILL");
		await pending;
		running.delete(session);
	}
}
