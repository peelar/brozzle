import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "providers-")));
const api = createServer(async (request, response) => {
	if (request.headers.authorization !== "Bearer sk-test-key") {
		response.writeHead(401).end("{}");
		return;
	}
	if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "api-model-a" }, { id: "gpt-5.6-sol" }] }));
	response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const address = api.address();
assert.ok(address && typeof address !== "string");
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
process.env.OPENAI_MODEL = "api-model-a";

const { CHATGPT, FileCredentialStore } = await import("../src/auth.ts");
const { CHATGPT_PROVIDER, OPENAI_API_PROVIDER, createChatGptProvider, createOpenAiApiProvider, createProviderRegistry } = await import("../src/providers.ts");

test("ChatGPT and OpenAI API providers connect and disconnect independently and offer combined models", async (t) => {
	t.after(() => {
		api.closeAllConnections();
		api.close();
		rmSync(data, { recursive: true, force: true });
	});

	const credentials = new FileCredentialStore();
	const models = createModels({ credentials });
	const chatgpt = createChatGptProvider(models);
	const openaiApi = createOpenAiApiProvider();
	const registry = createProviderRegistry([chatgpt, openaiApi]);
	registry.registerAll(models);

	// 1. Neither connected initially.
	await registry.checkAll(models);
	assert.equal(registry.isSignedIn(), false);
	assert.deepEqual(
		registry.account().providers.map((p) => [p.id, p.connected]),
		[
			[CHATGPT_PROVIDER, false],
			[OPENAI_API_PROVIDER, false],
		],
	);

	// 2. Connect ChatGPT OAuth.
	const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } })).toString("base64url");
	await credentials.modify(CHATGPT, async () => ({ type: "oauth", access: `x.${claims}.x`, refresh: "r", expires: Date.now() + 3600_000 }));
	await registry.checkAll(models);
	assert.equal(registry.isSignedIn(), true);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.id),
		[CHATGPT_PROVIDER],
	);

	// 3. Connect OpenAI API key alongside ChatGPT: both stay connected and both offer models.
	await openaiApi.connectKey!("sk-test-key", models);
	assert.equal(registry.isSignedIn(), true);
	assert.deepEqual(
		registry.account().providers.map((p) => [p.id, p.connected]),
		[
			[CHATGPT_PROVIDER, true],
			[OPENAI_API_PROVIDER, true],
		],
	);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.id),
		[CHATGPT_PROVIDER, OPENAI_API_PROVIDER],
	);
	const offered = registry.offered(models);
	assert.ok(offered.some((m) => m.provider === CHATGPT_PROVIDER && m.id === "gpt-6.2-sol"));
	assert.ok(offered.some((m) => m.provider === OPENAI_API_PROVIDER && m.id === "api-model-a"));
	// Same model id on different providers resolves to different pi-ai ModelRefs!
	assert.notEqual(
		registry.modelRef({ provider: CHATGPT_PROVIDER, model: "gpt-5.6-sol" }).provider,
		registry.modelRef({ provider: OPENAI_API_PROVIDER, model: "gpt-5.6-sol" }).provider,
	);

	// 4. Disconnecting ChatGPT leaves OpenAI API connected.
	await registry.disconnect(CHATGPT_PROVIDER, models);
	assert.equal(registry.isSignedIn(), true);
	assert.deepEqual(
		registry.account().providers.map((p) => [p.id, p.connected]),
		[
			[CHATGPT_PROVIDER, false],
			[OPENAI_API_PROVIDER, true],
		],
	);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.id),
		[OPENAI_API_PROVIDER],
	);

	// 5. Disconnecting OpenAI API leaves studio signed out.
	await registry.disconnect(OPENAI_API_PROVIDER, models);
	assert.equal(registry.isSignedIn(), false);
});
