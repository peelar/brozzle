import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { API, apiBase as baseUrl, chatgptProvider, savedToken } from "./auth.ts";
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

export const apiProvider = () =>
	createProvider({
		id: API,
		name: responses ? "OpenAI" : "OpenAI compatible",
		baseUrl,
		auth: { apiKey: envApiKeyAuth("API token", []) },
		models: [
			{
				id: modelId,
				name: modelId,
				provider: API,
				api: responses ? "openai-responses" : "openai-completions",
				baseUrl,
				input: ["text", "image"],
				reasoning: false,
				contextWindow: 128000,
				maxTokens: 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
		],
		api: responses ? openAIResponsesApi() : openAICompletionsApi(),
	});

export const studioModel = (chatgptModel: string) => (savedToken() ? { provider: API, modelId } : { provider: chatgptProvider(), modelId: chatgptModel });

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
