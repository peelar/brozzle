import type { Models } from "@earendil-works/pi-ai";
import { apiBase, CHATGPT, savedToken } from "./auth.ts";
import { Refused } from "./portable.ts";

const formats = new Map([
	["audio/webm", "webm"],
	["audio/mp4", "m4a"],
	["audio/ogg", "ogg"],
	["audio/wav", "wav"],
]);
export const MAX_AUDIO = 12 * 1024 * 1024;

// Use the same workspace and destination as chat. A clip is never saved as an attachment.
export async function transcribe(audio: Blob, models: Pick<Models, "getAuth">, signal: AbortSignal) {
	const type = audio.type.split(";")[0]!;
	const extension = formats.get(type);
	if (!extension || !audio.size || audio.size > MAX_AUDIO) throw new Refused("Record a shorter audio clip in a supported browser.");
	const form = new FormData();
	form.set("file", audio.slice(0, audio.size, type), "audio." + extension);
	const headers = new Headers();
	const token = savedToken();
	let url: string;
	if (token) {
		url = apiBase + "/audio/transcriptions";
		headers.set("authorization", "Bearer " + token.key);
		form.set("model", process.env.TRANSCRIPTION_MODEL ?? "gpt-4o-mini-transcribe");
	} else {
		// Codex's ChatGPT dictation endpoint takes a single multipart file.
		const auth = await models.getAuth(CHATGPT).catch(() => undefined);
		const key = auth?.auth.apiKey;
		if (!key) throw new Refused("Connect ChatGPT or an API token in Connections to dictate.");
		url = "https://chatgpt.com/backend-api/transcribe";
		headers.set("authorization", "Bearer " + key);
		try {
			const claims = JSON.parse(Buffer.from(key.split(".")[1]!, "base64url").toString());
			const account = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
			if (account) headers.set("chatgpt-account-id", account);
		} catch {
			throw new Refused("Sign in to ChatGPT again to dictate.");
		}
	}
	// Provider errors can contain credentials. Never forward them to the browser or logs.
	const response = await fetch(url, {
		method: "POST",
		body: form,
		headers,
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
	}).catch(() => null);
	if (!response?.ok) {
		await response?.body?.cancel();
		throw new Refused(
			token
				? "Couldn’t transcribe. Check that your API provider supports audio transcription and the configured model."
				: "ChatGPT couldn’t transcribe that recording. Try again or check your sign-in.",
		);
	}
	const result = await response.json().catch(() => null);
	if (typeof result?.text !== "string" || !result.text.trim()) throw new Refused("No speech detected. Try again closer to the microphone.");
	return { text: result.text.trim() };
}
