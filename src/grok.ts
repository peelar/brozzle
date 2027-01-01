/**
 * Sign in with Grok: xAI's API on a SuperGrok, X Premium or X Subscription plan. Brozzle isn't registered with xAI,
 * so this is pi-ai's sign-in. The person allows a code on xAI's page, from any device, and nothing is pasted back.
 */
import { EventEmitter } from "node:events";
import { getSupportedThinkingLevels, type Models } from "@earendil-works/pi-ai";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import type { Effort, ProviderStatus } from "./api.ts";
import { FileCredentialStore } from "./auth.ts";
import { modelRecommendation } from "./model-recommendations.ts";
import { Refused } from "./portable.ts";
import type { StudioProvider } from "./providers.ts";

export const GROK = "grok";
const XAI = "xai";
const name = "Grok";

/** How long a sign-in waits for the person. */
const VALID = 15 * 60_000;

type Open = { stop: AbortController; ready: Promise<void>; link?: string; code?: string };

export function createGrokProvider(models: Pick<Models, "getAuth" | "login">, onLogin?: () => Promise<void>, valid = VALID): StudioProvider {
	const { auth, ...xai } = xaiProvider();
	const listed = xai.getModels().toReversed();
	const credentials = new FileCredentialStore();
	const changes = new EventEmitter().setMaxListeners(0);
	const open = new Map<string, Open>();
	let state: { connected: boolean; error?: ProviderStatus["error"] } = { connected: false };
	const changed = () => void changes.emit("change");

	/** Reads the stored sign-in again and renews it if it expired. */
	const check = async (error = state.error) => {
		const connected = !!(await models.getAuth(XAI).catch(() => undefined));
		const next = { connected, ...(error && { error }) };
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changed();
	};

	/** Resolves when there is a link to open. Each browser has its own, and the first to finish ends the others. */
	const signIn = (browser: string) => {
		const current = open.get(browser);
		if (current) return current.ready;
		const stop = new AbortController();
		const expiry = AbortSignal.timeout(valid);
		const entry = { stop } as Open;
		open.set(browser, entry);
		entry.ready = new Promise<void>((resolve, reject) => {
			models
				.login(XAI, "oauth", {
					signal: AbortSignal.any([stop.signal, expiry]),
					prompt: () => Promise.reject(new Error("The Grok sign-in asks for nothing here.")),
					notify(event) {
						if (event.type !== "device_code") return;
						entry.link = event.verificationUri;
						entry.code = event.userCode;
						state = { connected: state.connected };
						changed();
						resolve();
					},
				})
				.then(
					async () => {
						open.delete(browser);
						for (const other of open.values()) other.stop.abort();
						await onLogin?.().catch(() => console.error("The chats couldn't be moved to the new Grok sign-in."));
						state = { connected: state.connected };
						await check();
					},
					async (error) => {
						open.delete(browser);
						if (!entry.link) {
							console.error("The Grok sign-in couldn't start.");
							return reject(new Refused("The sign-in couldn't start. Try again in a minute."));
						}
						if (stop.signal.aborted) return;
						const message = error instanceof Error ? error.message : "";
						const reason = expiry.aborted || /expired|timed out/.test(message) ? "expired" : /denied/.test(message) ? "declined" : "failed";
						// The error may quote what xAI answered.
						console.error(`The Grok sign-in ended: ${reason}`);
						await check(reason);
					},
				)
				// The link is gone, also when nothing else changed.
				.finally(changed);
		});
		return entry.ready;
	};

	return {
		id: GROK,
		name,
		auth: "oauth",
		supports: { fallback: true, watching: true, webSearch: true },
		redactErrors: false,
		register(target) {
			// Only the sign-in. An XAI_API_KEY on the host would otherwise connect it, and bill by use.
			target.setProvider({ ...xai, auth: { oauth: auth.oauth! } });
		},
		check: () => check(),
		status(browser = "") {
			const { link, code } = open.get(browser) ?? {};
			return { id: GROK, name, auth: "oauth", ...state, ...(link && { link, code }) };
		},
		connected: () => state.connected,
		busy: () => open.size > 0,
		models: () =>
			listed.map((model) => {
				const recommendation = state.connected ? modelRecommendation(GROK, model.id) : undefined;
				return {
					provider: GROK,
					providerName: name,
					id: model.id,
					name: model.name,
					efforts: getSupportedThinkingLevels(model) as Effort[],
					...(recommendation && { recommendation }),
				};
			}),
		defaults: () => ({ provider: GROK, model: "grok-4.7", effort: "medium" }),
		modelRef: (modelId) => ({ provider: XAI, modelId }),
		ownsPiProvider: (id) => id === XAI,
		piProviderIds: () => [XAI],
		signIn,
		async disconnect() {
			await credentials.delete(XAI);
			state = { connected: false };
			changed();
		},
		onChange(listener) {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}
