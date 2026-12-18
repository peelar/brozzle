// Runs the studio of studio.ts in a process of its own and talks to it.
import { type ChildProcess, fork } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 10): Promise<T> {
	for (let n = 0; n < seconds * 10; n++) {
		const value = await read();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`Timed out waiting until ${what}`);
}

/** Its data outlives its process: `open` again after `kill` finds what was there. */
export function createStudio() {
	const data = mkdtempSync(join(tmpdir(), "studio-"));
	let studio: ChildProcess | undefined;
	let calls = 0;
	return {
		data,
		async open(this: void, env: Record<string, string>): Promise<void> {
			const child = fork(new URL("studio.ts", import.meta.url), { env: { ...process.env, DATA_DIR: data, POLL_MS: "200", ...env } });
			studio = child;
			await new Promise<void>((resolve, reject) => {
				child.once("message", () => resolve());
				child.once("exit", (code) => reject(new Error(`The studio exited with ${code}`)));
			});
		},
		async kill(this: void): Promise<void> {
			if (!studio || studio.exitCode !== null || studio.signalCode !== null) return;
			const gone = new Promise((resolve) => studio!.once("exit", resolve));
			studio.kill("SIGKILL");
			await gone;
		},
		ask<T>(this: void, name: string, args: object = {}): Promise<T> {
			const id = ++calls;
			const asked = studio!;
			return new Promise((resolve) => {
				const listen = (message: { id: number; result: T }) => {
					if (message.id !== id) return;
					asked.off("message", listen);
					resolve(message.result);
				};
				asked.on("message", listen);
				asked.send({ id, name, args });
			});
		},
	};
}
