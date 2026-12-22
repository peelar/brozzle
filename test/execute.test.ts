import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const data = mkdtempSync(join(tmpdir(), "execute-"));
process.env.DATA_DIR = data;
const { execute } = await import("../src/execute.ts");

describe("program execution timeouts and cancellation", () => {
	after(() => rmSync(data, { recursive: true, force: true }));

	it("aborts a slow host call with TimeoutError and reports a timeout", async () => {
		let started = false;
		let reason: unknown;
		await assert.rejects(
			execute(
				"agent",
				"doc",
				"req-timeout",
				"return await studio.wait({})",
				["studio.wait"],
				(_method, _args, signal) =>
					new Promise((_, reject) => {
						started = true;
						signal.addEventListener(
							"abort",
							() => {
								reason = signal.reason;
								reject(signal.reason);
							},
							{ once: true },
						);
					}),
				new AbortController().signal,
				1500,
			),
			/Program timed out/,
		);
		assert.equal(started, true);
		assert.equal((reason as { name?: unknown } | undefined)?.name, "TimeoutError");
	});

	it("distinguishes caller cancellation from a timeout", async () => {
		const cancel = new AbortController();
		let reason: unknown;
		await assert.rejects(
			execute(
				"agent",
				"doc",
				"req-cancel",
				"return await studio.wait({})",
				["studio.wait"],
				(_method, _args, signal) =>
					new Promise((_, reject) => {
						signal.addEventListener(
							"abort",
							() => {
								reason = signal.reason;
								reject(signal.reason);
							},
							{ once: true },
						);
						setTimeout(() => cancel.abort(), 50);
					}),
				cancel.signal,
				5000,
			),
			/Program cancelled/,
		);
		assert.notEqual((reason as { name?: unknown } | undefined)?.name, "TimeoutError");
	});
});
