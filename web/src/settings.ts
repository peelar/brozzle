import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { connectionsView } from "./connections.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { IconLink } from "./ui.ts";

const tabs = {
	Account: "Account",
	Connections: "Connections",
	Memories: "Memories",
	Integrations: "Integrations",
	Sharing: "Sharing",
};
type Tab = keyof typeof tabs;
const keys = Object.keys(tabs) as Tab[];
const workspace = () => typeof document !== "undefined" && !!document.documentElement.dataset.workspace;
export const sessions = workspace() ? new BroadcastChannel("brozzle-session") : null;

export const settingsLink = (h: Html.H<typeof Message.Type>, model: StudioModel) =>
	IconLink(h, { icon: "settings", label: "Settings", href: workspace() ? AppRoute.Account.href() : AppRoute.Connections.href() })
		.attr("aria-current", Object.hasOwn(tabs, model.route._tag) ? "page" : undefined);

// Keep account forms and credentials out of the studio model. Each tab gets its own scoped styles and event handlers.
const AccountPanel = Mount.make("AccountPanel", { args: { path: Schema.String } }, (host: HTMLDivElement, { path }) =>
	Effect.gen(function* () {
		const root = host.attachShadow({ mode: "open" });
		const [{ renderPortal }, { default: css }] = yield* Effect.promise(() => Promise.all([
			import("../../src/portal.js"), import("../../src/portal.css?inline"),
		]));
		const style = document.createElement("style");
		style.textContent = css;
		root.innerHTML = '<div role="status" id="notice"></div><div id="view"></div>';
		root.prepend(style);
		yield* Effect.promise(() => renderPortal(root, path, sessions!));
		return yield* Effect.never;
	}),
);

const RevealTab = Mount.make("RevealTab", {}, (nav: HTMLElement) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => document.fonts.ready);
		const active = nav.querySelector<HTMLElement>("[aria-current]");
		if (active) nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - active.offsetWidth) / 2;
		return yield* Effect.never;
	}),
);

export const settingsView = StudioDef.fragment((h, model: StudioModel, setup: Setup | undefined, tab: Tab) =>
	h.main.class("page settings").children(
		h.header.class("bar").children(h.h1.class("tag").children("Settings")),
		workspace() && h.nav.key(tab + "-tabs").class("settings-tabs").onMount(RevealTab({})).attr("aria-label", "Settings tabs").children(
			keys.map(key => h.a.key(key).attrs({ href: AppRoute[key].href(), "aria-current": key === tab ? "page" : undefined }).children(tabs[key])),
		),
		tab === "Connections" || !workspace() ? connectionsView(h, model, setup)
			: h.div.key(tab).class("account-panel").onMount(AccountPanel({ path: AppRoute[tab].href() })),
	),
);
