import { Popover } from "effect/ui/kit";
import { AccountPanel, workspace } from "./account-panel.ts";
import type { Html } from "effect/ui/html";
import { agentsView, printerView } from "./connections.ts";
import { device } from "./portal-common.ts";
import { AppRoute, Message, type Place, type Setup, StudioDef, type StudioModel } from "./studio.ts";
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
export const settingsLink = (h: Html.H<typeof Message.Type>, model: StudioModel) =>
	IconLink(h, {
		icon: "settings",
		label: "Settings",
		href: workspace() ? AppRoute.Devices.href() : document.documentElement.dataset.library ? AppRoute.Printer.href() : AppRoute.Agents.href(),
	}).attr("aria-current", Object.hasOwn(tabs, model.route._tag) || model.route._tag === "Connections" || model.route._tag === "Connect" ? "page" : undefined);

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

type H = Html.H<typeof Message.Type>;
const PRINTER_STATE = { ready: "Ready", busy: "Busy", offline: "Offline" };
/** The Mac app's window. Its preload says so, also on a studio elsewhere. */
const inMacApp = () => typeof window !== "undefined" && "brozzleDesktop" in window;

/**
 * A computer's address, such as a long host name, on one line: its first label whole when it fits, and the rest cut short
 * with an ellipsis. Its tooltip has the whole name. `after` is punctuation that stays on its line. A name without dots,
 * such as a Mac's, stays as it is.
 */
const hostName = (h: H, name: string, after = "") => {
	const [first, ...rest] = name.split(".");
	if (!rest.length) return name + after;
	return h.span
		.class("host")
		.attr("title", name)
		.children(
			h.span.class("host-first").children(first!),
			h.span.class("host-rest").children("." + rest.join(".")),
			after && h.span.class("host-after").children(after),
		);
};

const node = (
	h: H,
	kind: string,
	title: string | ReturnType<typeof hostName>,
	detail: string | false | readonly string[],
	{ href, mark, off }: { href?: string; mark?: string | undefined; off?: boolean } = {},
) =>
	(href ? h.a.attr("href", href) : h.div)
		.class("setup-node", off && "setup-off")
		.attr("data-mark", mark)
		.children(
			h.small.class("setup-kind").children(kind),
			h.strong(title),
			detail && (typeof detail === "string" ? [detail] : detail).map((line) => h.small(line)),
		);

/** The studio in the middle, with the devices signed in to it on one side and its printers and AI on the other. */
const setupMap = (h: H, model: StudioModel, { sessions, studio }: Place) => {
	const { mac, here, name, address } = studio;
	const where = here ? (mac ? "On this Mac" : "On this computer") : hostName(h, name);
	const lead = inMacApp()
		? here
			? "This Mac runs its own studio."
			: ["This Mac uses the studio on ", hostName(h, name, "."), " Its own studio is off."]
		: here
			? `The studio runs ${mac ? "in the Brozzle app on this Mac" : "on this computer"}.`
			: ["This device uses the studio on ", hostName(h, name, ".")];
	const { account, connection } = model;
	const printers = connection?.printers ?? [];
	return h.figure.class("setup-map").children(
		h.figcaption.children(
			h.p.class("setup-lead").children(lead),
			inMacApp() &&
				!here &&
				h.p.class("setup-hint").children("To go back to it, choose Studio → Change Studio… → Use this Mac, or run ", h.code("brozzle use mac"), "."),
		),
		h.div.class("setup-graph").children(
			h.ul
				.class("setup-group", "setup-devices")
				.attr("aria-label", "Signed-in devices")
				.children(
					sessions.map((s) =>
						h.li.key(s.id).children(node(h, "Device", device(s.userAgent), s.current && "This device", { mark: s.current ? "current" : undefined })),
					),
				),
			h.div
				.class("setup-studio")
				.children(
					node(
						h,
						"Studio",
						where,
						here
							? [name, ...(/^(127\.0\.0\.1|localhost|\[::1\])(:|$)/.test(address) ? [] : [address])]
							: [mac ? "In the Brozzle app on another Mac" : "A separate computer", ...(address.startsWith(name) ? [] : [address])],
						{ mark: "studio" },
					),
				),
			h.ul
				.class("setup-group", "setup-things")
				.attr("aria-label", "Printers and AI")
				.children(
					printers.length
						? printers.map((p) =>
								h.li
									.key(`printer-${p.id}`)
									.children(node(h, "Printer", p.name, PRINTER_STATE[p.state], { href: AppRoute.Printer.href(), mark: p.problem ? "offline" : p.state })),
							)
						: h.li.key("printer").children(node(h, "Printer", connection ? "None yet" : "Checking…", false, { href: AppRoute.Printer.href(), off: true })),
					h.li.key("ai").children(
						account?.signedIn
							? node(
									h,
									"AI",
									account.usingToken ? "API token" : "ChatGPT",
									account.usingToken ? URL.parse(account.api?.baseUrl ?? "")?.host || false : account.email || false,
									{
										href: AppRoute.Agents.href(),
									},
								)
							: node(h, "AI", account ? "Not connected" : "Checking…", false, { href: AppRoute.Agents.href(), off: true }),
					),
				),
		),
	);
};

/** `path` is the address the account's panel is shown for, when it isn't the tab's own. */
export const settingsView = StudioDef.fragment((h, model: StudioModel, setup: Setup | undefined, tab: Tab, path: string = AppRoute[tab].href()) =>
	h.main.class("page settings").children(
		h.header.class("bar").children(h.h1.class("tag").children("Settings")),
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
		workspace() && overflow.includes(tab) && h.h2.class("settings-subtitle").children(tabs[tab]),
		tab === "Devices" &&
			workspace() &&
			AsyncResult.match(h.queries.place, { onInitial: () => null, onFailure: () => null, onSuccess: ({ value }) => setupMap(h, model, value) }),
		tab === "Agents"
			? agentsView(h, model)
			: tab === "Printer" || !workspace()
				? printerView(h, model, setup)
				: h.div.key(path).class("account-panel").onMount(AccountPanel({ path })),
	),
);
