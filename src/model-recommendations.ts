// In picker order. See docs/development.md#model-recommendations for the evidence and tested efforts.
const catalog = [
	{ id: "gpt-6.3-astra", openRouter: "openai/gpt-6.3-astra", caption: "For complex designs" },
	{ claude: "fable", openRouter: "anthropic/claude-fable-5.2", zen: "claude-fable-5-2", caption: "For the hardest designs" },
	{ claude: "opus", caption: "For complex designs" },
	{ id: "gpt-6.2-sol", openRouter: "openai/gpt-6.2-sol", caption: "For everyday designs" },
	{ id: "gpt-6-luna", openRouter: "openai/gpt-6-luna", caption: "For simple designs", apiCaption: "Good value" },
	{ openRouter: "google/gemini-4-neon", zen: "gemini-4-neon", caption: "For complex designs" },
	{ openRouter: "anthropic/claude-sonnet-5.5", zen: "claude-sonnet-5-5", caption: "For everyday designs" },
	{ claude: "sonnet", caption: "For everyday designs" },
	{ grok: "grok-4.7", caption: "For simple designs" },
	{ openRouter: "anthropic/claude-haiku-5.5", zen: "claude-haiku-5-5", caption: "Good value for simple designs" },
	{ claude: "haiku", caption: "For simple designs" },
];

/** Exact route and ID only. Compatible endpoints can advertise any ID, regardless of what they run. */
export function modelRecommendation(route: "chatgpt" | "opencode" | "claude-code" | "grok" | URL, id: string) {
	const openRouter = route instanceof URL && route.origin === "https://openrouter.ai" && route.pathname === "/api/v1";
	const openAi = route instanceof URL && route.origin === "https://api.openai.com" && route.pathname === "/v1";
	if (route instanceof URL && !openAi && !openRouter) return undefined;
	const rank = catalog.findIndex((entry) => {
		if (openRouter) return entry.openRouter === id;
		if (route === "opencode") return (entry.zen ?? entry.id) === id;
		if (route === "claude-code") return entry.claude === id;
		if (route === "grok") return entry.grok === id;
		return entry.id === id;
	});
	const entry = catalog[rank];
	return entry && { rank, caption: (route !== "chatgpt" && entry.apiCaption) || entry.caption };
}
