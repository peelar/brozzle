import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

export const workspace = () => typeof document !== "undefined" && !!document.documentElement.dataset.workspace;
/** A studio the Mac app made has no passwords, so its person has no account to change. */
export const hasAccount = () => workspace() && !("passwordless" in document.documentElement.dataset);
export const sessions = workspace() ? new BroadcastChannel("brozzle-session") : null;

// Both the account form and the event stream can observe the end of one session.
let leaving = false;
export function endSession() {
	if (leaving) return;
	leaving = true;
	sessions?.postMessage("changed");
	location.replace("/login");
}

// Keep account forms and credentials out of the studio model. Each tab gets its own scoped styles and event handlers.
export const AccountPanel = Mount.make("AccountPanel", { args: { path: Schema.String } }, (host: HTMLDivElement, { path }) =>
	Effect.gen(function* () {
		const root = host.attachShadow({ mode: "open" });
		const [{ renderPortal }, { default: css }] = yield* Effect.promise(() => Promise.all([
			import("../../src/portal.js"), import("../../src/portal.css?inline"),
		]));
		const style = document.createElement("style");
		style.textContent = css;
		root.innerHTML = '<div role="status" id="notice"></div><div id="view"></div>';
		root.prepend(style);
		yield* Effect.promise(() => renderPortal(root, path, endSession));
		return yield* Effect.never;
	}),
);
