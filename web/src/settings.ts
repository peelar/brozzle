import { Popover } from "effect/ui/kit";
import { AccountPanel, workspace } from "./account-panel.ts";
import type { Html } from "effect/ui/html";
import { agentsView, printerView } from "./connections.ts";
import { devicesView } from "./devices.ts";
import { AppRoute, Message, type Setup, StudioDef, studioBuild, type StudioModel } from "./studio.ts";
import { AsyncResult } from "effect/reactivity";
import { Icon, IconLink } from "./ui.ts";

const tabs = {
	Devices: "Devices",
	Agents: "Agents",
	Printer: "Printer",
	Memories: "Memories",
	Integrations: "MCP",
};
type Tab = keyof typeof tabs;
const keys = Object.keys(tabs) as Tab[];
/** Without a workspace there are no accounts, and a browser on its own has no agent. */
const local: Tab[] = ["Agents", "Printer"];
/** A cog, except at the foot of the sidebar, where nothing stands next to it and it is a named row. */
export const settingsLink = (h: Html.H<typeof Message.Type>, model: StudioModel, place?: "rail" | "menu") => {
	const href = workspace() ? AppRoute.Devices.href() : document.documentElement.dataset.library ? AppRoute.Printer.href() : AppRoute.Agents.href();
	const link =
		place === "rail"
			? h.a.class("settings-row").attr("href", href).children(Icon(h, "settings"), "Settings")
			: place === "menu"
				? h.a.class("button").attrs({ href, "aria-label": "Settings", title: "Settings" }).children(Icon(h, "settings"))
				: IconLink(h, { icon: "settings", label: "Settings", href });
	return link.attr(
		"aria-current",
		Object.hasOwn(tabs, model.route._tag) || model.route._tag === "Connections" || model.route._tag === "Connect" ? "page" : undefined,
	);
};

const overflow = keys.slice(3);
const tabLink = (h: Html.H<typeof Message.Type>, key: Tab, selected: Tab, menu = false) =>
	h.a
		.key(key)
		.class(menu ? "design-action" : "settings-tab", !menu && overflow.includes(key) && "secondary-tab")
		.attrs({ href: AppRoute[key].href(), "aria-current": key === selected ? "page" : undefined })
		.on("click", Message.ToggledSettingsMenu({ open: false }))
		.children(tabs[key]);

const more = (h: Html.H<typeof Message.Type>, model: StudioModel, tab: Tab) =>
	Popover(h, {
		props: { open: model.settingsMenu, align: "end", sideOffset: 4 },
		onEmit: {
			RequestedOpen: () => Message.ToggledSettingsMenu({ open: true }),
			RequestedClose: () => Message.ToggledSettingsMenu({ open: false }),
			Settled: () => undefined,
		},
		view: (popup) =>
			h.div.class("settings-more").children(
				popup
					.trigger({
						element: h.button.class("icon-button").attrs({
							"aria-label": "More settings",
							"data-active": overflow.includes(tab) ? "" : undefined,
						}),
					})
					.children(Icon(h, "more")),
				popup.portal(h.div)?.children(
					popup.positioner(h.div).children(
						popup.popup(h.div.class("design-actions", "settings-options")).children(
							popup.title(h.h2.class("hidden")).children("More settings"),
							overflow.map((key) => tabLink(h, key, tab, true)),
						),
					),
				),
			),
	});

/**
 * `path` is the address the account's panel is shown for, when it isn't the tab's own.
 *
 * Devices is the map of what is signed in. The panel that connects a device is there only for the link that asks for it,
 * where it comes first, and while this is the only device. Otherwise the map ends with that link.
 */
export const settingsView = StudioDef.fragment((h, model: StudioModel, setup: Setup | undefined, tab: Tab, path: string = AppRoute[tab].href()) => {
	const devices = tab === "Devices" && workspace();
	const connecting = path === AppRoute.Connect.href();
	const alone = AsyncResult.match(h.queries.place, { onInitial: () => false, onFailure: () => false, onSuccess: ({ value }) => value.sessions.length < 2 });
	const map = devices && devicesView(h, model, h.queries.place, !connecting && !alone);
	const desktop = globalThis.window?.brozzleDesktop?.version;
	const version = desktop ? `Mac v${desktop}` : studioBuild(import.meta.env.VITE_REVISION as string | undefined);
	return h.main.class("page settings").children(
		h.header.class("bar").children(h.h1.class("tag").children("Settings"), version && h.small.class("build-version").children(version)),
		workspace()
			? h.nav
					.class("settings-tabs")
					.attr("aria-label", "Settings tabs")
					.children(
						keys.map((key) => tabLink(h, key, tab)),
						more(h, model, tab),
					)
			: setup?.connected !== false &&
					h.nav
						.class("settings-tabs")
						.attr("aria-label", "Settings tabs")
						.children(local.map((key) => tabLink(h, key, tab))),
		// Names the tab when it is behind More. The card in Memories already does.
		workspace() && tab === "Integrations" && h.h2.class("settings-subtitle").children(tabs[tab]),
		!connecting && map,
		devices &&
			!connecting &&
			h.div
				.key("notifications")
				.class("account-panel")
				.onMount(AccountPanel({ path: "/notifications" })),
		devices &&
			!connecting &&
			h.div
				.key("speech")
				.class("account-panel")
				.onMount(AccountPanel({ path: "/speech" })),
		tab === "Agents"
			? agentsView(h, model)
			: tab === "Printer" || !workspace()
				? printerView(h, model, setup)
				: (!devices || connecting || alone) && h.div.key(path).class("account-panel").onMount(AccountPanel({ path })),
		connecting && map,
	);
});
