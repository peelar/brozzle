import { Popover } from "effect/ui/kit";
import { AccountPanel, workspace } from "./account-panel.ts";
import type { Html } from "effect/ui/html";
import { agentsView, printerView } from "./connections.ts";
import { devicesView } from "./devices.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { AsyncResult } from "effect/reactivity";
import { date, Icon, IconLink } from "./ui.ts";
import { outcomeCard } from "./outcome.ts";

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
	return h.main.class("page settings").children(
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
		!connecting && map,
		tab === "Agents"
			? agentsView(h, model)
			: tab === "Printer" || !workspace()
				? printerView(h, model, setup)
				: (!devices || connecting || alone) && h.div.key(path).class("account-panel").onMount(AccountPanel({ path })),
		tab === "Memories" && workspace() && workshop(h, model),
		connecting && map,
	);
});

const workshop = StudioDef.fragment((h, model: StudioModel) => {
	const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
	const prints = Object.entries(model.prints)
		.filter(([, print]) => print.finished)
		.sort(([, a], [, b]) => b.finished!.at.localeCompare(a.finished!.at));
	const row = ([job, print]: (typeof prints)[number]) => {
		const { facts, local, finished } = print;
		const source = local?.source;
		const design = source && designs.find(({ id }) => id === source.design);
		return h.li
			.key(job)
			.children(
				h.strong(
					design && source
						? h.a.attr("href", AppRoute.Design.href({ params: { id: design.id }, search: { v: source.version } })).children(`${design.name} v${source.version}`)
						: facts.file,
				),
				h.p
					.class("meta")
					.children(
						[facts.printer, local?.material ?? facts.filament, local && `${local.nozzle} mm nozzle`, local?.mode, date(finished!.at)]
							.filter(Boolean)
							.join(" · "),
					),
				outcomeCard(h, job, print),
			);
	};
	const saved = prints.filter(([, print]) => print.finished!.outcome);
	const unrated = prints.filter(([, print]) => !print.finished!.outcome);
	return h.section
		.class("workshop")
		.children(
			h.h2("Workshop memory"),
			saved.length ? h.ul.children(saved.map(row)) : h.p.class("meta").children("Save an outcome after a print to remember what worked and what to change."),
			unrated.length > 0 &&
				h.details.children(h.summary.class("text-button").children(`Prints without an outcome (${unrated.length})`), h.ul.children(unrated.map(row))),
		);
});
