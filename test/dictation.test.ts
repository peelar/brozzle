import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ChatGPT dictation uses the current workspace login and redacts provider errors", async (t) => {
	const data = mkdtempSync(join(tmpdir(), "dictation-"));
	process.env.DATA_DIR = data;
	t.after(() => rmSync(data, { recursive: true, force: true }));
	const { transcribe } = await import("../src/dictation.ts");
	const account = crypto.randomUUID();
	const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url");
	const key = "test." + claims + ".test";
	const models = { getAuth: async () => ({ auth: { apiKey: key } }) } as never;
	const audio = new Blob(["clip"], { type: "audio/mp4;codecs=mp4a.40.2" });
	let calls = 0;
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls++;
		assert.equal(url, "https://chatgpt.com/backend-api/transcribe");
		assert.equal(init.redirect, "error");
		const headers = new Headers(init.headers);
		assert.equal(headers.get("authorization"), "Bearer " + key);
		assert.equal(headers.get("chatgpt-account-id"), account);
		const form = init.body as FormData;
		assert.deepEqual([...form.keys()], ["file"]);
		const file = form.get("file") as File;
		assert.equal(file.name, "audio.m4a");
		assert.equal(await file.text(), "clip");
		return calls === 1 ? Response.json({ text: "  Make a box  " }) : new Response(key, { status: 401 });
	});
	const run = (clip: Blob) => transcribe(clip, models, new AbortController().signal);
	await assert.rejects(run(new Blob(["bad"], { type: "text/html" })), /supported browser/);
	assert.equal(calls, 0);
	assert.deepEqual(await run(audio), { text: "Make a box" });
	await assert.rejects(run(audio), (e: Error) => e.message.includes("ChatGPT") && !e.message.includes(key));
});
