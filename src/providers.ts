/**
 * The studio's independent AI connections. Their models can be picked for Conversation, Design or explicit fallback.
 */
import { EventEmitter } from "node:events";
import { getSupportedThinkingLevels, type Models, type MutableModels } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { Extension, ModelRef } from "@earendil-works/pi-durable";
import { createAccount } from "./account.ts";
import type { Account, AgentChoices, AgentModel, Effort, ProviderStatus, ProviderSupport, ResolvedAgentPick } from "./api.ts";
import { apiProvider, compatibleApi, openRouterApi, zenApi, type ApiConnection } from "./api-provider.ts";
import { CHATGPT, CODEX, chatgptProvider, FileCredentialStore } from "./auth.ts";
import { defaultDesignerModel } from "./designer.ts";
import { modelRecommendation } from "./model-recommendations.ts";
import { Refused } from "./portable.ts";

export const CHATGPT_PROVIDER = "chatgpt";
export const OPENAI_API_PROVIDER = "openai-api";
export const OPENROUTER_PROVIDER = "openrouter";

export type ProviderAuthKind = ProviderStatus["auth"];

export interface StudioProvider {
	readonly id: string;
	readonly name: string;
	readonly auth: ProviderAuthKind;
	readonly supports: ProviderSupport;
	/** What its chats run with instead of the studio's usual tools, which a provider with tools of its own can't take. */
	readonly extensions?: readonly Extension[];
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
		supports: { design: true, fallback: true, watching: true, webSearch: true },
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
export const createOpenAiApiProvider = () => createApiKeyProvider(OPENAI_API_PROVIDER, compatibleApi);
export const createOpenRouterProvider = () => createApiKeyProvider(OPENROUTER_PROVIDER, openRouterApi);
export const createZenProvider = () => createApiKeyProvider(zenApi.piId, zenApi);

function createApiKeyProvider(id: string, api: ApiConnection): StudioProvider {
	const { piId, name, baseUrl, modelId, webSearch, initialModels } = api;
	const credentials = new FileCredentialStore();
	const changes = new EventEmitter().setMaxListeners(0);
	let listed = initialModels;
	let checking = false;
	let isConnected = false;
	const savedKey = async () => {
		const credential = await credentials.read(piId);
		return credential?.type === "api_key" ? credential.key : undefined;
	};

	const setConnected = (next: boolean) => {
		if (next === isConnected) return;
		isConnected = next;
		changes.emit("change");
	};

	return {
		id,
		name,
		auth: "api-key",
		supports: { design: true, fallback: true, watching: true, webSearch },
		redactErrors: true,
		register(target) {
			target.setProvider(apiProvider(api, listed));
		},
		async check() {
			setConnected(!!(await savedKey()));
		},
		status(): ProviderStatus {
			return {
				id,
				name,
				auth: "api-key",
				connected: isConnected,
				api: { baseUrl, modelId },
			};
		},
		connected: () => isConnected,
		busy: () => checking,
		async refreshModels(target) {
			const key = await savedKey();
			if (!key) return;
			const next = await api.loadModels(key).catch(() => undefined);
			if (next && (await savedKey()) === key) {
				listed = next;
				target.setProvider(apiProvider(api, listed));
			}
		},
		models() {
			return listed.map((model) => ({
				provider: id,
				providerName: name,
				id: model.id,
				name: model.name,
				efforts: getSupportedThinkingLevels(model) as Effort[],
				...(!model.input.includes("image") && { textOnly: true }),
				...(isConnected && model.recommendation && { recommendation: model.recommendation }),
			}));
		},
		defaults() {
			const model = modelId ?? listed[0]?.id ?? "";
			return { chat: { provider: id, model, effort: "low" }, designer: { provider: id, model, effort: "medium" } };
		},
		modelRef: (modelId) => ({ provider: piId, modelId }),
		ownsPiProvider: (piProviderId) => piProviderId === piId,
		piProviderIds: () => [piId],
		async connectKey(key, target) {
			if (checking) throw new Refused("Another sign-in is in progress.");
			checking = true;
			try {
				await api.checkKey?.(key);
				const next = await api.loadModels(key);
				await credentials.modify(piId, async () => ({ type: "api_key", key }));
				listed = next;
				target.setProvider(apiProvider(api, listed));
				isConnected = true;
				changes.emit("change");
			} finally {
				checking = false;
			}
		},
		async disconnect(target) {
			await credentials.delete(piId);
			listed = initialModels;
			target.setProvider(apiProvider(api, listed));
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
	const ownerOf = (piProviderId: string) => providers.find((provider) => provider.ownsPiProvider(piProviderId));

	return {
		all: () => providers,
		get: (id: string) => byId.get(id),
		supports: (id: string, use: keyof ProviderSupport) => byId.get(id)?.supports[use] === true,
		connected,
		isSignedIn: () => providers.some((provider) => provider.connected()),
		busy: () => providers.some((provider) => provider.busy()),
		ownerOf,
		modelFailure: (error: string, piProviderId: string | undefined) => {
			const provider = piProviderId && ownerOf(piProviderId);
			return provider && provider.redactErrors ? `The ${provider.name} request failed. Check its API key and model in Settings → Agents.` : error;
		},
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
		activeProviders(): AgentChoices["providers"] {
			return active().map(({ id, name, supports }) => ({ id, name, supports }));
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
