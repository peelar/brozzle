import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import { BrowserHost } from "effect/ui/html";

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

// Each settings tab owns an isolated Effect UI root. Leaving it closes its requests and subscriptions.
export const AccountPanel = Mount.make("AccountPanel", { args: { path: Schema.String } }, (host: HTMLDivElement, { path }) =>
	Effect.gen(function* () {
		const [{ Account, Devices }, { Models, Memories }, { Agents }, { default: css }] = yield* Effect.promise(() => Promise.all([
			import("./portal-account.ts"), import("./portal-preferences.ts"), import("./portal-agents.ts"), import("../../src/portal.css?inline"),
		]));
		const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		root.adoptedStyleSheets = [sheet];
		const panel = document.createElement("div");
		root.replaceChildren(panel);
		if (path === "/agents") yield* BrowserHost.mountEffect(Models, {}, panel, { head: false });
		else if (path === "/memories") yield* BrowserHost.mountEffect(Memories, {}, panel, { head: false });
		else if (path === "/mcp") yield* BrowserHost.mountEffect(Agents(), {}, panel, { head: false });
		else if (path === "/devices" || path === "/connect") yield* BrowserHost.mountEffect(Devices(path === "/connect", endSession), {}, panel, { head: false });
		else yield* BrowserHost.mountEffect(Account(panel, endSession), {}, panel, { head: false });
		return yield* Effect.never;
	}),
);
