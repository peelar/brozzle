import { fork, spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** True when running inside a `bun compile` standalone executable. */
export const COMPILED = import.meta.url.startsWith("file:///$bunfs/");

/** Root holding `web/dist` and `engines/`. In a compiled binary at `<root>/bin/brozzle-studio`, that is one level up. */
export const STUDIO_ROOT = COMPILED ? resolve(dirname(process.execPath), "..") : fileURLToPath(new URL("..", import.meta.url));

export type WorkerRole = "workspace" | "sandbox" | "slicer";

export function spawnWorker(
	role: WorkerRole,
	moduleUrl: URL,
	options: {
		env?: NodeJS.ProcessEnv;
		execArgv?: string[];
		stdio?: StdioOptions;
		serialization?: "json" | "advanced";
	} = {},
): ChildProcess {
	if (!COMPILED) return fork(moduleUrl, [], options);
	return spawn(process.execPath, [`--brozzle-worker=${role}`], {
		env: options.env,
		stdio: options.stdio ?? ["ignore", "inherit", "inherit", "ipc"],
		serialization: options.serialization,
	});
}
