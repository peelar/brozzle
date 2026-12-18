import { EventEmitter } from "node:events";
import type { Models } from "@earendil-works/pi-ai";
import type { Account } from "./api.ts";
import { API, CHATGPT, CODEX, chatgptProvider, FileCredentialStore, savedToken } from "./auth.ts";
import { type Attempt, register, registration, revoke, SignInError, startSignIn } from "./chatgpt.ts";
import { Refused } from "./portable.ts";

/** The account's plan, as a Codex access token says it. */
function plan(token = ""): string | undefined {
	try {
		return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString())["https://api.openai.com/auth"]?.chatgpt_plan_type;
	} catch {
		return undefined;
	}
}

/** How long a sign-in waits for the person. */
const VALID = 15 * 60_000;

type Open = { stop: AbortController; ready: Promise<void>; link?: string; enter?: Attempt["enter"] };

/**
 * The ChatGPT sign-in. It runs here, so it finishes even if the page that asked for it is closed. Each browser has its
 * own, and the first to finish ends the others.
 */
export function createAccount(models: Pick<Models, "getAuth">, valid = VALID, onLogin?: (browser: string) => void | Promise<void>) {
	const credentials = new FileCredentialStore();
	const changes = new EventEmitter().setMaxListeners(0);
	const open = new Map<string, Open>();
	let state: Account = { signedIn: true };
	const set = (next: Account) => {
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changes.emit("change");
	};

	/** Reads the stored sign-in again and renews it if it expired. A sign-in with another account may have failed while this one still works. */
	const check = async (error = state.error) => {
		const usingToken = !!savedToken();
		const provider = chatgptProvider();
		const auth = usingToken ? undefined : await models.getAuth(provider).catch(() => undefined);
		// OpenAI signs a free account in and then refuses the models used here.
		const free = plan(auth?.auth.apiKey) === "free";
		const email = usingToken ? undefined : registration()?.email;
		const problem = free ? "free" : error;
		set({
			signedIn: usingToken || (!!auth && !free),
			...(usingToken && { usingToken: true }),
			...(email && { email }),
			...(auth && !free && provider === CODEX && { legacy: true }),
			...(problem && { error: problem }),
		});
	};

	/** The registration to sign in with again. One made before Brozzle kept them is in the credential alone. */
	const saved = async () => {
		const credential = await credentials.read(CHATGPT);
		return registration() ?? (credential?.type === "oauth" && typeof credential.clientId === "string" ? { clientId: credential.clientId } : undefined);
	};

	/** Resolves when there is a link to open. `another` registers Brozzle again, for another account or workspace. */
	const signIn = (browser = "", another = false) => {
		const current = open.get(browser);
		if (current) return current.ready;
		const stop = new AbortController();
		const expiry = AbortSignal.timeout(valid);
		const entry = { stop } as Open;
		open.set(browser, entry);
		const end = () => {
			if (open.get(browser) === entry) open.delete(browser);
		};
		entry.ready = (async () => {
			const consent = state.error === "declined";
			let attempt: Attempt;
			try {
				attempt = await startSignIn({ saved: another ? undefined : await saved(), consent, signal: AbortSignal.any([stop.signal, expiry]) });
			} catch (error) {
				end();
				console.error("The ChatGPT sign-in couldn't start:", error instanceof Error ? error.message : "unknown error");
				throw new Refused("The sign-in couldn't start. Try again in a minute.");
			}
			entry.link = attempt.link;
			entry.enter = attempt.enter;
			const { error: _, ...rest } = state;
			state = rest;
			changes.emit("change");
			attempt.result.then(
				async ({ credential, registration: next }) => {
					end();
					for (const other of open.values()) other.stop.abort();
					const before = await credentials.read(CHATGPT);
					await credentials.modify(CHATGPT, async () => credential);
					register(next);
					// Another account replaced it, so its session ends.
					if (before?.type === "oauth" && before.clientId !== next.clientId) void revoke(before);
					try {
						await onLogin?.(browser);
					} catch {
						console.error("The chats couldn't be moved to the new sign-in.");
					}
					await check();
					changes.emit("change");
				},
				async (error) => {
					end();
					if (stop.signal.aborted) return void changes.emit("change");
					const reason = expiry.aborted ? "expired" : error instanceof SignInError ? error.reason : "failed";
					// The error may quote what OpenAI answered, codes included.
					console.error(`The ChatGPT sign-in ended: ${reason}`);
					await check(reason);
					changes.emit("change");
				},
			);
		})();
		return entry.ready;
	};

	return {
		get: (browser = ""): Account => {
			const link = open.get(browser)?.link;
			return link ? { ...state, link } : state;
		},
		check,
		signIn,
		/** Takes the address ChatGPT sent the browser to. */
		finish(browser: string, address: unknown) {
			const entry = open.get(browser);
			if (!entry?.enter) throw new Refused("This sign-in is over. Start it again.");
			entry.enter(address);
		},
		busy: () => open.size > 0,
		/** Ends the session at OpenAI and forgets it here. The registration stays, so signing in again doesn't make another. */
		async signOut() {
			const confirmed = await revoke(await credentials.read(CHATGPT));
			for (const id of [API, CHATGPT, CODEX]) await credentials.delete(id);
			const kept = registration();
			if (kept) register({ ...kept, idToken: undefined });
			const { error: __, ...rest } = state;
			state = rest;
			await check(confirmed ? undefined : "unrevoked");
		},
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
