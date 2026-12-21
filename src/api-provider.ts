import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { API, apiBase as baseUrl } from "./auth.ts";
import { modelRecommendation } from "./model-recommendations.ts";
import { Refused } from "./portable.ts";

// The host chooses where credentials and design conversations may go.
const endpoint = new URL(baseUrl);
if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
	throw new Error("OPENAI_BASE_URL must not contain credentials, a query or a fragment.");
const modelId = process.env.OPENAI_MODEL ?? "gpt-4.1";
export const apiSettings = { baseUrl, modelId };
/**
 * OpenAI itself gets the Responses API, as Sign in with ChatGPT does, and with it OpenAI's web search. Other
 * OpenAI-compatible providers get Chat Completions, which more of them speak. The token stays under the same provider.
 */
export const responses = endpoint.hostname === "api.openai.com";

/** What pi-ai knows about OpenAI's models: their names, and whether and how hard they reason. */
const catalog = new Map(
	openaiProvider()
		.getModels()
		.map((model) => [model.id, model]),
);
/** What the token's provider listed last. OPENAI_MODEL stays first, also when the list can't be read. */
let listed: string[] = [];
export const apiModels = () => [modelId, ...listed.filter((id) => id !== modelId)].map((id) => ({ id, name: catalog.get(id)?.name ?? id }));
export const apiRecommendation = (id: string) => (listed.includes(id) ? modelRecommendation(endpoint, id) : undefined);
export const clearApiModels = () => {
	listed = [];
};

/**
 * Asks the provider which models the token may use. OpenAI also lists models that don't chat, such as for pictures and
 * speech, so for OpenAI only the chat models pi-ai knows stay. Another provider's list is taken as it comes.
 */
export async function listApiModels(key: string) {
	try {
		const response = await fetch(baseUrl + "/models", {
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
			headers: { Authorization: "Bearer " + key },
		});
		const { data } = (await response.json()) as { data?: { id?: unknown }[] };
		const ids = (data ?? []).flatMap(({ id }) => (typeof id === "string" && id.length <= 200 ? [id] : []));
		// pi-ai lists OpenAI's models oldest first.
		listed = responses ? [...catalog.keys()].filter((id) => ids.includes(id)).toReversed() : ids.toSorted();
	} catch {
		// Never relay a provider error, as checkToken says. The configured model still works.
		listed = [];
	}
}

/** The limits stay the ones every token model had before, so that a known model only adds how it reasons. */
export const apiProvider = () =>
	createProvider({
		id: API,
		name: responses ? "OpenAI API" : "OpenAI compatible",
		baseUrl,
		auth: { apiKey: envApiKeyAuth("API token", []) },
		models: apiModels().map(({ id, name }) => {
			const known = catalog.get(id);
			return {
				id,
				name,
				provider: API,
				api: responses ? "openai-responses" : "openai-completions",
				baseUrl,
				input: ["text", "image"],
				reasoning: known?.reasoning ?? false,
				...(known?.thinkingLevelMap && { thinkingLevelMap: known.thinkingLevelMap }),
				contextWindow: 128000,
				maxTokens: 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};
		}),
		api: responses ? openAIResponsesApi() : openAICompletionsApi(),
	});

/** Builds a pi-ai ModelRef for this API-key provider. */
export const apiModelRef = (id: string) => ({ provider: API, modelId: id });

export async function checkToken(key: string) {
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
