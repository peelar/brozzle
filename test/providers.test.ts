import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai";
import { modelRecommendation } from "../src/model-recommendations.ts";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "providers-")));
const api = createServer(async (request, response) => {
	if (request.headers.authorization !== "Bearer sk-test-key") {
		response.writeHead(401).end("{}");
		return;
	}
	if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "api-model-a" }, { id: "gpt-6.2-sol" }] }));
	response.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const address = api.address();
assert.ok(address && typeof address !== "string");
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
process.env.OPENAI_MODEL = "api-model-a";

const { CHATGPT, FileCredentialStore } = await import("../src/auth.ts");
const {
	CHATGPT_PROVIDER,
	OPENAI_API_PROVIDER,
	OPENROUTER_PROVIDER,
	createChatGptProvider,
	createOpenAiApiProvider,
	createOpenRouterProvider,
	createProviderRegistry,
} = await import("../src/providers.ts");

test("ChatGPT, compatible and OpenRouter connections expose separate routes and disconnect independently", async (t) => {
	t.after(() => {
		api.closeAllConnections();
		api.close();
		rmSync(data, { recursive: true, force: true });
	});

	const credentials = new FileCredentialStore();
	const models = createModels({ credentials });
	const chatgpt = createChatGptProvider(models);
	const openaiApi = createOpenAiApiProvider();
	const openRouter = createOpenRouterProvider();
	const registry = createProviderRegistry([chatgpt, openaiApi, openRouter]);
	registry.registerAll(models);

	// 1. Neither connected initially.
	await registry.checkAll(models);
	assert.equal(registry.isSignedIn(), false);
	assert.ok(registry.offered(models).every((m) => !m.recommendation));
	assert.deepEqual(
		registry.account().providers.map((p) => [p.id, p.connected]),
		[
			[CHATGPT_PROVIDER, false],
			[OPENAI_API_PROVIDER, false],
			[OPENROUTER_PROVIDER, false],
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
			[OPENROUTER_PROVIDER, false],
		],
	);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.id),
		[CHATGPT_PROVIDER, OPENAI_API_PROVIDER],
	);
	const offered = registry.offered(models);
	assert.equal(offered.find((m) => m.provider === CHATGPT_PROVIDER && m.id === "gpt-6.2-sol")?.recommendation?.caption, "For everyday designs");
	const compatible = offered.find((m) => m.provider === OPENAI_API_PROVIDER && m.id === "gpt-6.2-sol");
	assert.ok(compatible);
	assert.equal(compatible.recommendation, undefined, "an unknown endpoint cannot inherit OpenAI recommendations");
	assert.ok(offered.some((m) => m.provider === OPENAI_API_PROVIDER && m.id === "api-model-a"));
	// Same model id on different providers resolves to different pi-ai ModelRefs!
	assert.notEqual(
		registry.modelRef({ provider: CHATGPT_PROVIDER, model: "gpt-6.2-sol" }).provider,
		registry.modelRef({ provider: OPENAI_API_PROVIDER, model: "gpt-6.2-sol" }).provider,
	);

	const fetchFromNetwork = globalThis.fetch;
	const vision = { input_modalities: ["text", "image"], output_modalities: ["text"] };
	const chat = { architecture: vision, supported_parameters: ["tools", "reasoning"], endpoints: ["/api/v1/chat/completions"] };
	const fetchWithRouter: typeof fetch = (url, options) => {
		if (url !== "https://openrouter.ai/api/v1/models/user") return fetchFromNetwork(url, options);
		const authorization = new Headers(options?.headers).get("authorization");
		if (authorization !== "Bearer router-test-key") return Promise.resolve(Response.json({ error: authorization }, { status: 401 }));
		return Promise.resolve(
			Response.json({
				data: [
					{ ...chat, id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
					{ ...chat, id: "gpt-6.2-sol" },
					{ ...chat, id: "test/text-only", architecture: { ...vision, input_modalities: ["text"] } },
					{ ...chat, id: "test/image-only", architecture: { ...vision, output_modalities: ["image"] } },
					{ ...chat, id: "test/no-tools", supported_parameters: ["reasoning"] },
					{ ...chat, id: "test/batch", endpoints: ["/api/v1/batches"] },
				],
			}),
		);
	};
	t.mock.method(globalThis, "fetch", fetchWithRouter);
	await openRouter.connectKey!("router-test-key", models);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.name),
		["ChatGPT", "OpenAI compatible", "OpenRouter"],
	);
	assert.equal(registry.builtIn().chat.provider, CHATGPT_PROVIDER);
	const routerModels = registry.offered(models).filter((m) => m.provider === OPENROUTER_PROVIDER);
	assert.deepEqual(routerModels.map((m) => m.id).sort(), ["google/gemini-4-neon", "gpt-6.2-sol", "test/text-only"]);
	const gemini = routerModels.find((m) => m.id === "google/gemini-4-neon")!;
	assert.equal(gemini.recommendation?.caption, "For complex designs");
	assert.deepEqual(gemini.efforts, ["off"]);
	assert.equal(routerModels.find((m) => m.id === "test/text-only")?.textOnly, true);
	const routerRef = registry.modelRef({ provider: OPENROUTER_PROVIDER, model: "gpt-6.2-sol" });
	assert.equal((await models.getAuth(routerRef.provider))?.auth.apiKey, "router-test-key");
	await assert.rejects(openRouter.connectKey!("echoed-replacement", models), /^(?!.*echoed-replacement).*OpenRouter/);
	assert.equal((await models.getAuth(routerRef.provider))?.auth.apiKey, "router-test-key");
	await registry.disconnect(OPENROUTER_PROVIDER, models);
	assert.deepEqual(
		registry.activeProviders().map((p) => p.id),
		[CHATGPT_PROVIDER, OPENAI_API_PROVIDER],
	);
	assert.equal(await credentials.read(routerRef.provider), undefined);
	assert.equal((await models.getAuth(registry.modelRef({ provider: OPENAI_API_PROVIDER, model: "gpt-6.2-sol" }).provider))?.auth.apiKey, "sk-test-key");

	// Disconnecting ChatGPT still leaves the compatible API connected.
	await registry.disconnect(CHATGPT_PROVIDER, models);
	assert.equal(registry.isSignedIn(), true);
	assert.deepEqual(
		registry.account().providers.map((p) => [p.id, p.connected]),
		[
			[CHATGPT_PROVIDER, false],
			[OPENAI_API_PROVIDER, true],
			[OPENROUTER_PROVIDER, false],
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

test("value captions require the route's exact model ID and pricing origin", () => {
	const openAi = new URL("https://api.openai.com/v1");
	const openRouter = new URL("https://openrouter.ai/api/v1");
	assert.equal(modelRecommendation("chatgpt", "gpt-6-luna")?.caption, "For simple designs");
	assert.equal(modelRecommendation(openAi, "gpt-6-luna")?.caption, "Good value");
	assert.equal(modelRecommendation(openRouter, "openai/gpt-6-luna")?.caption, "Good value");
	assert.equal(modelRecommendation(openRouter, "gpt-6-luna"), undefined);
	assert.equal(modelRecommendation(openRouter, "openai/gpt-6-luna:batch"), undefined);
	assert.equal(modelRecommendation(new URL("https://openrouter.ai.example.com/api/v1"), "openai/gpt-6-luna"), undefined);
});
