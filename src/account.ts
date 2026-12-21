import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Models } from "@earendil-works/pi-ai";
import type { ProviderStatus } from "./api.ts";
import { CHATGPT, CODEX, chatgptProvider, FileCredentialStore } from "./auth.ts";
import { type Attempt, register, registration, revoke, SignInError, startSignIn } from "./chatgpt.ts";
import { diagnose } from "./diagnostics.ts";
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

type Open = { stop: AbortController; ready: Promise<void>; attempt_id: string; started: number; pasted?: boolean; link?: string; enter?: Attempt["enter"] };
const elapsed = ({ started }: Open) => Math.round(performance.now() - started);

export type ChatGptState = {
	signedIn: boolean;
	email?: string;
	legacy?: boolean;
	link?: string;
	error?: ProviderStatus["error"];
};

/**
 * The ChatGPT sign-in. It runs here, so it finishes even if the page that asked for it is closed. Each browser has its
 * own, and the first to finish ends the others.
 */
export function createAccount(models: Pick<Models, "getAuth">, valid = VALID, onLogin?: (browser: string) => void | Promise<void>) {
	const credentials = new FileCredentialStore();
	const changes = new EventEmitter().setMaxListeners(0);
	const open = new Map<string, Open>();
	let state: ChatGptState = { signedIn: false };
	const set = (next: ChatGptState) => {
		if (JSON.stringify(next) === JSON.stringify(state)) return;
		state = next;
		changes.emit("change");
	};

	/** Reads the stored sign-in again and renews it if it expired. A sign-in with another account may have failed while this one still works. */
	const check = async (error = state.error) => {
		const provider = chatgptProvider();
		const auth = await models.getAuth(provider).catch(() => undefined);
		// OpenAI signs a free account in and then refuses the models used here.
		const free = plan(auth?.auth.apiKey) === "free";
		const email = registration()?.email;
		const problem = free ? "free" : error;
		set({
			signedIn: !!auth && !free,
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
		const attempt_id = randomUUID();
		const entry = { stop, attempt_id, started: performance.now() } as Open;
		open.set(browser, entry);
		const end = () => {
			if (open.get(browser) === entry) open.delete(browser);
		};
		const finished = (outcome: "connected" | "declined" | "other-account" | "failed" | "expired" | "superseded" | "free" | "save_failed") =>
			diagnose({
				event: "chatgpt.sign_in",
				stage: "finished",
				attempt_id,
				duration_ms: elapsed(entry),
				outcome,
				...(entry.pasted ? { method: "paste" } : outcome !== "expired" && outcome !== "superseded" ? { method: "loopback" } : {}),
			});
		entry.ready = (async () => {
			const consent = state.error === "declined";
			let attempt: Attempt;
			try {
				attempt = await startSignIn({ saved: another ? undefined : await saved(), consent, signal: AbortSignal.any([stop.signal, expiry]) });
			} catch {
				end();
				diagnose({ event: "chatgpt.sign_in", stage: "finished", attempt_id, duration_ms: elapsed(entry), outcome: "start_failed" });
				console.error("The ChatGPT sign-in couldn't start.");
				throw new Refused("The sign-in couldn't start. Try again in a minute.");
			}
			entry.link = attempt.link;
			entry.enter = attempt.enter;
			diagnose({ event: "chatgpt.sign_in", stage: "link_ready", attempt_id, duration_ms: elapsed(entry) });
			const { error: _, ...rest } = state;
			state = rest;
			changes.emit("change");
			attempt.result.then(
				async ({ credential, registration: next }) => {
					end();
					for (const other of open.values()) other.stop.abort();
					try {
						const before = await credentials.read(CHATGPT);
						await credentials.modify(CHATGPT, async () => credential);
						register(next);
						// Another account replaced it, so its session ends.
						if (before?.type === "oauth" && before.clientId !== next.clientId) void revoke(before);
					} catch {
						finished("save_failed");
						console.error("The ChatGPT sign-in couldn't be saved.");
						await check("failed");
						changes.emit("change");
						return;
					}
					try {
						await onLogin?.(browser);
					} catch {
						console.error("The chats couldn't be moved to the new sign-in.");
					}
					await check();
					finished(state.signedIn ? "connected" : state.error === "free" ? "free" : "failed");
					changes.emit("change");
				},
				async (error) => {
					end();
					if (stop.signal.aborted) {
						finished("superseded");
						return void changes.emit("change");
					}
					const reason = expiry.aborted ? "expired" : error instanceof SignInError ? error.reason : "failed";
					finished(reason);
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
		get: (browser = ""): ChatGptState => {
			const link = open.get(browser)?.link;
			return link ? { ...state, link } : state;
		},
		check,
		signIn,
		finish(browser: string, address: unknown) {
			const entry = open.get(browser);
			if (!entry?.enter) {
				diagnose({ event: "chatgpt.sign_in", stage: "callback_rejected", outcome: "no_attempt", method: "paste" });
				throw new Refused("This sign-in is over. Start it again.");
			}
			const detail = { event: "chatgpt.sign_in", attempt_id: entry.attempt_id, duration_ms: elapsed(entry), method: "paste" } as const;
			try {
				entry.enter(address);
			} catch (error) {
				diagnose({ ...detail, stage: "callback_rejected", outcome: "invalid_callback" });
				throw error;
			}
			entry.pasted = true;
			diagnose({ ...detail, stage: "callback_accepted" });
		},
		busy: () => open.size > 0,
		/** Ends the session at OpenAI and forgets it here. The registration stays, so signing in again doesn't make another. */
		async signOut() {
			const confirmed = await revoke(await credentials.read(CHATGPT));
			for (const id of [CHATGPT, CODEX]) await credentials.delete(id);
			const kept = registration();
			if (kept) register({ ...kept, idToken: undefined });
			const { error: __, ...rest } = state;
			state = rest;
			await check(confirmed ? undefined : "unrevoked");
		},
		onChange: (listener: () => void) => {
			changes.on("change", listener);
			return () => void changes.off("change", listener);
		},
	};
}
