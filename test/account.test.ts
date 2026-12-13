// The ChatGPT sign-in with a made-up OpenAI.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createAccount } from "../src/account.ts";

const token = (plan: string) => `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: plan }, "https://api.openai.com/profile": { email: "someone@example.com" } })).toString("base64url")}.x`;

/** An OpenAI that hands out one code, and lets the test end the sign-in. */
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
				notify({ type: "device_code", verificationUri: "https://example.com/device", userCode: "ABCD-1234" });
			}),
	};
	const account = createAccount(models as never, valid);
	const next = () => new Promise<void>((resolve) => void account.onChange(resolve));
	return { account, next, logged, enter: (plan: string) => end.enter(plan), fail: (error: Error) => end.fail(error) };
}

test("a code is shown until it is entered, also after the page is opened again", async (t) => {
	const { account, next, enter } = openai(t);
	await account.check();
	assert.deepEqual(account.get(), { signedIn: false });
	await account.signIn();
	assert.deepEqual(account.get().code, { url: "https://example.com/device", value: "ABCD-1234" });
	await account.check();
	assert.ok(account.get().code);
	const changed = next();
	enter("plus");
	await changed;
	await new Promise(setImmediate);
	assert.deepEqual(account.get(), { signedIn: true });
});

test("an expired code can be asked for again", async (t) => {
	const { account, logged } = openai(t, 20);
	await account.check();
	await account.signIn();
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.deepEqual(account.get(), { signedIn: false, error: "expired" });
	await account.signIn();
	assert.ok(account.get().code && !account.get().error);
	assert.ok(logged.length && !logged.join().includes("ABCD"));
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
	assert.ok(account.get().signedIn && account.get().code);
	fail(new Error("no"));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(account.get(), { signedIn: true, error: "failed" });
});
