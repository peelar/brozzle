// The ChatGPT sign-in against a made-up OpenAI, with a real callback port and real ID-token signatures.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { get } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test, type TestContext } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { OtlpLogger } from "effect/observability";
import { until } from "./driver.ts";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "account-")));
process.env.POSTHOG_REGION = "us";
process.env.POSTHOG_PROJECT_TOKEN = "phc_fake_project";
const batches: OtlpLogger.LogsData[] = [];
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
	if (!url.endsWith(".i.posthog.com/i/v1/logs")) return nativeFetch(input, init);
	const request = new Request(input, init);
	assert.equal(url, "https://us.i.posthog.com/i/v1/logs");
	assert.equal(request.headers.get("authorization"), "Bearer phc_fake_project");
	batches.push(await request.json());
	return Response.json({});
};
const posthog = globalThis.fetch;
const { createAccount } = await import("../src/account.ts");
const { chatgptProvider, CHATGPT, CODEX, FileCredentialStore } = await import("../src/auth.ts");
const { registration } = await import("../src/chatgpt.ts");
const { closeDiagnostics } = await import("../src/diagnostics.ts");
after(closeDiagnostics);

const openaiKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const strangerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...openaiKey.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
function idToken(claims: object, key = openaiKey.privateKey) {
	const signed = `${part({ alg: "RS256", kid: "k1" })}.${part(claims)}`;
	return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), key).toString("base64url")}`;
}

/** The browser coming back. fetch is OpenAI's here. */
const visit = (url: string) =>
	new Promise<{ status: number; text: string }>((resolve, reject) =>
		get(url, (response) => {
			let text = "";
			response.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: response.statusCode!, text }));
		}).once("error", reject),
	);

beforeEach(() => {
	for (const file of ["auth.json", "chatgpt.json"]) rmSync(join(data, file), { force: true });
});

type Grant = { scope?: string; sub?: string; nonce?: string; key?: typeof openaiKey.privateKey; issued?: string };

/** OpenAI's token, key and revocation endpoints. `grant` shapes the next token answer. */
function openai(t: TestContext, grant: Grant = {}) {
	const asked: { url: string; body: URLSearchParams }[] = [];
	const nonces = new Map<string, string>();
	let revocation = 200;
	t.mock.method(console, "error", () => {});
	t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith(".i.posthog.com/i/v1/logs")) return posthog(input, init);
		const body = new URLSearchParams(init?.body as URLSearchParams | undefined);
		asked.push({ url, body });
		if (url.endsWith("/jwks.json")) return Response.json({ keys: [jwk] });
		if (url.endsWith("/revoke")) return new Response(null, { status: revocation });
		const clientId = body.get("client_id")!;
		return Response.json({
			access_token: "access-" + clientId,
			refresh_token: "refresh-" + clientId,
			id_token: idToken(
				{
					iss: "https://auth.openai.com",
					aud: clientId,
					sub: grant.sub ?? "user-1",
					email: "someone@example.com",
					exp: Date.now() / 1000 + 3600,
					nonce: grant.nonce ?? nonces.get(body.get("redirect_uri")!),
				},
				grant.key,
			),
			expires_in: 3600,
			scope: grant.scope ?? "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
		});
	});
	const credentials = new FileCredentialStore();
	const models = createModels({ credentials });
	models.setProvider(openaiProvider());
	models.setProvider(openaiCodexProvider());
	const logins: string[] = [];
	const account = createAccount(models, undefined, async (browser) => {
		logins.push(browser);
		await credentials.delete(CODEX);
	});
	/** Opens a sign-in in this browser and returns where ChatGPT would send it back. */
	const open = async (browser: string, another = false) => {
		await account.signIn(browser, another);
		const link = new URL(account.get(browser).link!);
		const redirect = link.searchParams.get("redirect_uri")!;
		nonces.set(redirect, link.searchParams.get("nonce")!);
		const back = (query: Record<string, string>) => `${redirect}?${new URLSearchParams({ state: link.searchParams.get("state")!, ...query })}`;
		return { link, redirect, back };
	};
	const settled = () => new Promise<void>((resolve) => void account.onChange(() => !account.busy() && resolve()));
	return { account, credentials, asked, logins, open, settled, revokeWith: (status: number) => (revocation = status) };
}

test("the first sign-in registers Brozzle, and ChatGPT's redirect to the studio's own port finishes it", async (t) => {
	const { account, credentials, asked, logins, open, settled } = openai(t);
	await credentials.modify(CODEX, async () => ({ type: "oauth", access: "x.e30.x", refresh: "old", expires: Date.now() + 1e6 }));
	await account.check();
	assert.deepEqual(account.get(), { signedIn: true, legacy: true });

	const laptop = await open("laptop");
	const phone = await open("phone");
	assert.equal(laptop.link.origin + laptop.link.pathname, "https://auth.openai.com/api/accounts/authorize");
	assert.equal(laptop.link.searchParams.get("client_id"), "dynamic_agent_client");
	assert.equal(laptop.link.searchParams.get("agent_name_hint"), "Brozzle");
	assert.equal(laptop.link.searchParams.get("ext_agent_host_id"), "urn:uuid:" + readFileSync(join(data, "device-id"), "utf8"));
	assert.equal(laptop.link.searchParams.get("scope"), "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct");
	assert.match(laptop.redirect, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
	assert.notEqual(laptop.redirect, phone.redirect, "each sign-in has its own port, so both are open at once");

	// A stray request with another state doesn't end it.
	assert.equal((await visit(laptop.back({}).replace(/state=[^&]+/, "state=other"))).status, 404);
	const done = settled();
	assert.match((await visit(laptop.back({ code: "secret", client_id: "oaiapp_1" }))).text, /You can close this tab/);
	await done;

	const exchange = asked.find(({ body }) => body.get("grant_type") === "authorization_code")!.body;
	assert.equal(exchange.get("client_id"), "oaiapp_1");
	assert.equal(exchange.get("code"), "secret");
	assert.equal(exchange.get("redirect_uri"), laptop.redirect);
	assert.equal(exchange.get("resource"), "https://api.openai.com/v1");
	assert.ok(exchange.get("code_verifier"));
	assert.deepEqual(account.get("laptop"), { signedIn: true, email: "someone@example.com" });
	assert.deepEqual(account.get("phone"), account.get("laptop"), "the first to finish ends the other");
	assert.deepEqual(logins, ["laptop"]);
	assert.equal(chatgptProvider(), CHATGPT);
	assert.equal(await credentials.read(CODEX), undefined);
	const stored = (await credentials.read(CHATGPT)) as Record<string, unknown>;
	assert.deepEqual([stored.access, stored.refresh, stored.clientId], ["access-oaiapp_1", "refresh-oaiapp_1", "oaiapp_1"]);
	assert.ok((stored.expires as number) > Date.now() + 50 * 60_000);
	// pi-ai renews and uses it as before.
	const models = createModels({ credentials });
	models.setProvider(openaiProvider());
	assert.equal((await models.getAuth(CHATGPT))?.auth.apiKey, "access-oaiapp_1");
	assert.deepEqual({ ...registration(), idToken: undefined }, { clientId: "oaiapp_1", subject: "user-1", email: "someone@example.com", idToken: undefined });
});

test("a phone finishes with the address it was sent to, and only that browser can", async (t) => {
	const { account, open, settled } = openai(t);
	const phone = await open("phone");
	const port = new URL(phone.redirect).port;
	const address = phone.back({ code: "secret", client_id: "oaiapp_2" });
	assert.throws(() => account.finish("laptop", address), /is over/);
	assert.throws(() => account.finish("phone", address.replace(port, "1455")), new RegExp(`starts with http://127.0.0.1:${port}\\.`));
	assert.throws(() => account.finish("phone", address.replace(/state=[^&]+/, "state=other")), /another sign-in/);
	assert.throws(() => account.finish("phone", address.replace("code=secret&", "")), /missing/);
	assert.ok(account.get("phone").link, "a wrong address leaves the sign-in open");
	const done = settled();
	account.finish("phone", ` ${address}\n`);
	await done;
	assert.equal(account.get("phone").signedIn, true);
	assert.equal(registration()?.clientId, "oaiapp_2");

	const records = await until("PostHog receives the result of the pasted callback", async () => {
		const records = batches
			.flatMap(({ resourceLogs }) => resourceLogs.flatMap(({ scopeLogs }) => scopeLogs.flatMap(({ logRecords }) => logRecords ?? [])))
			.filter(({ body }) => body?.stringValue === "chatgpt.sign_in")
			.map(({ attributes }) => Object.fromEntries(attributes.map(({ key, value }) => [key, value.stringValue])));
		const finished = records.find(({ stage, method, outcome }) => stage === "finished" && method === "paste" && outcome === "connected");
		if (finished) return records.filter(({ attempt_id }) => attempt_id === finished.attempt_id);
	});
	assert.deepEqual(
		records.map(({ stage }) => stage),
		["link_ready", "callback_rejected", "callback_rejected", "callback_rejected", "callback_accepted", "finished"],
	);
	assert.doesNotMatch(JSON.stringify(batches), /someone@example|127\.0\.0\.1|auth\/callback|secret|oaiapp_|phc_fake_project/);
});

test("signing in again reuses the registration, and signing out revokes the session but keeps it", async (t) => {
	const { account, asked, open, settled, revokeWith } = openai(t);
	let done = settled();
	account.finish("a", (await open("a")).back({ code: "one", client_id: "oaiapp_3" }));
	await done;
	const { idToken } = registration()!;

	const again = await open("a");
	assert.equal(again.link.searchParams.get("client_id"), "oaiapp_3");
	assert.equal(again.link.searchParams.get("agent_name_hint"), null);
	assert.equal(again.link.searchParams.get("login_hint"), "someone@example.com");
	assert.equal(again.link.searchParams.get("id_token_hint"), idToken);
	done = settled();
	// A returning sign-in may leave the client ID out.
	account.finish("a", again.back({ code: "two" }));
	await done;
	assert.equal(asked.findLast(({ body }) => body.get("code") === "two")!.body.get("client_id"), "oaiapp_3");
	assert.equal(account.get("a").signedIn, true);

	await account.signOut();
	const revocation = asked.find(({ url }) => url.endsWith("/revoke"))!.body;
	assert.deepEqual(Object.fromEntries(revocation), { token: "refresh-oaiapp_3", token_type_hint: "refresh_token", client_id: "oaiapp_3" });
	assert.deepEqual(account.get("a"), { signedIn: false, email: "someone@example.com" });
	assert.deepEqual(registration(), { clientId: "oaiapp_3", subject: "user-1", email: "someone@example.com" });
	const after = await open("a");
	assert.equal(after.link.searchParams.get("client_id"), "oaiapp_3");
	assert.equal(after.link.searchParams.get("id_token_hint"), null, "no hint after signing out");

	// Another account registers Brozzle again.
	await account.signIn("b", true);
	assert.equal(new URL(account.get("b").link!).searchParams.get("client_id"), "dynamic_agent_client");

	revokeWith(400);
	await account.signOut();
	assert.equal(account.get().error, undefined, "nothing to revoke when signed out");
});

test("a sign-out ChatGPT doesn't confirm says so", async (t) => {
	const { account, open, settled, revokeWith } = openai(t);
	const done = settled();
	account.finish("a", (await open("a")).back({ code: "one", client_id: "oaiapp_4" }));
	await done;
	revokeWith(400);
	await account.signOut();
	assert.deepEqual(account.get(), { signedIn: false, email: "someone@example.com", error: "unrevoked" });
});

test("a studio signed in by pi-ai's flow signs in again with the client ID it was issued", async (t) => {
	const { account, credentials, open } = openai(t);
	await credentials.modify(CHATGPT, async () => ({ type: "oauth", access: "a", refresh: "r", expires: Date.now() + 1e6, clientId: "oaiapp_old" }));
	await account.check();
	assert.deepEqual(account.get(), { signedIn: true });
	assert.equal((await open("a")).link.searchParams.get("client_id"), "oaiapp_old");
});

for (const [name, grant, expected] of [
	["an ID token signed by someone else", { key: strangerKey.privateKey }, "failed"],
	["an ID token for another sign-in", { nonce: "replayed" }, "failed"],
	["a grant without the plan", { scope: "openid profile email offline_access" }, "declined"],
] as const) {
	test(`${name} saves nothing`, async (t) => {
		const { account, credentials, open, settled } = openai(t, grant);
		await account.check();
		const done = settled();
		account.finish("a", (await open("a")).back({ code: "c", client_id: "oaiapp_5" }));
		await done;
		assert.deepEqual(account.get("a"), { signedIn: false, error: expected });
		assert.equal(await credentials.read(CHATGPT), undefined);
		// The registration was issued all the same, so the next sign-in doesn't make another.
		assert.deepEqual(registration(), { clientId: "oaiapp_5" });
		const again = (await open("a")).link.searchParams;
		assert.equal(again.get("client_id"), "oaiapp_5");
		assert.equal(again.get("prompt"), expected === "declined" ? "consent" : null);
	});
}

test("a declined registration starts afresh", async (t) => {
	const { account, open, settled } = openai(t);
	const done = settled();
	account.finish("a", (await open("a")).back({ error: "access_denied" }));
	await done;
	assert.equal(account.get("a").error, "declined");
	assert.equal(registration(), undefined);
	const again = await open("a");
	assert.equal(again.link.searchParams.get("client_id"), "dynamic_agent_client");
	assert.equal(account.get("a").error, undefined);
});

test("an expired sign-in can be started again", async (t) => {
	openai(t);
	const account = createAccount({ getAuth: async () => undefined }, 30);
	await account.check();
	await account.signIn("a");
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.deepEqual(account.get("a"), { signedIn: false, error: "expired" });
	await account.signIn("a");
	assert.ok(account.get("a").link && !account.get("a").error);
});
