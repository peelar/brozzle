import { Effect, Schema } from "effect";
import type { Html } from "effect/ui/html";

export type Access = {
	workspace?: string;
	app: boolean;
	mac: boolean;
};

export type Session = { id: string; current: boolean; userAgent?: string; createdAt: string };
export const isDesktopAgent = (agent = "") => agent.includes("Electron/");
/** A signed-in device, named after its browser and system, such as "Safari · iPhone". */
export const device = (agent = "") => {
	const named = (names: Record<string, RegExp>) => Object.entries(names).find(([, mark]) => mark.test(agent))?.[0];
	const app = isDesktopAgent(agent) ? "Brozzle app" : named({ Edge: /Edg/, Firefox: /Firefox|FxiOS/, Chrome: /Chrome|CriOS/, Safari: /Safari/ });
	const on = named({ iPhone: /iPhone/, iPad: /iPad/, Android: /Android/, Mac: /Macintosh/, Windows: /Windows/, Linux: /Linux/ });
	return [app ?? "Browser", on].filter(Boolean).join(" · ");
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
	// A proxy in front of the studio, such as Tailscale while the studio restarts, may answer with an empty or HTML page.
	const text = await response.text();
	let result: { error?: unknown } | undefined;
	try {
		result = JSON.parse(text);
	} catch {}
	if (!response.ok || result === undefined) {
		const error = typeof result?.error === "string" && result.error;
		throw Error(error || `The studio didn’t answer (${response.status}${response.statusText ? ` ${response.statusText}` : ""}). Try again in a moment.`);
	}
	return result as T;
}

export const attempt = <A, E>(run: (signal: AbortSignal) => Promise<A>, failed: (error: { reason: string }) => E) =>
	Effect.tryPromise({ try: run, catch: (error) => (error as Error).message }).pipe(Effect.catch((reason) => Effect.succeed(failed({ reason }))));

/** A form's submit button. Primary unless the view's main action lies elsewhere. */
export const submit = <M>(h: Html.H<M>, label: string, busy: boolean, primary = true) =>
	h.button
		.class("button", primary && "primary")
		.attr("type", "submit")
		.disabled(busy)
		.children(label);
export const notice = <M>(h: Html.H<M>, text: string) => h.div.attrs({ role: "status", id: "notice" }).children(text);
