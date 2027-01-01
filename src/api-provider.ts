import { createProvider, envApiKeyAuth, type Api, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { API, OPENROUTER, apiBase as baseUrl } from "./auth.ts";
import { modelName } from "./model-names.ts";
import { modelRecommendation } from "./model-recommendations.ts";
import { Refused } from "./portable.ts";

// The host chooses where credentials and design conversations may go.
const endpoint = new URL(baseUrl);
if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
	throw new Error("OPENAI_BASE_URL must not contain credentials, a query or a fragment.");
const modelId = process.env.OPENAI_MODEL ?? "gpt-4.1";
/**
 * OpenAI itself gets the Responses API, as Sign in with ChatGPT does, and with it OpenAI's web search. Other
 * OpenAI-compatible providers get Chat Completions, which more of them speak. The token stays under the same provider.
 */
const responses = endpoint.hostname === "api.openai.com";

/** What pi-ai knows about OpenAI's models: their names, and whether and how hard they reason. */
const catalog = new Map(
	openaiProvider()
		.getModels()
		.map((model) => [model.id, model]),
);
type ApiModel = Model<Api> & { recommendation?: { rank: number; caption: string } };

export type ApiConnection = {
	piId: string;
	name: string;
	baseUrl: string;
	modelId?: string;
	webSearch: boolean;
	initialModels: ApiModel[];
	checkKey?(key: string): Promise<void>;
	loadModels(key: string): Promise<ApiModel[]>;
};

const zen = opencodeProvider();

export const apiProvider = ({ piId, name, baseUrl, webSearch }: ApiConnection, models: ApiModel[]) => {
	const auth = { apiKey: envApiKeyAuth(`${name} key`, []) };
	// Zen dispatches each model to its own protocol. Use only the studio key, never the host's OPENCODE_API_KEY.
	if (piId === zen.id) return { ...zen, auth, getModels: () => models, getAllModels: () => models };
	return createProvider({
		id: piId,
		name,
		baseUrl,
		auth,
		models,
		api: webSearch ? openAIResponsesApi() : openAICompletionsApi(),
	});
};

/** The limits stay the ones every compatible model had before, so that a known model only adds how it reasons. */
function compatibleModel(id: string, listed = false, given?: unknown): ApiModel {
	const known = catalog.get(id);
	return {
		id,
		name: known?.name ?? modelName(id, given),
		provider: API,
		api: responses ? "openai-responses" : "openai-completions",
		baseUrl,
		input: ["text", "image"],
		reasoning: known?.reasoning ?? false,
		...(known?.thinkingLevelMap && { thinkingLevelMap: known.thinkingLevelMap }),
		contextWindow: 128000,
		maxTokens: 16384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		...(listed && { recommendation: modelRecommendation(endpoint, id) }),
	};
}

const get = (url: string, key: string, timeout: number) =>
	fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeout), headers: { Authorization: "Bearer " + key } });

/**
 * Asks the provider which models the token may use. OpenAI also lists models that don't chat, such as for pictures and
 * speech, so for OpenAI only the chat models pi-ai knows stay. Another provider's list is taken as it comes.
 */
async function listApiModels(key: string) {
	try {
		const response = await get(baseUrl + "/models", key, 10_000);
		const { data } = (await response.json()) as { data?: { id?: unknown; name?: unknown }[] };
		const names = new Map((data ?? []).map(({ id, name }) => [id, name]));
		const ids = (data ?? []).flatMap(({ id }) => (typeof id === "string" && id.length <= 200 ? [id] : []));
		// pi-ai lists OpenAI's models oldest first.
		const listed = responses ? [...catalog.keys()].filter((id) => ids.includes(id)).toReversed() : ids.toSorted();
		return [
			compatibleModel(modelId, listed.includes(modelId), names.get(modelId)),
			...listed.filter((id) => id !== modelId).map((id) => compatibleModel(id, true, names.get(id))),
		];
	} catch {
		// Never relay a provider error, as checkToken says. The configured model still works.
		return [compatibleModel(modelId)];
	}
}

async function checkToken(key: string) {
	const url = endpoint;
	if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
		throw new Refused("The API needs HTTPS or a loopback address.");
	// Never relay a provider error: it can contain the submitted credential.
	try {
		const response = await fetch(baseUrl + (responses ? "/responses" : "/chat/completions"), {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(20000),
			headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
			body: JSON.stringify(
				responses
					? // The Responses API takes no fewer than 16 output tokens.
						{ model: modelId, input: "Reply OK.", max_output_tokens: 16, store: false }
					: { model: modelId, messages: [{ role: "user", content: "Reply OK." }], max_completion_tokens: 8 },
			),
		});
		const answer = response.ok ? await response.json() : undefined;
		if (responses ? Array.isArray(answer?.output) : answer?.choices?.[0]?.message) return;
	} catch {
		/* Treat transport and invalid response errors alike. */
	}
	throw new Refused("Couldn’t verify the token. Check the token, API address and model.");
}

export const compatibleApi: ApiConnection = {
	piId: API,
	name: responses ? "OpenAI API" : "OpenAI compatible",
	baseUrl,
	modelId,
	webSearch: responses,
	initialModels: [compatibleModel(modelId)],
	checkKey: checkToken,
	loadModels: listApiModels,
};

const routerUrl = new URL("https://openrouter.ai/api/v1");

type RouterModel = {
	id?: unknown;
	name?: unknown;
	architecture?: { input_modalities?: string[]; output_modalities?: string[] };
	supported_parameters?: string[];
	endpoints?: string[];
	context_length?: number;
	top_provider?: { max_completion_tokens?: number };
};

async function listRouterModels(key: string): Promise<ApiModel[]> {
	let data: RouterModel[];
	try {
		// Unlike /models, this list needs a valid key and reflects its account restrictions. No inference charge.
		const response = await get(`${routerUrl.href}/models/user`, key, 4_000);
		if (!response.ok) throw new Error();
		const result = await response.json();
		if (!Array.isArray(result?.data)) throw new Error();
		data = result.data;
	} catch {
		throw new Refused("Couldn’t load models from OpenRouter. Check the OpenRouter API key and try again.");
	}
	const models = new Map<string, ApiModel>();
	for (const entry of data) {
		if (!entry) continue;
		const { id, name, architecture, supported_parameters, endpoints, context_length, top_provider } = entry;
		if (
			typeof id !== "string" ||
			!id ||
			id.length > 200 ||
			!architecture?.input_modalities?.includes("text") ||
			!architecture.output_modalities?.includes("text") ||
			!supported_parameters?.includes("tools") ||
			(endpoints && !endpoints.includes("/api/v1/chat/completions"))
		)
			continue;
		const image = architecture.input_modalities.includes("image");
		models.set(id, {
			id,
			name: modelName(id, name),
			provider: OPENROUTER,
			api: "openai-completions",
			baseUrl: routerUrl.href,
			input: image ? ["text", "image"] : ["text"],
			reasoning: false,
			contextWindow: context_length || 128000,
			maxTokens: Math.min(top_provider?.max_completion_tokens || 16384, 16384),
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			compat: { openRouterRouting: { require_parameters: true } },
			recommendation: image ? modelRecommendation(routerUrl, id) : undefined,
		});
	}
	if (!models.size) throw new Refused("This OpenRouter key has no chat models that support tools.");
	return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const openRouterApi: ApiConnection = {
	piId: OPENROUTER,
	name: "OpenRouter",
	baseUrl: routerUrl.href,
	webSearch: false,
	initialModels: [],
	loadModels: listRouterModels,
};

const zenBase = "https://opencode.ai/inference/v1";

export const zenApi: ApiConnection = {
	piId: zen.id,
	name: "OpenCode Zen",
	baseUrl: zenBase,
	webSearch: false,
	initialModels: [],
	async loadModels(key) {
		let data: { id: string; type: string; capabilities?: { tools?: { supported?: boolean } }; modalities?: { input?: string[]; output?: string[] } }[];
		try {
			const response = await get(`${zenBase}/models`, key, 10_000);
			if (!response.ok) throw new Error();
			const result = await response.json();
			if (!Array.isArray(result?.data)) throw new Error();
			data = result.data;
		} catch {
			throw new Refused("Couldn’t load OpenCode Zen models. Check your Console key and its Models read permission.");
		}
		// The workspace decides availability. Only the pinned adapter supplies destinations and request formats.
		const available = new Map(
			data
				.filter((m) => m?.type === "chat" && m.capabilities?.tools?.supported && m.modalities?.input?.includes("text") && m.modalities.output?.includes("text"))
				.map((m) => [m.id, m]),
		);
		const models: ApiModel[] = [];
		for (const model of zen.getModels()) {
			const entry = available.get(model.id);
			if (!entry) continue;
			const image = model.input.includes("image") && entry.modalities?.input?.includes("image/jpeg");
			models.push({ ...model, input: image ? ["text", "image"] : ["text"], recommendation: image ? modelRecommendation("opencode", model.id) : undefined });
		}
		if (!models.length) throw new Refused("No supported OpenCode Zen chat models with tools are available to this key.");
		return models.sort((a, b) => Number(b.id === "gpt-6-luna") - Number(a.id === "gpt-6-luna") || a.name.localeCompare(b.name));
	},
};
