import { randomBytes } from "node:crypto";
import { createModels, InMemoryCredentialStore, type Models } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { CHATGPT, identity, printerOwner } from "./auth.ts";
import { connectFromBrowser } from "./printers.ts";

// A fresh login must neither replace the agent's credentials nor broadcast its code to other tabs.
function privateLogin() {
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	if (!models.getProvider(CHATGPT)) models.setProvider(openaiCodexProvider());
	return models;
}

type Session = {
	stop: AbortController;
	code?: { url: string; value: string };
	state: "waiting" | "verified" | "denied";
	attempts: number;
	busy: boolean;
};

export function printerSetup(refresh: () => Promise<unknown>, login: () => Pick<Models, "login"> = privateLogin, lifetime = 10 * 60_000, connect = connectFromBrowser) {
	const sessions = new Map<string, Session>();
	const starts: number[] = [];
	const refused = { error: "Verify the studio owner’s ChatGPT account to connect a printer." };
	return async (action: string, ticket: string, body: () => Promise<unknown>) => {
		try {
			if (action === "begin") {
				const owner = printerOwner();
				if (!owner || !/^[a-f0-9]{64}$/.test(owner)) return { error: "Sign in with ChatGPT first. If you’re signed in, check the studio owner settings." };
				const now = Date.now();
				while (starts.length && starts[0] <= now - 60_000) starts.shift();
				if (sessions.size >= 5 || starts.length >= 5) return { error: "Too many verification requests. Try again later." };
				starts.push(now);
				const token = randomBytes(32).toString("base64url");
				const stop = new AbortController();
				const session: Session = { stop, state: "waiting", attempts: 0, busy: false };
				sessions.set(token, session);
				const expiry = setTimeout(() => stop.abort(), lifetime).unref();
				stop.signal.onabort = () => {
					clearTimeout(expiry);
					sessions.delete(token);
				};
				void login().login(CHATGPT, "oauth", {
					signal: stop.signal,
					prompt: async () => "device_code",
					notify(event) {
						if (event.type === "device_code") session.code = { url: event.verificationUri, value: event.userCode };
					},
				}).then((credential) => {
					session.state = identity(credential) === owner ? "verified" : "denied";
				}, () => { session.state = "denied"; }).finally(() => { delete session.code; });
				return { token };
			}
			const session = sessions.get(ticket);
			if (!session) return refused;
			if (action === "cancel" || session.state === "denied") {
				session.stop.abort();
				return action === "cancel" ? {} : refused;
			}
			if (action === "status") return { state: session.state, code: session.code };
			if (action !== "connect" || session.state !== "verified" || session.busy) return refused;
			session.busy = true;
			try {
				const input = await body();
				if (session.stop.signal.aborted) return refused;
				const result = await connect(input);
				if ("name" in result) {
					session.stop.abort();
					void refresh().catch(() => {});
				} else if (++session.attempts >= 5) {
					session.stop.abort();
					return refused;
				}
				return result;
			} finally {
				session.busy = false;
			}
		} catch {
			// Parser and transport errors may include the access code.
			return { error: "Couldn’t complete setup. Check the connection and try again." };
		}
	};
}
