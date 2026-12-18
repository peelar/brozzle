import { Effect, Schema } from "effect";
import type { Html } from "effect/ui/html";

export type Access = {
	workspace?: string;
	app: boolean;
	password: boolean;
	passwords: boolean;
	open: boolean;
	name?: string;
	email?: string;
	verified: boolean;
	mail: boolean;
};

// The standalone entry needs no studio, router or design engines.
export const wire = <T>(): Schema.Codec<T> => Schema.Any;
export const date = (value: string) => new Date(value).toLocaleString();

export async function request<T>(signal: AbortSignal, url: string, data?: unknown): Promise<T> {
	const response = await fetch(
		url,
		data
			? {
					signal,
					method: "POST",
					body: JSON.stringify(data),
					headers: { "content-type": "application/json" },
				}
			: { signal },
	);
	const result = await response.json();
	if (!response.ok) throw Error(result.error || "Something went wrong. Try again.");
	return result;
}

export const attempt = <A, E>(run: (signal: AbortSignal) => Promise<A>, failed: (error: { reason: string }) => E) =>
	Effect.tryPromise({ try: run, catch: (error) => (error as Error).message }).pipe(Effect.catch((reason) => Effect.succeed(failed({ reason }))));

// Read private fields only in the command. Neither the message log nor model snapshots contain credentials.
export function credentials(root: ParentNode, id: string) {
	const form = root.querySelector<HTMLFormElement>(`form#${id}`)!;
	const data = Object.fromEntries(new FormData(form));
	if (typeof data.code === "string") data.code = data.code.trim();
	return data;
}

export const password = <M>(h: Html.H<M>) =>
	h.label.children(
		"New password · 12 characters minimum",
		h.input.attrs({ type: "password", required: "", name: "password", minlength: "12", autocomplete: "new-password" }),
	);
export const codeField = <M>(h: Html.H<M>, label: string) =>
	h.label.children(
		label,
		h.input.attrs({ type: "text", name: "code", required: "", autocomplete: "one-time-code", autocapitalize: "none", spellcheck: "false" }),
	);
export const submit = <M>(h: Html.H<M>, label: string, busy: boolean) => h.button.class("primary").attr("type", "submit").disabled(busy).children(label);
export const notice = <M>(h: Html.H<M>, text: string) => h.div.attrs({ role: "status", id: "notice" }).children(text);
