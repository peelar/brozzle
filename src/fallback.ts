/**
 * Automatic model fallback when the primary model runs out of tokens, hits a subscription usage limit, or exhausts its
 * quota or rate limit. Wraps a pi-ai `Models` instance so conversations, the designer, chat naming and the print watcher
 * all share the same fallback behavior.
 */
import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
	getSupportedThinkingLevels,
	type Model,
	type ModelsSimpleStreamOptions,
	type MutableModels,
	type Context as PiContext,
} from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import type { Effort } from "./api.ts";
import { fitEffort } from "./portable.ts";

/** How long a model that hit its token or usage limit is skipped before trying it again. */
const DEFAULT_COOLDOWN_MS = 5 * 60_000;

const TOKEN_LIMIT_PATTERN = new RegExp(
	[
		"subscription_sharing_usage_limit_exceeded",
		"subscription_sharing_workplace_individual_usage_limit_exceeded",
		"usage_limit_reached",
		"usage_limit_exceeded",
		"usage_not_included",
		"hit your chatgpt usage limit",
		"usage limit",
		"insufficient_quota",
		"quota exceeded",
		"out of budget",
		"billing_hard_limit_reached",
		"billing",
		"credit balance",
		"insufficient_credits",
		"insufficient_balance",
		"available balance",
		"GoUsageLimitError",
		"FreeUsageLimitError",
		"Monthly usage limit reached",
		"reached (?:your monthly|today's) .*?(?:allowance|limit)",
		"Monthly Google AI Ultra allowance reached",
		"rate_limit_exceeded",
		"rate.?limit",
		"too many requests",
		"tokens per min",
		"tokens per day",
		"token limit",
		"out of tokens",
		"ResourceExhausted",
		"(?<![a-z0-9])429(?![a-z0-9])",
	].join("|"),
	"i",
);

/**
 * True when a failed response means the account, plan or key ran out of tokens, usage allowance, quota or rate limit.
 * Context-window overflows return false so durable compaction handles them instead.
 */
export function isTokenLimitError(message: Pick<AssistantMessage, "stopReason" | "errorMessage">): boolean {
	if (message.stopReason !== "error" || !message.errorMessage) return false;
	if (isContextOverflow(message as AssistantMessage)) return false;
	return TOKEN_LIMIT_PATTERN.test(message.errorMessage);
}

export type FallbackTarget = {
	model: Model<Api>;
	effort: Effort;
	webSearch: boolean;
};

export type FallbackNotice = {
	from: Model<Api>;
	to: Model<Api>;
	error: string;
	until: number;
};

export type FallbackOptions = {
	getFallback: () => Promise<FallbackTarget | undefined>;
	cooldownMs?: number;
	now?: () => number;
	onFallback?: (notice: FallbackNotice) => void;
};

const modelKey = (model: Pick<Model<Api>, "provider" | "id">) => `${model.provider}/${model.id}`;

function fallbackStreamOptions(options: ModelsSimpleStreamOptions | undefined, target: FallbackTarget): ModelsSimpleStreamOptions {
	const { reasoning: _, onPayload, ...rest } = options ?? {};
	const efforts = getSupportedThinkingLevels(target.model) as Effort[];
	const fitted = fitEffort(efforts, target.effort);
	const wrappedOnPayload = onPayload
		? async (payload: unknown, payloadModel: Model<Api>) => {
				const next = (await onPayload(payload, payloadModel)) ?? payload;
				if (target.webSearch && ["openai-responses", "openai-codex-responses"].includes(target.model.api)) return next;
				const body = next as { tools?: unknown[] } | undefined;
				if (!body || !Array.isArray(body.tools)) return next;
				const tools = body.tools.filter((tool) => !(tool && typeof tool === "object" && (tool as { type?: unknown }).type === "web_search"));
				return tools.length === body.tools.length ? next : { ...body, tools };
			}
		: undefined;
	return {
		...rest,
		...(fitted !== "off" && { reasoning: fitted }),
		...(wrappedOnPayload && { onPayload: wrappedOnPayload }),
	};
}

/**
 * Wraps `base` so requests whose primary model fails with a token/quota/usage-limit error immediately retry once on the
 * configured fallback model, and skip the exhausted primary during a short cooldown window.
 */
export function withFallback(base: MutableModels, options: FallbackOptions) {
	const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
	const now = options.now ?? Date.now;
	const limited = new Map<string, number>();

	const isLimited = (model: Pick<Model<Api>, "provider" | "id">) => {
		const until = limited.get(modelKey(model));
		if (until === undefined) return false;
		if (until <= now()) {
			limited.delete(modelKey(model));
			return false;
		}
		return true;
	};

	const limitedUntil = (piProviderId: string): number | undefined => {
		const current = now();
		let latest: number | undefined;
		for (const [key, until] of limited) {
			if (until <= current) {
				limited.delete(key);
				continue;
			}
			if (key.startsWith(`${piProviderId}/`) && (latest === undefined || until > latest)) latest = until;
		}
		return latest;
	};

	const clearCooldown = (piProviderId?: string) => {
		if (!piProviderId) {
			limited.clear();
			return;
		}
		for (const key of limited.keys()) {
			if (key.startsWith(`${piProviderId}/`)) limited.delete(key);
		}
	};

	const streamSimple = (model: Model<Api>, context: PiContext, streamOptions?: ModelsSimpleStreamOptions) => {
		const out = createAssistantMessageEventStream();
		const primaryKey = modelKey(model);
		let finished = false;
		const emit = (event: AssistantMessageEvent) => {
			if (event.type === "done" || event.type === "error") finished = true;
			out.push(event);
		};

		void (async () => {
			try {
				if (isLimited(model)) {
					const target = await options.getFallback();
					if (target && modelKey(target.model) !== primaryKey) {
						const fallbackStream = base.streamSimple(target.model, context, fallbackStreamOptions(streamOptions, target));
						for await (const event of fallbackStream) emit(event);
						if (!finished) {
							finished = true;
							out.end(await fallbackStream.result());
						}
						return;
					}
				}

				const primaryStream = base.streamSimple(model, context, streamOptions);
				const buffered: AssistantMessageEvent[] = [];
				let committed = false;

				for await (const event of primaryStream) {
					if (!committed && event.type === "start") {
						buffered.push(event);
						continue;
					}
					if (!committed && event.type === "error") {
						if (!streamOptions?.signal?.aborted && isTokenLimitError(event.error)) {
							const target = await options.getFallback();
							if (target && modelKey(target.model) !== primaryKey) {
								const until = now() + cooldownMs;
								limited.set(primaryKey, until);
								options.onFallback?.({ from: model, to: target.model, error: event.error.errorMessage ?? "", until });
								const fallbackStream = base.streamSimple(target.model, context, fallbackStreamOptions(streamOptions, target));
								for await (const fallbackEvent of fallbackStream) emit(fallbackEvent);
								if (!finished) {
									finished = true;
									out.end(await fallbackStream.result());
								}
								return;
							}
						}
						for (const item of buffered) emit(item);
						buffered.length = 0;
						emit(event);
						return;
					}
					if (!committed) {
						committed = true;
						for (const item of buffered) emit(item);
						buffered.length = 0;
					}
					emit(event);
				}
				if (!finished) {
					finished = true;
					out.end(await primaryStream.result());
				}
			} catch (error) {
				if (!finished) {
					const message: AssistantMessage = {
						role: "assistant",
						content: [],
						api: model.api,
						provider: model.provider,
						model: model.id,
						usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: streamOptions?.signal?.aborted ? "aborted" : "error",
						errorMessage: error instanceof Error ? error.message : String(error),
						timestamp: now(),
					};
					emit({ type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message });
				}
			}
		})();

		return out;
	};

	const wrapped: MutableModels = new Proxy(base, {
		get(target, prop) {
			if (prop === "streamSimple") return streamSimple;
			if (prop === "completeSimple")
				return (model: Model<Api>, context: PiContext, streamOptions?: ModelsSimpleStreamOptions) => streamSimple(model, context, streamOptions).result();
			const value = Reflect.get(target, prop, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});

	return { models: wrapped, limitedUntil, clearCooldown };
}
