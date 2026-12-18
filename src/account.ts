import { EventEmitter } from "node:events";
import type { Credential, Models } from "@earendil-works/pi-ai";
import type { Account } from "./api.ts";
import { CHATGPT, chatgptProvider, deviceId, savedToken } from "./auth.ts";
import { Refused } from "./portable.ts";

/** The account's plan, as the access token says it. */
function plan(token = ""): string | undefined {
	try {
		return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString())["https://api.openai.com/auth"]?.chatgpt_plan_type;
	} catch {
		return undefined;
	}
}

/** How long a sign-in waits for the person. */
const VALID = 15 * 60_000;

/**
 * ChatGPT sends the browser to port 1455 of its own computer. When that isn't the studio's, the page there can't load,
 * and the person brings its address here. A wrong one is refused, so that the sign-in can go on.
 */
function checkAddress(address: unknown, link: string): string {
	const url = typeof address === "string" ? URL.parse(address.trim()) : null;
	const state = new URL(link).searchParams.get("state");
	if (!url || !["127.0.0.1", "localhost"].includes(url.hostname) || url.port !== "1455" || url.pathname !== "/auth/callback")
		throw new Refused("Copy the whole address of the page ChatGPT sent you to. It starts with http://127.0.0.1:1455.");
	if (url.searchParams.get("state") !== state) throw new Refused("This address is from another sign-in. Open ChatGPT from here again.");
	if (!url.searchParams.has("error") && (!url.searchParams.get("code") || !url.searchParams.get("client_id")))
		throw new Refused("A part of the address is missing. Copy all of it.");
	url.hostname = "127.0.0.1";
	return url.href;
}

/** The ChatGPT sign-in. It runs here, so it finishes even if the page that asked for it is closed. */
export function createAccount(
	models: Pick<Models, "getAuth" | "login">,
	valid = VALID,
	onLogin?: (browser: string, credential: Credential) => void | Promise<void>,
) {
	const changes = new EventEmitter().setMaxListeners(0);
	let state: Account = { signedIn: true };
	let initiator = "";
	let starting: Promise<void> | undefined;
	let enter: ((address: string) => void) | undefined;
	const set = (next: Account) => {
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changes.emit("change");
	};

	/** Reads the stored sign-in again and renews it if it expired. */
	const check = async (error?: Account["error"]) => {
		if (savedToken()) return set({ ...state, usingToken: true, signedIn: true, ...(error && { error }) });
		const auth = await models.getAuth(chatgptProvider()).catch(() => undefined);
		const { usingToken: _, ...current } = state;
		if (!auth) return set({ ...current, signedIn: false, ...(error && { error }) });
		// OpenAI signs a free account in and then refuses the models used here.
		if (plan(auth.auth.apiKey) === "free") return set({ error: "free", ...current, signedIn: false });
		// A sign-in with another account may have failed while this one still works.
		set({ ...current, signedIn: true, ...(error && { error }) });
	};

	/** Resolves when there is a link to open. */
	const signIn = (browser = "") => {
		if (starting && browser !== initiator) throw new Refused("Sign-in is in progress on another browser.");
		initiator = browser;
		return (starting ??= new Promise<void>((resolve, reject) => {
			const expiry = AbortSignal.timeout(valid);
			const login = models.login(
				CHATGPT,
				"oauth",
				{
					signal: expiry,
					// Asked while the sign-in also waits for the browser to come by itself.
					prompt: () => new Promise<string>((resolve) => (enter = resolve)),
					notify: (event) => {
						if (event.type !== "auth_url") return;
						set({ signedIn: state.signedIn, link: event.url });
						resolve();
					},
				},
				{ agentName: "Brozzle", getDeviceId: deviceId },
			);
			login
				.then(
					async (credential) => {
						try {
							await onLogin?.(browser, credential);
						} catch {
							console.error("The chats couldn't be moved to the new sign-in.");
						}
						set({ signedIn: false });
						await check();
					},
					async (error) => {
						const isBusy = error instanceof Error && error.message.startsWith("Port 1455 is in use");
						// The message may quote what OpenAI answered, codes included.
						console.error(`The ChatGPT sign-in ${expiry.aborted ? "expired" : "failed"}: ${error instanceof Error ? error.name : "unknown error"}`);
						set({ signedIn: state.signedIn });
						await check(expiry.aborted ? "expired" : isBusy ? "busy" : "failed");
						// The page hears of it as an event. This ends a request that still waits for a link.
						reject(new Refused("The sign-in couldn't start. Try again in a minute."));
					},
				)
				.finally(() => (starting = enter = undefined));
		}));
	};

	/** Takes the address ChatGPT sent the browser to. */
	const finish = (browser: string, address: unknown) => {
		if (!state.link || !enter || browser !== initiator) throw new Refused("This sign-in is over. Start it again.");
		enter(checkAddress(address, state.link));
	};

	return {
		get: (browser = "") => {
			if (!state.link || initiator === browser) return state;
			return { signedIn: state.signedIn, ...(state.usingToken && { usingToken: true }) } as Account;
		},
		check,
		signIn,
		finish,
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
