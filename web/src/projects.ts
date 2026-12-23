import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Popover } from "effect/ui/kit";
import type { Project, PurchasedPart } from "../../src/api.ts";
import { workspace } from "./account-panel.ts";
import { Assembly } from "./assembly-view.ts";
import { LinksDialog } from "./links.ts";
import { copy } from "./insecure.ts";
import { type Context, type Edit, fitLabel, ProjectEditor, projectLink } from "./project-editor.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, Navigation, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { BackLink, Way, wayBack } from "./trail.ts";
import { Blank, Failed, Icon, type IconName, Picture, size } from "./ui.ts";
import { versionOf } from "./versions.ts";

const empty: Project = { id: "", revision: 0, name: "", chats: [], designs: [], parts: [] };
const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
type Search = { view?: string | undefined; pin?: string | undefined; project?: string | undefined; store?: string | undefined };

export const projectsView = StudioDef.fragment((h, model: StudioModel, id: string | undefined, { view, pin, project: only, store }: Search) => {
	const projects = AsyncResult.getOrElse(h.queries.projects, () => []);
	const designs = AsyncResult.getOrElse(h.queries.designs, () => []).filter((d) => !isLocal(d.id));
	const chats = model.chats ?? [];
	const project = projects.find((p) => p.id === id) ?? empty;
	const failed = AsyncResult.isFailure(h.queries.projects) || AsyncResult.isFailure(h.queries.designs);
	if (!failed && (AsyncResult.isInitial(h.queries.projects) || AsyncResult.isInitial(h.queries.designs)))
		return h.main.class("page projects").attr("aria-busy", "true");
	return Projects(h, {
		key: id ?? "projects",
		props: {
			context: { project, projects, designs, chats },
			id,
			view,
			pin,
			filter: { project: id ?? only, store },
			failed,
			back: wayBack(model, designs, AppRoute.Projects({ search: {} })),
		},
		onEmit: { Reload: () => Message.ClickedReload() },
	});
});

/** A supplier's shop, named by its site: pl.aliexpress.com is AliExpress and amazon.co.uk is Amazon. */
type Store = { key: string; links: string[] };
const NO_LINK = "none";
const NAMES: Record<string, string> = {
	[NO_LINK]: "No link",
	aliexpress: "AliExpress",
	ebay: "eBay",
	digikey: "DigiKey",
	sparkfun: "SparkFun",
	lcsc: "LCSC",
	thepihut: "The Pi Hut",
	mcmaster: "McMaster-Carr",
};
const storeName = (key: string) => NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
function storeKey(url: string) {
	const host = (URL.parse(url)?.hostname ?? "").replace(/^www\./, "");
	const labels = host.split(".").slice(0, -1);
	if (labels.length > 1 && /^(com?|net|org|ac|gov|edu)$/.test(labels.at(-1)!)) labels.pop();
	const site = labels.at(-1) ?? host;
	return site === "amzn" ? "amazon" : site;
}
const storesOf = (part: PurchasedPart): Store[] => {
	const stores = new Map<string, string[]>();
	for (const url of [part.url, ...(part.links ?? [])].filter(Boolean)) {
		const key = storeKey(url);
		stores.set(key, [...(stores.get(key) ?? []), url]);
	}
	return stores.size ? [...stores].map(([key, links]) => ({ key, links })) : [{ key: NO_LINK, links: [] }];
};
/** What is still to buy, one row per part, with each part under every shop it links to. */
function shopping(projects: readonly Project[], filter: { project: string | undefined; store: string | undefined }) {
	const needs = projects
		.filter((p) => !filter.project || p.id === filter.project)
		.flatMap((project) => project.parts.flatMap((part, index) => (part.owned ? [] : [{ project, part, index, stores: storesOf(part) }])));
	const counts = new Map<string, number>(filter.store ? [[filter.store, 0]] : []);
	for (const { key } of needs.flatMap((n) => n.stores)) counts.set(key, (counts.get(key) ?? 0) + 1);
	const stores = [...counts]
		.map(([key, count]) => ({ key, name: storeName(key), count }))
		.sort((a, b) => +(a.key === NO_LINK) - +(b.key === NO_LINK) || b.count - a.count || a.name.localeCompare(b.name));
	const shown = needs.filter((n) => !filter.store || n.stores.some((s) => s.key === filter.store));
	return { needs, shown, stores };
}
/** The list as people shop it: by store, with the links to buy each part there. */
function listText({ shown, stores }: ReturnType<typeof shopping>, store: string | undefined, many: boolean) {
	return stores
		.filter(({ key }) => !store || key === store)
		.flatMap(({ key, name }) => {
			const lines = shown.flatMap(({ part, project, stores }) => {
				const here = stores.find((s) => s.key === key);
				if (!here) return [];
				const { quantity, variant, cost } = part;
				return [[quantity + " × " + part.name, variant, cost && cost + " each", many && project.name, ...here.links].filter(Boolean).join(" · ")];
			});
			return lines.length ? [[name, ...lines].join("\n")] : [];
		})
		.join("\n\n");
}

const Page = UiSchema.TaggedEnum({
	Reload: {},
	/** `project` is the id of the project the part or link is in, or empty for the one open. */
	Open: { action: wire<Edit["action"]>(), index: Schema.Number, project: Schema.String },
	Closed: { destination: Schema.NullOr(Schema.String) },
	Copy: {},
	Toggle: { project: Schema.String, index: Schema.Number },
	ChoseProject: { project: Schema.String },
	Finished: { status: Schema.String },
	/** The project's ⋯ menu, and the share dialog it opens. */
	Menu: { open: Schema.Boolean },
	Share: { open: Schema.Boolean },
});
const Copy = Command.make("CopyShoppingList", { args: { list: Schema.String } }, ({ list }) =>
	Effect.promise(async () => {
		return Page.Finished({ status: (await copy(list).catch(() => false)) ? "Shopping list copied." : "Couldn't copy the list." });
	}),
);
const Toggle = Command.make("TogglePart", { args: { project: wire<Project>(), part: Schema.String }, group: ["part"] }, ({ project }) =>
	Effect.tryPromise({ try: (signal) => post("projects", project, signal), catch: (error) => (error as Error).message }).pipe(
		Effect.match({ onSuccess: () => Page.Finished({ status: "" }), onFailure: (status) => Page.Finished({ status }) }),
	),
);
const Events = UiSchema.TaggedEnum({ Reload: {} });
const Model = Schema.Struct({ edit: Schema.NullOr(wire<Edit>()), status: Schema.String, menu: Schema.Boolean, sharing: Schema.Boolean });
const ProjectsDef = Html.component({
	name: "Projects",
	props: Schema.Struct({
		context: wire<Context>(),
		id: Schema.UndefinedOr(Schema.String),
		view: Schema.UndefinedOr(Schema.String),
		pin: Schema.UndefinedOr(Schema.String),
		/** On a project's page, `project` is that project. */
		filter: Schema.Struct({ project: Schema.UndefinedOr(Schema.String), store: Schema.UndefinedOr(Schema.String) }),
		failed: Schema.Boolean,
		back: Way,
	}),
	model: Model,
	message: Page,
	events: Events,
	restore: false,
});
const Projects = ProjectsDef.make({
	init: () => ({ edit: null, status: "", menu: false, sharing: false }),
	update: {
		Reload: ($) => $.emit(Events.Reload()),
		// Keep the revision the editor opened with, even when a newer one arrives over SSE.
		Open: ($, { action, index, project }) => {
			const { context } = $.props;
			const edit = { action, index, context: { ...context, project: context.projects.find((p) => p.id === project) ?? context.project } };
			return $.evolve({ edit, status: "", menu: false });
		},
		Closed: ($, { destination }) => {
			const next = $.evolve({ edit: null });
			if (destination === null) return next;
			return destination
				? next.run(Navigation.Project.push({ params: { id: destination }, search: {} }).pipe(Command.asNoop))
				: next.run(Navigation.Projects.push({ search: {} }).pipe(Command.asNoop));
		},
		Copy: ($) => {
			const { context, filter } = $.props;
			const list = shopping(context.projects, filter);
			return $.run(Copy.make({ list: listText(list, filter.store, !filter.project && new Set(list.shown.map((n) => n.project)).size > 1) }));
		},
		Toggle: ($, { project: id, index }) => {
			const project = structuredClone($.props.context.projects.find((p) => p.id === id)!);
			const part = project.parts[index]!;
			part.owned = !part.owned;
			return $.evolve({ status: "" }).run(Toggle.make({ project, part: part.id }));
		},
		ChoseProject: ($, { project }) =>
			$.run(
				Navigation.Projects.push({
					search: { view: "shopping", ...(project && { project }), ...($.props.filter.store && { store: $.props.filter.store }) },
				}).pipe(Command.asNoop),
			),
		Finished: ($, { status }) => $.evolve({ status }),
		Menu: ($, { open }) => $.evolve({ menu: open }),
		Share: ($, { open }) => $.evolve({ sharing: open, menu: false }),
	},
	view: (h, model) => library(h, model),
});

const library = ProjectsDef.fragment((h, model: typeof Model.Type) => {
	const {
		id,
		view,
		pin,
		filter,
		failed,
		context: { project, projects, designs, chats },
	} = h.props;
	const action = (action: Edit["action"] | "copy", label: string, icon: IconName, index = -1, labelled = false, owner = "") =>
		h.button
			.class(labelled ? "button bar-action" : "icon-button")
			.attrs({ "aria-label": label, title: label })
			.on("click", () => (action === "copy" ? Page.Copy() : Page.Open({ action, index, project: owner })))
			.children(Icon(h, icon), labelled && h.span.class("bar-action-label").children(label));
	const header = h.header.class("bar").children(
		id && BackLink(h, h.props.back),
		h.h1.class("tag").children(project.name || "Projects"),
		h.span.class("gap"),
		!id
			? action("name", "New project", "plus", -1, true)
			: project.id && [
					// As on a design's page: what can be done to the project is in its ⋯ menu.
					Popover(h, {
						key: "actions",
						props: { open: model.menu, align: "end", sideOffset: 4 },
						onEmit: {
							RequestedOpen: () => Page.Menu({ open: true }),
							RequestedClose: () => Page.Menu({ open: false }),
							Settled: () => undefined,
						},
						view: (popup) =>
							h.div.children(
								popup.trigger({ element: h.button.class("icon-button").attr("aria-label", "Project actions") }).children(Icon(h, "more")),
								popup.portal(h.div)?.children(
									popup.positioner(h.div).children(
										popup.popup(h.div.class("design-actions")).children(
											popup.title(h.h2.class("hidden")).children(project.name),
											workspace() &&
												Button(h, { onPress: Page.Share({ open: true }) })
													.class("design-action")
													.children(Icon(h, "share"), "Share"),
											Button(h, { onPress: Page.Open({ action: "name", index: -1, project: "" }) })
												.class("design-action")
												.children(Icon(h, "compose"), "Edit"),
											Button(h, { onPress: Page.Open({ action: "delete", index: -1, project: "" }) })
												.class("design-action danger")
												.children(Icon(h, "trash"), "Delete"),
										),
									),
								),
							),
					}),
					model.sharing &&
						LinksDialog(h, {
							key: `links-${project.id}`,
							props: { kind: "project", id: project.id, name: project.name, opened: true },
							onEmit: { Closed: () => Page.Share({ open: false }) },
						}),
				],
	);
	const main = h.main.class("page projects");
	const editor = model.edit && ProjectEditor(h, { key: "editor", props: { edit: model.edit }, onEmit: { Closed: (e) => Page.Closed(e) } });
	if (failed) return main.children(header, editor, Failed(h, "Couldn't load the project library.", Page.Reload()));
	if (id && !project.id) return main.children(header, editor, Blank(h, "open", "Project missing", "This project is no longer available."));
	const status = [editor, h.p.class("project-status").attr("role", "status").children(model.status)];
	const isShopping = view === "shopping";
	const tab = (label: string, href: string, active: boolean) => h.a.attrs({ href, "aria-current": active ? "page" : undefined }).children(label);
	const section = (name: string, button: ReturnType<typeof action> | false) =>
		h.header.class("project-heading").children(h.h2.class("tag").children(name), button);
	const row = (owner: Project, p: PurchasedPart, index: number, many: boolean) =>
		h.div
			.key(owner.id + "/" + p.id)
			.class("project-row")
			.children(
				h.button
					.class("icon-button", "part-state")
					.disabled(h.isRunning(Toggle, { part: p.id }))
					.on("click", () => Page.Toggle({ project: owner.id, index }))
					.attrs({
						"aria-pressed": p.owned ? "true" : "false",
						"aria-label": "Owned · " + p.name,
						title: p.owned ? "Mark as needed" : "Mark as owned",
					})
					.children(h.span.children(p.owned && Icon(h, "check"))),
				h.div.class("project-text").children(
					h.strong(p.quantity + " × " + p.name),
					p.variant && h.p(p.variant),
					!isShopping && p.reference && h.p.class("meta").children(size([p.reference.width, p.reference.depth, p.reference.height]), " · In assembly"),
					!isShopping && p.source && h.p.class("meta").children(p.source),
					(many || p.cost) && h.p.class("meta").children([many && owner.name, p.cost && p.cost + " each"].filter(Boolean).join(" · ")),
					h.div.class("part-links").children(
						[p.url, ...(p.links ?? [])].filter(Boolean).map((url, i) =>
							h.a
								.key(String(i))
								.class("part-supplier")
								.attrs({ href: url, rel: "external noopener noreferrer", target: "_blank" })
								.children(new URL(url).hostname.replace(/^www\./, ""), " ↗"),
						),
					),
				),
				action("part", "Edit " + p.name, "compose", index, false, owner.id),
			);
	/** Every project's list, or the open project's, which has no project filter. */
	const shoppingList = () => {
		const list = shopping(projects, filter);
		const { needs, shown, stores } = list;
		const only = projects.find((p) => p.id === filter.project);
		const link = (store?: string) =>
			id
				? AppRoute.Project.href({ params: { id }, search: { view: "shopping", ...(store && { store }) } })
				: AppRoute.Projects.href({ search: { view: "shopping", ...(filter.project && { project: filter.project }), ...(store && { store }) } });
		const nothing = "Nothing to buy" + (filter.store ? " from " + storeName(filter.store) : "") + (!id && only ? " for " + only.name : "") + ".";
		return h.section.class("project-section shopping-list").children(
			h.div.class("shopping-filters").children(
				!id &&
					h.label.class("field").children(
						"Project",
						h.select
							.value(filter.project ?? "")
							.on("change", ({ value }) => Page.ChoseProject({ project: value }))
							.children(
								h.option.key("").attr("value", "").children("All projects"),
								projects
									.filter((p) => p.id === filter.project || p.parts.some((part) => !part.owned))
									.map((p) => h.option.key(p.id).attr("value", p.id).children(p.name)),
							),
					),
				stores.length > 0 &&
					h.nav
						.class("shopping-stores")
						.attr("aria-label", "Stores")
						.children(
							h.a
								.key("")
								.attrs({ href: link(), "aria-current": filter.store ? undefined : "true" })
								.children("All stores"),
							stores.map((s) =>
								h.a
									.key(s.key)
									.attrs({ href: link(s.key), "aria-current": s.key === filter.store ? "true" : undefined })
									.children(s.name, " ", h.span.class("count").children(String(s.count))),
							),
						),
			),
			section(count(shown.length, "item") + " needed", shown.length ? action("copy", "Copy list", "copy") : false),
			!shown.length &&
				(needs.length || filter.store || (!id && only)
					? h.p.class("meta").children(
							nothing,
							" ",
							h.a
								.class("text-button")
								.attr("href", id ? link() : AppRoute.Projects.href({ search: { view: "shopping" } }))
								.children(id ? "Show every store" : "Clear filters"),
						)
					: h.p.class("meta").children("Nothing left to buy.")),
			shown.map((n) => row(n.project, n.part, n.index, !id)),
		);
	};
	if (!id)
		return main.children(
			header,
			status,
			projects.length > 0 &&
				h.nav
					.class("project-tabs")
					.attr("aria-label", "Project views")
					.children(
						tab("All projects", AppRoute.Projects.href({ search: {} }), !isShopping),
						tab("Shopping list", AppRoute.Projects.href({ search: { view: "shopping" } }), isShopping),
					),
			!projects.length
				? h.figure.class("empty-library").children(
						h.div
							.class("sketch-fan")
							.attr("aria-hidden", "true")
							.children(
								h.span.class("sketch-card").children(Icon(h, "designs")),
								h.span.class("sketch-card").children(Icon(h, "plug")),
								h.span.class("sketch-card").children(Icon(h, "chat")),
							),
						h.figcaption("A project gathers what one build needs: the design versions to print, the parts to buy and the chats about it."),
					)
				: isShopping
					? shoppingList()
					: h.ul.class("project-index").children(
							projects.map((p) => {
								const first = p.designs[0];
								const picture = designs.find((d) => d.id === first?.design)?.versions.find((v) => v.number === first?.version)?.pictures[0];
								return h.li
									.key(p.id)
									.children(
										h.a
											.attr("href", projectLink(p.id))
											.children(
												picture ? Picture(h, picture) : h.span.class("project-folder").children(Icon(h, "open")),
												h.div.children(
													h.strong(p.name),
													h.p
														.class("meta")
														.children(count(p.designs.length, "design"), " · ", count(p.parts.length, "part"), " · ", count(p.chats.length, "chat")),
												),
												Icon(h, "next"),
											),
									);
							}),
						),
		);
	const { parts } = project;
	const assembly = view === "assembly";
	const tabs = h.nav
		.class("project-tabs")
		.attr("aria-label", "Project views")
		.children(
			tab("Overview", projectLink(id), !isShopping && !assembly),
			tab("Shopping list", projectLink(id, "shopping"), isShopping),
			tab("Assembly", projectLink(id, "assembly"), assembly),
		);
	const purchased = h.section.class("project-section").children(
		section("Parts", action("part", "Add part", "plus")),
		!parts.length && h.p.class("meta").children("Add a board, cable or fastener."),
		parts.map((p, index) => row(project, p, index, false)),
	);
	const versions = project.designs.map((link) => {
		const design = designs.find((d) => d.id === link.design);
		return {
			...link,
			pin: link.design + ".v" + link.version,
			design,
			saved: design?.versions.find((v) => v.number === link.version),
			test: design?.fits?.find((f) => f.id === link.fit),
		};
	});
	const selected = pin ? versions.find((v) => v.pin === pin) : versions[0];
	if (assembly) {
		const placed = parts.filter((p) => p.reference);
		return main.children(
			header,
			status,
			tabs,
			!selected?.saved || !placed.length
				? Blank(
						h,
						"fit",
						"Assemble a design",
						pin && !selected
							? "This version is no longer linked. Choose a version from Overview."
							: "Link a saved design and choose “Place in assembly” when editing a part.",
						[h.a.class("button").attr("href", projectLink(id)).children("Overview")],
					)
				: h.section.class("project-assembly").children(
						h.nav.attr("aria-label", "Check against").children(
							versions.map((v, i) =>
								h.a
									.key(String(i))
									.attrs({ href: projectLink(id, "assembly", v.pin), "aria-current": v === selected ? "true" : undefined })
									.children(v.design?.name ?? "Missing design", " · v" + v.version),
							),
						),
						Assembly(h, {
							key: selected.saved.stl + JSON.stringify(placed.map((p) => [p.id, p.name, p.reference])),
							props: { stl: selected.saved.stl, parts: placed },
						}),
						h.div.class("project-placements").children(
							parts.map(
								(p, i) =>
									p.reference &&
									h.button
										.key(p.id)
										.class("button")
										.on("click", () => Page.Open({ action: "part", index: i, project: "" }))
										.children(Icon(h, "adjust"), p.name),
							),
						),
					),
		);
	}
	return main.children(
		header,
		status,
		tabs,
		isShopping
			? shoppingList()
			: h.div.class("project-grid").children(
					h.div.children(
						h.section.class("project-section").children(
							section("Designs", action("design", "Add design", "plus")),
							!versions.length && h.p.class("meta").children("Pin the version you plan to print."),
							versions.map(({ design, saved, requirement, test, version }, i) =>
								h.div
									.class("project-row")
									.key(String(i))
									.children(
										design && saved
											? h.a
													.class("project-design")
													.attr("href", AppRoute.Design.href({ params: { id: design.id }, search: { v: version } }))
													.children(
														Picture(h, saved.pictures[0]),
														h.div
															.class("project-text")
															.children(
																h.strong(design.name + " · v" + version),
																h.p.class("meta").children(size(saved.size)),
																requirement && h.p(requirement),
																test && h.p.class("project-fit").children(fitLabel(test)),
																versionOf(design).number !== version && h.p.class("meta").children(`The design is on v${versionOf(design).number}`),
															),
													)
											: h.span.class("project-text").children("Version unavailable"),
										action("design", "Edit design link " + (i + 1), "compose", i),
									),
							),
						),
						h.section.class("project-section").children(
							section("Chats", action("chat", "Link chat", "plus")),
							!project.chats.length && h.p.class("meta").children("Link a conversation to share this project with the agent."),
							project.chats.map((chat, i) =>
								h.div
									.key(chat)
									.class("project-row")
									.children(
										Icon(h, "chat"),
										h.a
											.class("project-text")
											.attr("href", AppRoute.Chat.href({ params: { id: chat } }))
											.children(chats.find((c) => c.id === chat)?.title ?? "Chat"),
										action("chat", "Unlink chat " + (i + 1), "close", i),
									),
							),
						),
					),
					purchased,
				),
	);
});
