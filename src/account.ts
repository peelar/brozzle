import { EventEmitter } from "node:events";
import type { Credential, Models } from "@earendil-works/pi-ai";
import type { Account } from "./api.ts";
import { CHATGPT, savedToken } from "./auth.ts";
import { Refused } from "./portable.ts";

/** The account's plan, as the access token says it. */
function plan(token = ""): string | undefined {
	try {
		return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString())["https://api.openai.com/auth"]?.chatgpt_plan_type;
	} catch {
		return undefined;
	}
}

/** How long a code can be entered. */
const VALID = 15 * 60_000;

/** The ChatGPT sign-in. It runs here, so it finishes even if the page that asked for it is closed. */
export function createAccount(models: Pick<Models, "getAuth" | "login">, valid = VALID, onLogin?: (browser: string, credential: Credential) => void | Promise<void>) {
	const changes = new EventEmitter().setMaxListeners(0);
	let state: Account = { signedIn: true };
	let initiator = "";
	let starting: Promise<void> | undefined;
	const set = (next: Account) => {
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changes.emit("change");
	};

	/** Reads the stored sign-in again and renews it if it expired. */
	const check = async (error?: Account["error"]) => {
		if (savedToken()) return set({ ...state, usingToken: true, signedIn: true, ...(error && { error }) });
		const auth = await models.getAuth(CHATGPT).catch(() => undefined);
		const { usingToken: _, ...current } = state;
		if (!auth) return set({ ...current, signedIn: false, ...(error && { error }) });
		// OpenAI signs a free account in and then refuses the models used here.
		if (plan(auth.auth.apiKey) === "free") return set({ error: "free", ...current, signedIn: false });
		// A sign-in with another account may have failed while this one still works.
		set({ ...current, signedIn: true, ...(error && { error }) });
	};

	/** Resolves when there is a code to enter. */
	const signIn = (browser = "") => {
		if (starting && browser !== initiator) throw new Refused("Sign-in is in progress on another browser.");
		initiator = browser;
		return (starting ??= new Promise<void>((resolve, reject) => {
			const expiry = AbortSignal.timeout(valid);
			const login = models.login(CHATGPT, "oauth", {
				signal: expiry,
				// The only question is which sign-in to use.
				prompt: async () => "device_code",
				notify: (event) => {
					if (event.type !== "device_code") return;
					set({ signedIn: state.signedIn, code: { url: event.verificationUri, value: event.userCode } });
					resolve();
				},
			});
			login
				.then(
					async (credential) => {
						try {
							if (browser) await onLogin?.(browser, credential);
						} catch {
							console.error("Could not save the browser session.");
						}
						set({ signedIn: false });
						await check();
					},
					async (error) => {
						// The message may quote what OpenAI answered, codes included.
						console.error(`The ChatGPT sign-in ${expiry.aborted ? "expired" : "failed"}: ${error instanceof Error ? error.name : "unknown error"}`);
						set({ signedIn: state.signedIn });
						await check(expiry.aborted ? "expired" : "failed");
						// The page hears of it as an event. This ends a request that still waits for a code.
						reject(new Refused("OpenAI gave no code. Try again in a minute."));
					},
				)
				.finally(() => (starting = undefined));
		}));
	};

	return {
		get: (browser = "") => {
			if (!state.code || initiator === browser) return state;
			return { signedIn: state.signedIn, ...(state.usingToken && { usingToken: true }) } as Account;
		},
		check,
		signIn,
		busy: () => !!starting,
		tokenConnected() {
			state = { signedIn: true, usingToken: true };
			changes.emit("change");
		},
		onChange: (listener: () => void) => {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}
