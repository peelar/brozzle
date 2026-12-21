/**
 * General AI provider abstraction for the studio. ChatGPT (Sign in with ChatGPT) and OpenAI API key (or any
 * OpenAI-compatible API endpoint) are each a representation of `StudioProvider`, and multiple providers can be
 * connected at the same time so one can serve as primary and another as fallback.
 */
import { EventEmitter } from "node:events";
import { getSupportedThinkingLevels, type Models, type MutableModels } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { ModelRef } from "@earendil-works/pi-durable";
import { createAccount } from "./account.ts";
import type { Account, AgentModel, Effort, ProviderStatus, ResolvedAgentPick } from "./api.ts";
import { apiModelRef, apiModels, apiProvider, apiRecommendation, apiSettings, checkToken, clearApiModels, listApiModels, responses } from "./api-provider.ts";
import { API, CHATGPT, CODEX, chatgptProvider, FileCredentialStore, savedToken, storeToken } from "./auth.ts";
import { defaultDesignerModel } from "./designer.ts";
import { modelRecommendation } from "./model-recommendations.ts";
import { Refused } from "./portable.ts";

export const CHATGPT_PROVIDER = "chatgpt";
export const OPENAI_API_PROVIDER = "openai-api";

export type ProviderAuthKind = "oauth" | "api-key";

export interface StudioProvider {
	readonly id: string;
	readonly name: string;
	readonly auth: ProviderAuthKind;
	readonly webSearch: boolean;
	/** True when upstream error text might echo a submitted credential and must be redacted. */
	readonly redactErrors: boolean;
	register(models: MutableModels): void;
	check(models: Pick<Models, "getAuth">): Promise<void>;
	status(browser?: string): ProviderStatus;
	connected(): boolean;
	busy(): boolean;
	refreshModels?(models: MutableModels): Promise<void>;
	models(models: Pick<Models, "getModel" | "getModels">): AgentModel[];
	defaults(): { chat: ResolvedAgentPick; designer: ResolvedAgentPick };
	modelRef(modelId: string): ModelRef;
	ownsPiProvider(piProviderId: string): boolean;
	/** Active pi-ai provider ids belonging to this studio provider (used for cooldown lookup). */
	piProviderIds(): readonly string[];
	disconnect(models: MutableModels): Promise<void>;
	signIn?(browser: string, another?: boolean): Promise<void>;
	finishSignIn?(browser: string, address: unknown): void;
	connectKey?(key: string, models: MutableModels): Promise<void>;
	onChange(listener: () => void): () => void;
}

/** Sign in with ChatGPT (and legacy Codex OAuth until re-signed-in). */
export function createChatGptProvider(models: Pick<Models, "getAuth">, onLogin?: (browser: string) => void | Promise<void>): StudioProvider {
	const codex = openaiCodexProvider();
	// OpenAI's API has many more models. These are the ones for a ChatGPT plan.
	const plan = new Set(codex.getModels().map(({ id }) => id));
	const account = createAccount(models, undefined, async (browser) => {
		await new FileCredentialStore().delete(CODEX);
		await onLogin?.(browser);
	});
	const chatgptModel = process.env.AGENT_MODEL || "gpt-6.2-sol";
	const designerModel = defaultDesignerModel;

	return {
		id: CHATGPT_PROVIDER,
		name: "ChatGPT",
		auth: "oauth",
		webSearch: true,
		redactErrors: false,
		register(target) {
			if (!target.getProvider(CHATGPT)) target.setProvider(openaiProvider());
			if (!target.getProvider(CODEX)) target.setProvider(codex);
		},
		check: () => account.check(),
		status(browser = ""): ProviderStatus {
			const { signedIn, email, legacy, link, error } = account.get(browser);
			return {
				id: CHATGPT_PROVIDER,
				name: "ChatGPT",
				auth: "oauth",
				connected: signedIn,
				...(email && { email }),
				...(legacy && { legacy }),
				...(link && { link }),
				...(error && { error }),
			};
		},
		connected: () => account.get().signedIn,
		busy: () => account.busy(),
		models(target) {
			const piProvider = chatgptProvider();
			const { signedIn } = account.get();
			return target
				.getModels(CHATGPT)
				.filter(({ id }) => plan.has(id))
				.toReversed()
				.map(({ id, name }) => {
					const model = target.getModel(piProvider, id) ?? target.getModel(CHATGPT, id);
					const recommendation = signedIn ? modelRecommendation(CHATGPT_PROVIDER, id) : undefined;
					return {
						provider: CHATGPT_PROVIDER,
						providerName: "ChatGPT",
						id,
						name,
						efforts: model ? (getSupportedThinkingLevels(model) as Effort[]) : ["off"],
						...(recommendation && { recommendation }),
					};
				});
		},
		defaults: () => ({
			chat: { provider: CHATGPT_PROVIDER, model: chatgptModel, effort: "low" },
			designer: { provider: CHATGPT_PROVIDER, model: designerModel, effort: "medium" },
		}),
		modelRef: (modelId) => ({ provider: chatgptProvider(), modelId }),
		ownsPiProvider: (piProviderId) => piProviderId === CHATGPT || piProviderId === CODEX,
		piProviderIds: () => [CHATGPT, CODEX],
		disconnect: () => account.signOut(),
		signIn: (browser, another) => account.signIn(browser, another),
		finishSignIn: (browser, address) => account.finish(browser, address),
		onChange: (listener) => account.onChange(listener),
	};
}

/** OpenAI API key (or any OpenAI-compatible endpoint set via OPENAI_BASE_URL). */
export function createOpenAiApiProvider(): StudioProvider {
	const name = responses ? "OpenAI API" : "OpenAI compatible";
	const credentials = new FileCredentialStore();
	const changes = new EventEmitter().setMaxListeners(0);
	let checking = false;
	let isConnected = !!savedToken();

	const setConnected = (next: boolean) => {
		if (next === isConnected) return;
		isConnected = next;
		changes.emit("change");
	};

	return {
		id: OPENAI_API_PROVIDER,
		name,
		auth: "api-key",
		webSearch: responses,
		redactErrors: true,
		register(target) {
			target.setProvider(apiProvider());
		},
		async check() {
			setConnected(!!savedToken());
		},
		status(): ProviderStatus {
			return {
				id: OPENAI_API_PROVIDER,
				name,
				auth: "api-key",
				connected: isConnected,
				api: apiSettings,
			};
		},
		connected: () => isConnected,
		busy: () => checking,
		async refreshModels(target) {
			const key = savedToken()?.key;
			if (key) await listApiModels(key);
			else clearApiModels();
			target.setProvider(apiProvider());
		},
		models(target) {
			return apiModels().map(({ id, name: modelName }) => {
				const model = target.getModel(API, id);
				const recommendation = isConnected ? apiRecommendation(id) : undefined;
				return {
					provider: OPENAI_API_PROVIDER,
					providerName: name,
					id,
					name: modelName,
					efforts: model ? (getSupportedThinkingLevels(model) as Effort[]) : ["off"],
					...(recommendation && { recommendation }),
				};
			});
		},
		defaults: () => ({
			chat: { provider: OPENAI_API_PROVIDER, model: apiSettings.modelId, effort: "low" },
			designer: { provider: OPENAI_API_PROVIDER, model: apiSettings.modelId, effort: "medium" },
		}),
		modelRef: (modelId) => apiModelRef(modelId),
		ownsPiProvider: (piProviderId) => piProviderId === API,
		piProviderIds: () => [API],
		async connectKey(key, target) {
			if (checking) throw new Refused("Another sign-in is in progress.");
			checking = true;
			try {
				await checkToken(key);
				storeToken(key);
				await listApiModels(key);
				target.setProvider(apiProvider());
				isConnected = true;
				changes.emit("change");
			} finally {
				checking = false;
			}
		},
		async disconnect(target) {
			await credentials.delete(API);
			clearApiModels();
			target.setProvider(apiProvider());
			isConnected = false;
			changes.emit("change");
		},
		onChange(listener) {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}

/** Coordinates all studio providers uniformly. */
export function createProviderRegistry(providers: readonly StudioProvider[], limitedUntil?: (piProviderId: string) => number | undefined) {
	const changes = new EventEmitter().setMaxListeners(0);
	const byId = new Map(providers.map((provider) => [provider.id, provider]));
	for (const provider of providers) provider.onChange(() => changes.emit("change"));

	const connected = () => providers.filter((provider) => provider.connected());
	const active = () => {
		const list = connected();
		return list.length > 0 ? list : providers.slice(0, 1);
	};

	return {
		all: () => providers,
		get: (id: string) => byId.get(id),
		connected,
		isSignedIn: () => providers.some((provider) => provider.connected()),
		busy: () => providers.some((provider) => provider.busy()),
		ownerOf: (piProviderId: string) => providers.find((provider) => provider.ownsPiProvider(piProviderId)),
		registerAll(models: MutableModels) {
			for (const provider of providers) provider.register(models);
		},
		async checkAll(models: Pick<Models, "getAuth">) {
			await Promise.all(providers.map((provider) => provider.check(models)));
		},
		async refreshModels(models: MutableModels) {
			await Promise.all(providers.flatMap((provider) => (provider.refreshModels ? [provider.refreshModels(models)] : [])));
		},
		account(browser = ""): Account {
			const statuses = providers.map((provider) => {
				const base = provider.status(browser);
				let until: number | undefined;
				if (limitedUntil) {
					for (const piId of provider.piProviderIds()) {
						const candidate = limitedUntil(piId);
						if (candidate !== undefined && (until === undefined || candidate > until)) until = candidate;
					}
				}
				return until !== undefined ? { ...base, limitedUntil: until } : base;
			});
			return {
				signedIn: statuses.some((provider) => provider.connected),
				providers: statuses,
			};
		},
		offered(models: Pick<Models, "getModel" | "getModels">): AgentModel[] {
			return active().flatMap((provider) => provider.models(models));
		},
		activeProviders(): { id: string; name: string }[] {
			return active().map(({ id, name }) => ({ id, name }));
		},
		builtIn(): { chat: ResolvedAgentPick; designer: ResolvedAgentPick } {
			return active()[0]!.defaults();
		},
		modelRef(pick: { provider: string; model: string }): ModelRef {
			const provider = byId.get(pick.provider) ?? active()[0]!;
			return provider.modelRef(pick.model);
		},
		async disconnect(providerId: string | undefined, models: MutableModels) {
			if (providerId) {
				const provider = byId.get(providerId);
				if (!provider) throw new Refused("Unknown provider.");
				await provider.disconnect(models);
			} else {
				await Promise.all(providers.map((provider) => provider.disconnect(models)));
			}
		},
		emitChange() {
			changes.emit("change");
		},
		onChange(listener: () => void) {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}
