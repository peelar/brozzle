// In picker order. See docs/development.md#model-recommendations for the evidence and tested efforts.
const catalog = [
	{ id: "gpt-6.3-astra", openRouter: "openai/gpt-6.3-astra", caption: "For complex designs" },
	{ id: "gpt-6.2-sol", openRouter: "openai/gpt-6.2-sol", caption: "For everyday designs" },
	{ id: "gpt-6-luna", openRouter: "openai/gpt-6-luna", caption: "For simple designs", apiCaption: "Good value" },
	{ openRouter: "google/gemini-4-neon", caption: "For complex designs" },
	{ openRouter: "anthropic/claude-sonnet-5.5", caption: "For everyday designs" },
	{ openRouter: "anthropic/claude-haiku-5.5", caption: "Good value for simple designs" },
];

/** Exact route and ID only. Compatible endpoints can advertise any ID, regardless of what they run. */
export function modelRecommendation(route: "chatgpt" | URL, id: string) {
	const openRouter = route instanceof URL && route.origin === "https://openrouter.ai" && route.pathname === "/api/v1";
	const openAi = route instanceof URL && route.origin === "https://api.openai.com" && route.pathname === "/v1";
	if (route !== "chatgpt" && !openAi && !openRouter) return undefined;
	const rank = catalog.findIndex((entry) => (openRouter ? entry.openRouter : entry.id) === id);
	const entry = catalog[rank];
	return entry && { rank, caption: (route !== "chatgpt" && entry.apiCaption) || entry.caption };
}
