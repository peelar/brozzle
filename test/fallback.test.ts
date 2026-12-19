import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Api,
	type AssistantMessage,
	createAssistantMessageEventStream,
	createModels,
	createProvider,
	envApiKeyAuth,
	InMemoryCredentialStore,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { isTokenLimitError, withFallback, type FallbackNotice, type FallbackTarget } from "../src/fallback.ts";

function fakeMessage(model: Model<Api>, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: `from ${model.provider}/${model.id}` }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
		timestamp: Date.now(),
		...overrides,
	};
}

function makeModel(provider: string, id: string, api: Api = "openai-responses", reasoning = true): Model<Api> {
	return {
		id,
		name: id,
		provider,
		api,
		baseUrl: "https://example.invalid/v1",
		input: ["text"],
		reasoning,
		contextWindow: 128_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

test("isTokenLimitError classifies quota, usage-limit and rate-limit errors without catching context overflows or server errors", () => {
	for (const errorMessage of [
		"429 subscription_sharing_usage_limit_exceeded",
		"429 subscription_sharing_workplace_individual_usage_limit_exceeded",
		"You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.",
		"429 You exceeded your current quota, please check your plan and billing details (insufficient_quota)",
		"Rate limit reached for gpt-6.2-sol: tokens per min (TPM)",
		"Error 429: Too Many Requests",
		"Monthly usage limit reached",
		"Your credit balance is too low",
	]) {
		assert.equal(isTokenLimitError({ stopReason: "error", errorMessage }), true, `expected token limit for: ${errorMessage}`);
	}

	for (const errorMessage of [
		"500 Internal server error",
		"400 Invalid request body",
		"This model's maximum context length is 128000 tokens. However, your messages resulted in 135000 tokens.",
		"prompt is too long: 210000 tokens > 200000 maximum",
		"ECONNRESET",
	]) {
		assert.equal(isTokenLimitError({ stopReason: "error", errorMessage }), false, `did not expect token limit for: ${errorMessage}`);
	}

	assert.equal(isTokenLimitError({ stopReason: "stop", errorMessage: "429 insufficient_quota" }), false);
	assert.equal(isTokenLimitError({ stopReason: "aborted", errorMessage: "429 insufficient_quota" }), false);
});

test("withFallback switches on token limit, skips primary during cooldown, recovers after cooldown, and cleans payload/reasoning", async () => {
	const primaryModel = makeModel("chatgpt-pi", "primary-model", "openai-responses", true);
	const fallbackCompletions = makeModel("api-pi", "fallback-model", "openai-completions", false);
	const fallbackResponses = makeModel("api-pi", "fallback-reasoning", "openai-responses", true);

	let primaryBehavior: "ok" | "quota" | "server" | "overflow" | "midstream" = "quota";
	const seen: { provider: string; model: string; reasoning?: string; tools?: unknown[] }[] = [];

	const makeApi = () => ({
		stream() {
			throw new Error("unused");
		},
		streamSimple(model: Model<Api>, _context: unknown, options?: SimpleStreamOptions) {
			const stream = createAssistantMessageEventStream();
			void (async () => {
				const rawPayload = { tools: [{ type: "function", name: "design" }] };
				const transformed = (await options?.onPayload?.(rawPayload, model)) as { tools?: unknown[] } | undefined;
				seen.push({ provider: model.provider, model: model.id, reasoning: options?.reasoning, tools: transformed?.tools });
				if (model.provider === primaryModel.provider && primaryBehavior !== "ok") {
					stream.push({ type: "start", partial: fakeMessage(model, { content: [] }) });
					if (primaryBehavior === "midstream") {
						const partial = fakeMessage(model, { content: [{ type: "text", text: "Half" }] });
						stream.push({ type: "text_start", contentIndex: 0, partial });
						stream.push({ type: "text_delta", contentIndex: 0, delta: "Half", partial });
						stream.push({ type: "error", reason: "error", error: fakeMessage(model, { stopReason: "error", errorMessage: "429 insufficient_quota" }) });
						return;
					}
					const errorMessage =
						primaryBehavior === "quota"
							? "429 subscription_sharing_usage_limit_exceeded"
							: primaryBehavior === "overflow"
								? "This model's maximum context length is 128000 tokens"
								: "500 Internal server error";
					stream.push({ type: "error", reason: "error", error: fakeMessage(model, { stopReason: "error", errorMessage }) });
					return;
				}
				const msg = fakeMessage(model);
				stream.push({ type: "start", partial: { ...msg, content: [] } });
				stream.push({ type: "done", reason: "stop", message: msg });
			})();
			return stream;
		},
	});

	const credentials = new InMemoryCredentialStore();
	await credentials.modify("chatgpt-pi", async () => ({ type: "api_key", key: "k1" }));
	await credentials.modify("api-pi", async () => ({ type: "api_key", key: "k2" }));
	const base = createModels({ credentials });
	const stubAuth = { apiKey: envApiKeyAuth("test", []) };
	base.setProvider(createProvider({ id: "chatgpt-pi", auth: stubAuth, models: [primaryModel], api: makeApi() }));
	base.setProvider(createProvider({ id: "api-pi", auth: stubAuth, models: [fallbackCompletions, fallbackResponses], api: makeApi() }));

	let clock = 1_000_000;
	let fallbackTarget: FallbackTarget | undefined = { model: fallbackCompletions, effort: "high", webSearch: false };
	const notices: FallbackNotice[] = [];
	const { models, limitedUntil, clearCooldown } = withFallback(base, {
		getFallback: async () => fallbackTarget,
		cooldownMs: 60_000,
		now: () => clock,
		onFallback: (notice) => notices.push(notice),
	});

	const ctx = { messages: [{ role: "user" as const, content: "Hi", timestamp: clock }] };
	const withWebSearch = (payload: unknown) => {
		const body = payload as { tools?: unknown[] };
		return { ...body, tools: [...(body.tools ?? []), { type: "web_search" }] };
	};

	// 1. Primary hits quota -> falls back immediately, strips web_search for completions, drops reasoning for non-reasoning model.
	const first = await models.completeSimple(primaryModel, ctx, { reasoning: "high", onPayload: withWebSearch });
	assert.equal(first.stopReason, "stop");
	assert.equal(first.provider, "api-pi");
	assert.equal(first.model, "fallback-model");
	assert.equal(notices.length, 1);
	assert.equal(limitedUntil("chatgpt-pi"), 1_060_000);
	assert.deepEqual(seen.at(-1), {
		provider: "api-pi",
		model: "fallback-model",
		reasoning: undefined,
		tools: [{ type: "function", name: "design" }],
	});

	// 2. While in cooldown, goes directly to fallback without calling primary again.
	const callsBefore = seen.length;
	fallbackTarget = { model: fallbackResponses, effort: "medium", webSearch: true };
	const second = await models.completeSimple(primaryModel, ctx, { reasoning: "high", onPayload: withWebSearch });
	assert.equal(second.model, "fallback-reasoning");
	assert.equal(seen.length, callsBefore + 1, "should skip primary during cooldown");
	assert.deepEqual(seen.at(-1), {
		provider: "api-pi",
		model: "fallback-reasoning",
		reasoning: "medium",
		tools: [{ type: "function", name: "design" }, { type: "web_search" }],
	});

	// 3. After cooldown expires, tries primary again.
	clock += 60_001;
	assert.equal(limitedUntil("chatgpt-pi"), undefined);
	primaryBehavior = "ok";
	const third = await models.completeSimple(primaryModel, ctx, { reasoning: "low" });
	assert.equal(third.provider, "chatgpt-pi");
	assert.equal(third.model, "primary-model");

	// 4. Non-token error (500) does NOT trigger fallback.
	primaryBehavior = "server";
	const serverErr = await models.completeSimple(primaryModel, ctx);
	assert.equal(serverErr.stopReason, "error");
	assert.equal(serverErr.provider, "chatgpt-pi");
	assert.equal(limitedUntil("chatgpt-pi"), undefined);

	// 5. Context overflow does NOT trigger fallback.
	primaryBehavior = "overflow";
	const overflowErr = await models.completeSimple(primaryModel, ctx);
	assert.equal(overflowErr.stopReason, "error");
	assert.equal(overflowErr.provider, "chatgpt-pi");

	// 6. Mid-stream error after content started does NOT switch mid-answer.
	primaryBehavior = "midstream";
	const midErr = await models.completeSimple(primaryModel, ctx);
	assert.equal(midErr.stopReason, "error");
	assert.equal(midErr.provider, "chatgpt-pi");

	// 7. clearCooldown allows immediate retry on primary.
	primaryBehavior = "quota";
	await models.completeSimple(primaryModel, ctx);
	assert.ok(limitedUntil("chatgpt-pi"));
	clearCooldown("chatgpt-pi");
	assert.equal(limitedUntil("chatgpt-pi"), undefined);
	primaryBehavior = "ok";
	const recovered = await models.completeSimple(primaryModel, ctx);
	assert.equal(recovered.provider, "chatgpt-pi");
});
