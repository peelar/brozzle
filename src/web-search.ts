/**
 * Web search for the agent, run by OpenAI or xAI: the Responses API's own `web_search` tool, which a ChatGPT
 * plan allows (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations), and so does an API
 * token for OpenAI itself. xAI has the same tool (https://docs.grok.com/developers/tools/web-search). Other
 * OpenAI-compatible providers go through Chat Completions, which has no such tool, so there the agents say that they
 * can't search.
 */
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/pi-durable";
import { compatibleApi } from "./api-provider.ts";
import { API, CHATGPT, CODEX } from "./auth.ts";

const on = process.env.WEB_SEARCH !== "0";
/** The models whose account or workspace refused the tool. They go on without it until the studio restarts. */
const refused = new Set<string>();
const key = ({ provider, modelId }: { provider: string; modelId: string }) => `${provider}/${modelId}`;
let searching = (provider: string) => [CHATGPT, CODEX].includes(provider) || (provider === API && compatibleApi.webSearch);

/** Lets the studio's provider registry supply per-provider web search support. */
export function setWebSearchCheck(check: (piProviderId: string) => boolean) {
	searching = check;
}

function unavailable(model: { provider: string; modelId: string } | undefined): string | undefined {
	if (!on) return "the studio's host turned web search off";
	if (!model || !searching(model.provider))
		return "it works only with Sign in with ChatGPT or Grok, or an OpenAI API key, and this model's provider doesn't support it";
	if (refused.has(key(model))) return "the provider refused it for this account or model";
	return undefined;
}

const SEARCH = `# Web search
Search the web before designing around a part someone can buy, such as a display, connector, screw or board: for its dimensions, its datasheet drawing, or where to buy it. Prefer the maker's datasheet or drawing to a shop listing, and say when a size comes only from a listing.
Give each source as a Markdown link next to what it supports, such as [Waveshare 2.13" e-paper datasheet](https://www.waveshare.com/...). Only link pages you read; never invent one.`;

const NO_SEARCH = (reason: string) => `# Web search
You can't search the web here: ${reason}. Use a published standard size when there is one; otherwise choose a typical size and name it as an assumption the user can correct on the model, or by sending the part's datasheet. Never present a size from memory as looked up.`;

export const webSearch = defineExtension({
	name: "web-search",
	sections: [
		section("web-search", ({ agent }) => {
			const reason = unavailable(agent.model);
			return reason ? NO_SEARCH(reason) : SEARCH;
		}),
	],
	hooks: [
		hook(GenerationTask, {
			beforeProviderRequest: ({ model, payload }) => {
				if (!["openai-responses", "openai-codex-responses"].includes(model.api)) return undefined;
				if (unavailable({ provider: model.provider, modelId: model.id })) return undefined;
				const body = payload as { tools?: unknown[] };
				return { payload: { ...body, tools: [...(body.tools ?? []), { type: "web_search" }] } };
			},
			// A workspace or model may refuse the tool. That request fails, and the next ones go without it.
			afterResponse: (message) => {
				if (message.stopReason === "error" && /web_search/.test(message.errorMessage ?? ""))
					refused.add(key({ provider: message.provider, modelId: message.model }));
			},
		}),
	],
});
