/**
 * Sign in with ChatGPT for open-source apps, as OpenAI describes it at
 * https://developers.openai.com/siwc/token-sharing-open-source/sign-in. The first sign-in registers Brozzle in the
 * person's ChatGPT account and workspace; later ones reuse that registration.
 */
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import { DATA_DIR, deviceId, writeSecret } from "./auth.ts";
import { Refused } from "./portable.ts";

const ISSUER = "https://auth.openai.com";
const RESOURCE = "https://api.openai.com/v1";
const PLAN = "chatgpt.tokens.use.direct";
const SCOPE = `openid profile email offline_access resource.invoke ${PLAN}`;
/** The pi-ai provider refreshes the token this long before it runs out. */
const MARGIN = 3 * 60_000;

/** What ChatGPT issued to this studio. It stays after signing out, so that signing in again doesn't register Brozzle again. */
export type Registration = { clientId: string; subject?: string; email?: string; idToken?: string };
const FILE = join(DATA_DIR, "chatgpt.json");

export function registration(): Registration | undefined {
	try {
		return JSON.parse(readFileSync(FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}
export const register = (next: Registration) => writeSecret(FILE, next);

/** Why a sign-in ended without one. The message never quotes what OpenAI answered. */
export class SignInError extends Error {
	readonly reason: "declined" | "failed" | "other-account";
	constructor(reason: SignInError["reason"]) {
		super(`The ChatGPT sign-in ended: ${reason}.`);
		this.reason = reason;
	}
}

const random = () => randomBytes(32).toString("base64url");

const PAGE = (text: string) =>
	`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Brozzle</title><body style="font:16px system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem"><h1 style="font-size:1.25rem">Brozzle</h1><p>${text}</p>`;

export type Signed = { credential: Credential; registration: Registration };

export type Attempt = {
	/** Where the person allows Brozzle. */
	link: string;
	/** Takes the address ChatGPT sent the browser to, when the studio's own page couldn't receive it. */
	enter: (address: unknown) => void;
	result: Promise<Signed>;
};

/**
 * Opens a sign-in. ChatGPT sends the browser back to a port on 127.0.0.1, which reaches the studio only when the browser
 * runs on the same computer. Each sign-in has its own port, so several can be open at once, also next to Codex's.
 * `saved` signs in again with the registration ChatGPT issued before, without one a new one is made.
 */
export async function startSignIn({ saved, consent, signal }: { saved?: Registration; consent?: boolean; signal: AbortSignal }): Promise<Attempt> {
	const state = random();
	const nonce = random();
	const verifier = random();
	let arrive!: (address: URL) => void;
	const arrived = new Promise<URL>((resolve) => (arrive = resolve));
	let done = false;
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname !== "/auth/callback" || url.searchParams.get("state") !== state || done) return void response.writeHead(404).end();
		done = true;
		const denied = url.searchParams.has("error");
		response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		response.end(PAGE(denied ? "ChatGPT didn't connect. Go back to Brozzle to try again." : "Brozzle is connecting to ChatGPT. You can close this tab."));
		arrive(url);
	});
	await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
	// An open sign-in doesn't keep the studio from stopping.
	server.unref();
	const close = () => {
		server.close();
		server.closeAllConnections();
	};
	signal.addEventListener("abort", close, { once: true });
	const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/auth/callback`;

	const link = new URL(`${ISSUER}/api/accounts/authorize`);
	link.search = new URLSearchParams({
		client_id: saved?.clientId ?? "dynamic_agent_client",
		...(saved
			? { ...(saved.email && { login_hint: saved.email }), ...(saved.idToken && { id_token_hint: saved.idToken }), ...(consent && { prompt: "consent" }) }
			: { agent_name_hint: "Brozzle" }),
		ext_agent_host_id: `urn:uuid:${deviceId().toLowerCase()}`,
		response_type: "code",
		redirect_uri: redirect,
		scope: SCOPE,
		resource: RESOURCE,
		state,
		nonce,
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
	}).toString();

	const result = (async () => {
		const aborted = new Promise<never>((_, reject) => {
			const stop = () => reject(signal.reason);
			if (signal.aborted) stop();
			signal.addEventListener("abort", stop, { once: true });
		});
		try {
			const url = await Promise.race([arrived, aborted]);
			return await complete(url);
		} finally {
			close();
		}
	})();

	async function complete(url: URL): Promise<Signed> {
		if (url.searchParams.has("error")) throw new SignInError(url.searchParams.get("error") === "access_denied" ? "declined" : "failed");
		const code = url.searchParams.get("code");
		const returned = url.searchParams.get("client_id");
		if (saved && returned && returned !== saved.clientId) throw new SignInError("failed");
		const clientId = saved?.clientId ?? returned;
		if (!code || !clientId || clientId === "dynamic_agent_client") throw new SignInError("failed");
		// A code can expire after ChatGPT registered Brozzle. The next sign-in then uses this registration.
		if (!saved) register({ clientId });
		const tokens = await token(
			{ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE },
			signal,
		);
		const identity = await checkIdentity(tokens.id_token, clientId, nonce);
		if (saved?.subject && identity.sub !== saved.subject) throw new SignInError("other-account");
		const scopes = typeof tokens.scope === "string" ? tokens.scope.split(/\s+/) : [];
		if (!scopes.includes(PLAN)) throw new SignInError("declined");
		if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string" || typeof tokens.expires_in !== "number")
			throw new SignInError("failed");
		return {
			credential: {
				type: "oauth",
				access: tokens.access_token,
				refresh: tokens.refresh_token,
				expires: Date.now() + tokens.expires_in * 1000 - MARGIN,
				clientId,
				scopes,
			},
			registration: { clientId, subject: identity.sub, email: identity.email, idToken: tokens.id_token as string },
		};
	}

	return {
		link: link.href,
		result,
		enter: (address) => {
			const url = typeof address === "string" ? URL.parse(address.trim()) : null;
			if (!url || `${url.origin}${url.pathname}` !== redirect)
				throw new Refused(`Copy the whole address of the page ChatGPT sent you to. It starts with ${redirect.replace(/\/auth\/callback$/, "")}.`);
			if (url.searchParams.get("state") !== state) throw new Refused("This address is from another sign-in. Open ChatGPT from here again.");
			if (!url.searchParams.has("error") && !url.searchParams.get("code")) throw new Refused("A part of the address is missing. Copy all of it.");
			if (done) throw new Refused("This sign-in is over. Start it again.");
			done = true;
			arrive(url);
		},
	};
}

async function token(body: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
	const response = await fetch(`${ISSUER}/api/accounts/oauth/token`, {
		method: "POST",
		headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body),
		signal,
	});
	// The answer may quote the code. Only its status is kept.
	if (!response.ok) throw new SignInError("failed");
	return response.json();
}

/** Checks the ID token as OpenAI asks: its signature, issuer, audience, expiry and this sign-in's nonce. */
async function checkIdentity(idToken: unknown, clientId: string, nonce: string): Promise<{ sub: string; email?: string }> {
	if (typeof idToken !== "string") throw new SignInError("failed");
	const [head, body, signature] = idToken.split(".");
	try {
		const header = JSON.parse(Buffer.from(head!, "base64url").toString());
		const claims = JSON.parse(Buffer.from(body!, "base64url").toString());
		const { keys } = (await (await fetch(`${ISSUER}/.well-known/jwks.json`)).json()) as { keys: (JsonWebKey & { kid?: string })[] };
		const key = keys.find(({ kid }) => kid === header.kid);
		const audience = [claims.aud].flat();
		const valid =
			header.alg === "RS256" &&
			key &&
			verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key, format: "jwk" }), Buffer.from(signature!, "base64url")) &&
			claims.iss === ISSUER &&
			audience.includes(clientId) &&
			claims.exp * 1000 > Date.now() - 60_000 &&
			claims.nonce === nonce &&
			typeof claims.sub === "string";
		if (valid) return { sub: claims.sub, ...(typeof claims.email === "string" && { email: claims.email }) };
	} catch {}
	throw new SignInError("failed");
}

/** Ends the session at OpenAI. False when OpenAI didn't confirm it, so the person can disconnect Brozzle in ChatGPT. */
export async function revoke(credential: Credential | undefined): Promise<boolean> {
	if (credential?.type !== "oauth" || typeof credential.clientId !== "string") return true;
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const response = await fetch(`${ISSUER}/api/accounts/oauth/revoke`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ token: credential.refresh, token_type_hint: "refresh_token", client_id: credential.clientId }),
				signal: AbortSignal.timeout(10_000),
			});
			if (response.ok) return true;
			if (response.status < 500) return false;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
	}
	return false;
}
