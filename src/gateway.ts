import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerWorkspace, root } from "./accounts.ts";
import { spawnWorker } from "./runtime.ts";

export const directory = (id: string) => join(root, "workspaces", id);

// One process owns the studio SQLite handle, print tasks and live CAD documents of each workspace.
// Socket names are short for macOS. Their parent has mode 0700 and is never served over HTTP.
const sockets = mkdtempSync(join(tmpdir(), "br-"));
const workers = new Map<string, { child: ChildProcess; ready: Promise<string> }>();
let stopping = false;
let next = 0;
export function worker(id: string, origin: string): Promise<string> {
	const running = workers.get(id);
	if (running) return running.ready;
	if (stopping) throw new Error("Closing");
	const socket = join(sockets, String(++next));
	const env: NodeJS.ProcessEnv = { WORKSPACE_SOCKET: socket, DATA_DIR: directory(id), ORIGIN: origin };
	for (const key of [
		"PATH",
		"TMPDIR",
		"NODE_EXTRA_CA_CERTS",
		"ENGINES_DIR",
		"SOLIDCRAFT",
		"OPENAI_BASE_URL",
		"OPENAI_MODEL",
		"AGENT_MODEL",
		"LAN_PRINTERS",
		"WEB_SEARCH",
		"POLL_MS",
		"CONFIRM_MS",
		"APPROVAL_VALID_MS",
		"POSTHOG_PROJECT_TOKEN",
		"POSTHOG_REGION",
		"BROZZLE_REVISION",
	]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	env.HOME = directory(id);
	// Only the Claude Code process uses the host's home. Studio data stays workspace-local.
	env.CLAUDE_HOST_HOME = process.env.HOME;
	const child = spawnWorker("workspace", new URL("workspace.ts", import.meta.url), { env, execArgv: [] });
	const ready = new Promise<string>((resolve, reject) => {
		const timer = setTimeout(() => child.kill(), 60000);
		child.once("message", () => {
			clearTimeout(timer);
			resolve(socket);
		});
		child.once("error", reject);
		child.once("exit", () => {
			clearTimeout(timer);
			workers.delete(id);
			reject(new Error("Workspace stopped"));
			if (!stopping) setTimeout(() => void worker(id, origin).catch(() => {}), 5000).unref();
		});
	});
	workers.set(id, { child, ready });
	return ready;
}

export function resume(origin: string) {
	const id = ownerWorkspace();
	if (id && existsSync(join(directory(id), "studio.sqlite"))) void worker(id, origin).catch(() => {});
}

export async function shutdown() {
	stopping = true;
	await Promise.all(
		[...workers.values()].map(async ({ child }) => {
			const closed = once(child, "exit");
			child.kill();
			await closed;
		}),
	);
	rmSync(sockets, { recursive: true, force: true });
}

/** Asks a workspace for JSON as the studio itself, such as its projects for a shared project page. With `body`, it posts it. */
export async function ask<T>(id: string, origin: string, path: string, body?: object): Promise<T> {
	const socketPath = await worker(id, origin);
	return new Promise<T>((resolve, reject) => {
		const data = body && JSON.stringify(body);
		const headers = {
			host: new URL(origin).host,
			"x-brozzle-origin": origin,
			...(data && { origin, "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) }),
		};
		const call = request({ socketPath, path, method: body ? "POST" : "GET", headers, agent: false }, (answer) => {
			let body = "";
			answer
				.setEncoding("utf8")
				.on("data", (part) => (body += part))
				.on("error", reject)
				.on("end", () => {
					if (answer.statusCode !== 200) return reject(new Error(`Workspace answered ${answer.statusCode}`));
					try {
						resolve(JSON.parse(body));
					} catch (error) {
						reject(error);
					}
				});
		});
		call.on("error", reject).end(data);
	});
}

export type AgentAccess = { id: string; name: string; print: boolean; workspace: boolean };

export async function forward(req: IncomingMessage, res: ServerResponse, origin: string, id: string, session: string, agent?: AgentAccess) {
	const socketPath = await worker(id, origin);
	if (res.destroyed) return;
	const path = new URL(req.url!, origin);
	// Without keep-alive the workspace closes the connection with its answer. A write that is still to come then fails, and the
	// answer is lost, also that of a message or an approval that went through. With it, this side closes, once it has the answer.
	const headers: Record<string, string> = { host: path.host, connection: "keep-alive", "x-brozzle-origin": origin, "x-brozzle-session": session };
	for (const key of ["accept", "accept-encoding", "content-type", "content-length", "origin", "mcp-protocol-version"]) {
		const value = req.headers[key];
		if (typeof value === "string") headers[key] = value;
	}
	if (agent) headers["x-brozzle-agent"] = Buffer.from(JSON.stringify(agent)).toString("base64url");
	const stream = request({ socketPath, path: agent ? path.pathname : path.pathname + path.search, method: req.method, headers, agent: false }, (upstream) => {
		const answer: OutgoingHttpHeaders = { ...upstream.headers, "cache-control": "private, no-store" };
		// These describe the connection to the workspace, not the one to the browser.
		delete answer.connection;
		delete answer["keep-alive"];
		res.writeHead(upstream.statusCode!, answer);
		upstream.on("error", () => res.destroy()).pipe(res);
	});
	stream.on("error", () => {
		if (res.headersSent) res.destroy();
		else res.writeHead(503).end('{"error":"Workspace unavailable"}');
	});
	res.once("close", () => {
		stream.destroy();
		// A refused upload is read to its end, or the browser would lose the answer the same way.
		req.unpipe(stream).resume();
	});
	req.pipe(stream);
}
