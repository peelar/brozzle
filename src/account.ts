import { EventEmitter } from "node:events";
import type { Models } from "@earendil-works/pi-ai";
import type { Account } from "./api.ts";
import { CHATGPT } from "./auth.ts";

/** What the access token says about the account. */
function holder(token = ""): { email?: string; plan?: string } {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
		return { email: claims["https://api.openai.com/profile"]?.email, plan: claims["https://api.openai.com/auth"]?.chatgpt_plan_type };
	} catch {
		return {};
	}
}

/** The ChatGPT sign-in. It runs here, so it finishes even if the page that asked for it is closed. */
export function createAccount(models: Models) {
	const changes = new EventEmitter().setMaxListeners(0);
	let state: Account = { signedIn: true };
	let starting: Promise<void> | undefined;
	const set = (next: Account) => {
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changes.emit("change");
	};

	/** Reads the stored sign-in again and renews it if it expired. */
	const check = async () => {
		const auth = await models.getAuth(CHATGPT).catch(() => undefined);
		if (!auth) return set({ ...state, signedIn: false });
		// OpenAI signs a free account in and then refuses the models used here.
		const { email = "That account", plan } = holder(auth.auth.apiKey);
		if (plan !== "free") return set({ signedIn: true });
		set({ error: `${email} is on the free plan. Sign in with the account that has a paid one.`, ...state, signedIn: false });
	};

	/** Resolves when there is a code to enter. */
	const signIn = () =>
		(starting ??= new Promise<void>((resolve, reject) => {
			const login = models.login(CHATGPT, "oauth", {
				signal: AbortSignal.timeout(15 * 60_000),
				// The only question is which sign-in to use.
				prompt: async () => "device_code",
				notify: (event) => {
					if (event.type !== "device_code") return;
					set({ signedIn: false, code: { url: event.verificationUri, value: event.userCode } });
					resolve();
				},
			});
			login
				.then(
					async () => {
						set({ signedIn: false });
						await check();
					},
					(error) => {
						console.error("The ChatGPT sign-in failed:", error);
						set({ signedIn: false, error: "That sign-in didn't go through. Try again." });
						reject(error);
					},
				)
				.finally(() => (starting = undefined));
		}));

	return {
		get: () => state,
		check,
		signIn,
		onChange: (listener: () => void) => {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}
