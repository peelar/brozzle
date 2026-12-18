// The ChatGPT sign-in with a made-up OpenAI.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "account-")));
const { createAccount } = await import("../src/account.ts");
const { chatgptProvider, CHATGPT, CODEX, FileCredentialStore } = await import("../src/auth.ts");

const token = (plan: string) =>
	`x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: plan }, "https://api.openai.com/profile": { email: "someone@example.com" } })).toString("base64url")}.x`;

const LINK = "https://example.com/authorize?state=abc";

/** An OpenAI that hands out one link, and lets the test end the sign-in. */
function openai(t: TestContext, valid?: number) {
	let plan: string | undefined;
	let end = { enter: (_plan: string) => {}, fail: (_error: Error) => {} };
	const logged: string[] = [];
	t.mock.method(console, "error", (...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
	const models = {
		getAuth: async () => (plan ? { auth: { apiKey: token(plan) } } : undefined),
		login: (_provider: string, _type: string, { signal, notify }: any) =>
			new Promise<void>((resolve, reject) => {
				end = { enter: (entered) => ((plan = entered), resolve()), fail: reject };
				signal.addEventListener("abort", () => reject(signal.reason));
				notify({ type: "auth_url", url: LINK });
			}),
	};
	const account = createAccount(models as never, valid);
	const next = () => new Promise<void>((resolve) => void account.onChange(resolve));
	return { account, next, logged, enter: (plan: string) => end.enter(plan), fail: (error: Error) => end.fail(error) };
}

test("a link is shown until it is used, also after the page is opened again", async (t) => {
	const { account, next, enter } = openai(t);
	await account.check();
	assert.deepEqual(account.get(), { signedIn: false });
	await account.signIn();
	assert.equal(account.get().link, LINK);
	await account.check();
	assert.ok(account.get().link);
	const changed = next();
	enter("plus");
	await changed;
	await new Promise(setImmediate);
	assert.deepEqual(account.get(), { signedIn: true });
});

test("an expired sign-in can be started again", async (t) => {
	const { account, logged } = openai(t, 20);
	await account.check();
	await account.signIn();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.deepEqual(account.get(), { signedIn: false, error: "expired" });
	await account.signIn();
	assert.ok(account.get().link && !account.get().error);
	assert.ok(logged.length);
});

test("a failure says so without logging what OpenAI answered", async (t) => {
	const { account, fail, logged } = openai(t);
	await account.check();
	await account.signIn();
	fail(new Error("refused for code ABCD-1234"));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(account.get(), { signedIn: false, error: "failed" });
	assert.ok(!logged.join().includes("ABCD"));
});

test("a free account isn't signed in, and nobody is told whose it is", async (t) => {
	const { account, enter } = openai(t);
	await account.check();
	await account.signIn();
	enter("free");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(account.get(), { signedIn: false, error: "free" });
});

test("a failed change of account leaves the old one signed in", async (t) => {
	const { account, enter, fail } = openai(t);
	await account.signIn();
	enter("plus");
	await new Promise((resolve) => setTimeout(resolve, 20));
	await account.signIn();
	assert.ok(account.get().signedIn && account.get().link);
	fail(new Error("no"));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(account.get(), { signedIn: true, error: "failed" });
});

test("another sign-in on the same computer is named as what is in the way", async (t) => {
	const { account, fail } = openai(t);
	await account.check();
	await account.signIn();
	fail(new Error("Port 1455 is in use, probably by an unfinished login"));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(account.get(), { signedIn: false, error: "busy" });
});

test("a phone finishes the sign-in with the address it was sent to, and only that browser can", async (t) => {
	const isFree = await new Promise((resolve) => {
		const probe = createServer()
			.once("error", () => resolve(false))
			.listen(1455, "127.0.0.1", () => probe.close(() => resolve(true)));
	});
	if (!isFree) return t.skip("port 1455 is in use");
	const credentials = new FileCredentialStore();
	const stored = { type: "oauth", access: token("plus"), refresh: "old", expires: Date.now() + 1e6 } as const;
	await credentials.modify(CODEX, async () => stored);
	assert.equal(chatgptProvider(), CODEX);

	const asked: URLSearchParams[] = [];
	t.mock.method(globalThis, "fetch", async (_url: string, { body }: { body: URLSearchParams }) => {
		asked.push(body);
		return Response.json({ access_token: token("plus"), refresh_token: "new", id_token: "x", expires_in: 3600, scope: "openid chatgpt.tokens.use.direct" });
	});
	const models = createModels({ credentials });
	models.setProvider(openaiProvider());
	const account = createAccount(models, undefined, () => credentials.delete(CODEX));
	await account.signIn("phone");
	const link = new URL(account.get("phone").link!);
	assert.equal(link.searchParams.get("agent_name_hint"), "Brozzle");
	const device = link.searchParams.get("ext_agent_host_id");
	assert.equal(device, "urn:uuid:" + readFileSync(join(data, "device-id"), "utf8"));
	assert.equal(account.get("laptop").link, undefined);

	const address = `http://127.0.0.1:1455/auth/callback?code=secret&client_id=issued&state=${link.searchParams.get("state")}`;
	assert.throws(() => account.finish("laptop", address), /is over/);
	assert.throws(() => account.finish("phone", "https://example.com/auth/callback?code=secret"), /starts with/);
	assert.throws(() => account.finish("phone", address.replace(/state=.*/, "state=other")), /another sign-in/);
	assert.throws(() => account.finish("phone", address.replace("code=secret&", "")), /missing/);
	assert.ok(account.get("phone").link, "a wrong address leaves the sign-in open");

	const done = new Promise<void>((resolve) => void account.onChange(() => account.get().signedIn && resolve()));
	account.finish("phone", ` ${address}\n`);
	await done;
	assert.equal(asked[0]!.get("code"), "secret");
	assert.equal(asked[0]!.get("client_id"), "issued");
	assert.equal(chatgptProvider(), CHATGPT);
	assert.equal((await credentials.read(CHATGPT))?.type, "oauth");
	assert.equal(await credentials.read(CODEX), undefined);
	assert.deepEqual(account.get("phone"), { signedIn: true });
});
