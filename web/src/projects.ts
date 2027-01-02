import { Effect, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Popover } from "effect/ui/kit";
import type { Deleted, Design, Project, PurchasedPart } from "../../src/api.ts";
import { designOf } from "../../src/assembly.ts";
import { KEPT_DAYS, type PiecePrint, printsOf, standing } from "../../src/pieces.ts";
import { DesignRow } from "./design-actions.ts";
import { workspace } from "./account-panel.ts";
import { BuildWarnings } from "./assembly-view.ts";
import { instructionsLink } from "./instructions.ts";
import { LinksDialog } from "./links.ts";
import { copy } from "./insecure.ts";
import { ModelView } from "./model-view.ts";
import { onlyDesign } from "./place-design.ts";
import { attempt, request } from "./portal-common.ts";
import { measured, outerSize } from "./part-drawing.ts";
import { type Context, type Edit, fitLabel, ProjectEditor, projectLink } from "./project-editor.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, Navigation, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { crumbs, PageHeader, Way, wayBack } from "./trail.ts";
import { Blank, Failed, Icon, IconButton, type IconName, Picture, size } from "./ui.ts";
import { versionOf } from "./versions.ts";

function daysLeft(until: string) {
	const days = Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 86_400_000));
	return `${count(days, "day")} left`;
}
const empty: Project = { id: "", revision: 0, name: "", chats: [], designs: [], parts: [] };
const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
type Search = { view?: string | undefined; pin?: string | undefined; project?: string | undefined; store?: string | undefined; q?: string | undefined };

export const projectsView = StudioDef.fragment(
	(h, model: StudioModel, id: string | undefined, { view, pin, project: only, store, q }: Search, canOpen: boolean = false) => {
		const projects = AsyncResult.getOrElse(h.queries.projects, () => []);
		const all = AsyncResult.getOrElse(h.queries.designs, () => []);
		const designs = all.filter((d) => !isLocal(d.id));
		const { chat, openDesign: draft } = model;
		const chats = model.chats ?? [];
		const project = projects.find((p) => p.id === id) ?? empty;
		const isDeleted = view === "deleted";
		const failed =
			AsyncResult.isFailure(h.queries.projects) || AsyncResult.isFailure(h.queries.designs) || (isDeleted && AsyncResult.isFailure(h.queries.deleted));
		const back = wayBack(model, designs, AppRoute.Projects({ search: {} }));
		if (
			!failed &&
			(AsyncResult.isInitial(h.queries.projects) || AsyncResult.isInitial(h.queries.designs) || (isDeleted && AsyncResult.isInitial(h.queries.deleted)))
		)
			return h.main
				.class("page projects")
				.attrs({ "aria-busy": "true", "aria-label": id ? "Loading the project" : "Loading projects" })
				.children(
					id
						? PageHeader(h, { back, of: crumbs.projects(), title: project.name || "Project", name: !!project.name })
						: isDeleted
							? PageHeader(h, { back, of: crumbs.projects(), title: "Recently deleted" })
							: h.header.class("bar").children(h.h1.class("tag").children("Projects")),
				);
		return Projects(h, {
			key: id ?? "projects",
			props: {
				context: { project, projects, designs, chats },
				designSelection: model.designSelection,
				prints: model.prints,
				id,
				view,
				pin,
				query: q ?? "",
				local: all.filter((d) => isLocal(d.id)),
				open: chat !== null && draft && draft.bodies > 0 ? { chat, name: draft.name, from: draft.base?.version ?? null, busy: model.live.busy } : null,
				canOpen,
				deleted: AsyncResult.getOrElse(h.queries.deleted, () => []),
				filter: { project: id ?? only, store },
				failed,
				back,
			},
			onEmit: {
				Reload: () => Message.ClickedReload(),
				Describe: () => Message.ClickedNewDesign(),
				DesignDeleted: () => Message.DeletedDesignFromList(),
				DesignSelected: (event) => Message.SelectedDesignRow(event),
			},
		});
	},
);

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

const plain = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l");
/** Whether every word of the query is somewhere in these. */
export function finder(query: string) {
	const words = plain(query).split(/\s+/).filter(Boolean);
	return (...texts: (string | undefined)[]) => {
		const text = plain(texts.filter(Boolean).join(" "));
		return words.every((word) => text.includes(word));
	};
}

/** How a piece stands, from its prints: the owner's word where there is one, since only they know whether it worked. */
function stateOf(print: PiecePrint | undefined, earlier: PiecePrint | undefined): { text: string; state: string } | undefined {
	// One plate says nothing about the others.
	if (print?.plate !== undefined) {
		const { plate, ...rest } = print;
		const { text, state } = stateOf(rest, undefined)!;
		return { text: `Plate ${plate}: ${text[0]!.toLowerCase()}${text.slice(1)}`, state };
	}
	if (print?.state === "printing") return { text: "Printing", state: "printing" };
	if (print?.outcome)
		return {
			worked: { text: "Worked", state: "completed" },
			change: { text: "Needs a change", state: "held" },
			failed: { text: "Print failed", state: "failed" },
		}[print.outcome.result];
	if (print) return print.state === "completed" ? { text: "Printed", state: "completed" } : { text: "Print failed", state: "failed" };
	return earlier && { text: `v${earlier.version}${earlier.plate === undefined ? "" : ` plate ${earlier.plate}`} printed`, state: "held" };
}

/** A design an outside agent has open and hasn't saved. */
type AgentDraft = { id: string; revision: number; name: string; author: string };

const designSelected = { design: Schema.String, range: Schema.Boolean, order: Schema.Array(Schema.String) };
const Page = UiSchema.TaggedEnum({
	DesignSelected: designSelected,
	Reload: {},
	/** Starts a chat about a new design. */
	Describe: {},
	DesignDeleted: {},
	Drafts: { drafts: wire<AgentDraft[]>() },
	/** `project` is the id of the project the part or link is in, or empty for the one open. */
	Open: { action: wire<Edit["action"]>(), index: Schema.Number, project: Schema.String },
	Closed: { destination: Schema.NullOr(Schema.String) },
	Copy: {},
	Toggle: { project: Schema.String, index: Schema.Number },
	ChoseProject: { project: Schema.String },
	Searched: { query: Schema.String },
	Finished: { status: Schema.String },
	/** The project's ⋯ menu, and the share dialog it opens. */
	Menu: { open: Schema.Boolean },
	Share: { open: Schema.Boolean },
	/** The project's Add menu. */
	Adding: { open: Schema.Boolean },
	/** Opens or closes the warnings, the notes or the chats. */
	Fold: { section: Schema.String },
	/** Shows the parts in another design. */
	Show: { pin: Schema.String },
	Restore: { item: wire<Deleted>() },
	Restored: { item: wire<Deleted>() },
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
const Restore = Command.make("RestoreDeleted", { args: { item: wire<Deleted>(), id: Schema.String }, group: ["id"] }, ({ item, id }) =>
	Effect.tryPromise({ try: (signal) => post("projects/restore", { id }, signal), catch: (error) => (error as Error).message }).pipe(
		Effect.match({ onSuccess: () => Page.Restored({ item }), onFailure: (status) => Page.Finished({ status }) }),
	),
);
// A restarting studio may drop a poll. Stop polling when the list closes.
const AgentPreviews = Mount.makeStream("AgentPreviews", {}, () =>
	Stream.fromEffect(
		attempt(
			async (signal) => Page.Drafts({ drafts: await request<AgentDraft[]>(signal, "/api/agent-drafts") }),
			() => Component.noop,
		),
	).pipe(Stream.repeat(Schedule.spaced(4000))),
);
const Events = UiSchema.TaggedEnum({ Reload: {}, Describe: {}, DesignDeleted: {}, DesignSelected: designSelected });
const Model = Schema.Struct({
	edit: Schema.NullOr(wire<Edit>()),
	status: Schema.String,
	menu: Schema.Boolean,
	adding: Schema.Boolean,
	sharing: Schema.Boolean,
	/** The sections of a project's page that are open. */
	open: Schema.Array(Schema.String),
	/** The design whose parts show under the warnings, as its id and version. */
	pin: Schema.UndefinedOr(Schema.String),
	drafts: wire<AgentDraft[]>(),
	/** What was restored here, which leaves the list before the studio sends a new one. */
	restored: Schema.Array(Schema.String),
});
const ProjectsDef = Html.component({
	name: "Projects",
	props: Schema.Struct({
		context: wire<Context>(),
		designSelection: wire<StudioModel["designSelection"]>(),
		prints: wire<StudioModel["prints"]>(),
		id: Schema.UndefinedOr(Schema.String),
		view: Schema.UndefinedOr(Schema.String),
		pin: Schema.UndefinedOr(Schema.String),
		/** What the list of projects is searched for. */
		query: Schema.String,
		/** The designs that only this browser has. They are in no project. */
		local: wire<readonly Design[]>(),
		/** The unsaved design of the open chat. */
		open: Schema.NullOr(Schema.Struct({ chat: Schema.String, name: Schema.String, from: Schema.NullOr(Schema.Number), busy: Schema.Boolean })),
		/** Whether a design file can be opened here. */
		canOpen: Schema.Boolean,
		/** What can be restored. */
		deleted: wire<readonly Deleted[]>(),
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
	init: ({ props }) => ({
		// A link to a part's sizes, such as the chat's, opens them.
		edit:
			props.view === "sizes" && props.context.project.parts.some((part) => part.id === props.pin && part.reference)
				? { action: "sizes" as const, index: props.context.project.parts.findIndex((part) => part.id === props.pin), context: props.context }
				: null,
		status: "",
		menu: false,
		adding: false,
		sharing: false,
		open: props.view === "notes" ? ["notes"] : props.view === "assembly" ? ["warnings"] : [],
		pin: props.pin,
		drafts: [],
		restored: [],
	}),
	update: {
		Reload: ($) => $.emit(Events.Reload()),
		DesignDeleted: ($) => $.emit(Events.DesignDeleted()),
		DesignSelected: ($, event) => $.emit(Events.DesignSelected(event)),
		Describe: ($) => $.evolve({ adding: false }).emit(Events.Describe()),
		Drafts: ($, { drafts }) => $.evolve({ drafts }),
		// Keep the revision the editor opened with, even when a newer one arrives over SSE.
		Open: ($, { action, index, project }) => {
			const { context } = $.props;
			const edit = { action, index, context: { ...context, project: context.projects.find((p) => p.id === project) ?? context.project } };
			return $.evolve({ edit, status: "", menu: false, adding: false });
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
		// Kept in the address, so that Back from what was found returns to it.
		Searched: ($, { query }) => $.run(Navigation.Projects.replace({ search: query ? { q: query } : {} }).pipe(Command.asNoop)),
		Finished: ($, { status }) => $.evolve({ status }),
		Menu: ($, { open }) => $.evolve({ menu: open }),
		Share: ($, { open }) => $.evolve({ sharing: open, menu: false }),
		Adding: ($, { open }) => $.evolve({ adding: open }),
		Show: ($, { pin }) => $.evolve({ pin }),
		Restore: ($, { item }) => $.evolve({ status: "" }).run(Restore.make({ item, id: item.id })),
		Restored: ($, { item }) => $.evolve({ status: `${item.name} is back.`, restored: [...$.model.restored, item.id] }),
		Fold: ($, { section }) => {
			const { open } = $.model;
			return $.evolve({ open: open.includes(section) ? open.filter((one) => one !== section) : [...open, section] });
		},
	},
	view: (h, model) => library(h, model),
});

const library = ProjectsDef.fragment((h, model: typeof Model.Type) => {
	const {
		id,
		view,
		query,
		filter,
		failed,
		context: { project, projects, designs, chats },
		designSelection,
	} = h.props;
	const selecting = designSelection !== null;
	const order: string[] = [];
	const selected = (design: string, range: boolean) => Page.DesignSelected({ design, range, order: [...order] });
	const deleted = h.props.deleted.filter((item) => !model.restored.includes(item.id));
	const action = (action: Edit["action"] | "copy", label: string, icon: IconName, index = -1, labelled = false, owner = "") =>
		h.button
			.class(labelled ? "button bar-action" : "icon-button")
			.attrs({ "aria-label": label, title: label })
			.on("click", () => (action === "copy" ? Page.Copy() : Page.Open({ action, index, project: owner })))
			.children(Icon(h, icon), labelled && h.span.class("bar-action-label").children(label));
	const actions = !project.id
		? []
		: [
				Popover(h, {
					key: "add",
					props: { open: model.adding, align: "end", sideOffset: 4 },
					onEmit: {
						RequestedOpen: () => Page.Adding({ open: true }),
						RequestedClose: () => Page.Adding({ open: false }),
						Settled: () => undefined,
					},
					view: (popup) =>
						h.div.children(
							popup
								.trigger({ element: h.button.class("button bar-action").attrs({ "aria-label": "Add", title: "Add" }) })
								.children(Icon(h, "plus"), h.span.class("bar-action-label").children("Add")),
							popup.portal(h.div)?.children(
								popup.positioner(h.div).children(
									popup.popup(h.div.class("design-actions")).children(
										popup.title(h.h2.class("hidden")).children("Add to " + project.name),
										(
											[
												["part", "Part to buy", "plug"],
												["design", "Design", "designs"],
												["chat", "Chat", "chat"],
												["note", "Note", "edit"],
											] as const
										).map(([action, label, icon]) =>
											Button(h, { onPress: Page.Open({ action, index: -1, project: "" }) })
												.key(action)
												.class("design-action")
												.children(Icon(h, icon), label),
										),
									),
								),
							),
						),
				}),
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
											.children(Icon(h, "edit"), "Edit"),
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
			];
	// A project says that it is one of the projects above its name, which stands as its owner wrote it.
	const header = id
		? PageHeader(h, { back: h.props.back, of: crumbs.projects(), title: project.name || "Project", name: !!project.name }, actions)
		: view === "deleted"
			? PageHeader(h, { back: h.props.back, of: crumbs.projects(), title: "Recently deleted" })
			: h.header.class("bar").children(
					h.h1.class("tag").children("Projects"),
					h.span.class("gap"),
					Popover(h, {
						key: "new",
						props: { open: model.adding, align: "end", sideOffset: 4 },
						onEmit: {
							RequestedOpen: () => Page.Adding({ open: true }),
							RequestedClose: () => Page.Adding({ open: false }),
							Settled: () => undefined,
						},
						view: (popup) =>
							h.div.children(
								popup
									.trigger({ element: h.button.class("button bar-action").attrs({ "aria-label": "New", title: "New" }) })
									.children(Icon(h, "plus"), h.span.class("bar-action-label").children("New")),
								popup.portal(h.div)?.children(
									popup.positioner(h.div).children(
										popup.popup(h.div.class("design-actions")).children(
											popup.title(h.h2.class("hidden")).children("New"),
											Button(h, { onPress: Page.Describe() }).class("design-action").children(Icon(h, "chat"), "Describe a design in chat"),
											h.props.canOpen &&
												h.a
													.class("design-action")
													.attr("href", AppRoute.Open.href())
													.on("click", () => Page.Adding({ open: false }))
													.children(Icon(h, "designs"), "Open a design file"),
											Button(h, { onPress: Page.Open({ action: "name", index: -1, project: "" }) })
												.class("design-action")
												.children(Icon(h, "open"), "Empty project"),
										),
									),
								),
							),
					}),
				);
	const main = h.main.class("page projects");
	const editor = model.edit && ProjectEditor(h, { key: "editor", props: { edit: model.edit }, onEmit: { Closed: (e) => Page.Closed(e) } });
	if (failed) return main.children(header, editor, Failed(h, "Couldn’t load your projects.", Page.Reload()));
	if (id && !project.id) return main.children(header, editor, Blank(h, "open", "Project missing", "It was deleted, or the link is wrong."));
	const status = [editor, h.p.class("project-status").attr("role", "status").children(model.status)];
	if (!id && view === "deleted")
		return main.children(
			header,
			status,
			deleted.length
				? [
						h.p.class("meta").children(`Kept for ${KEPT_DAYS} days, then gone for good.`),
						h.ul.class("project-index project-deleted").children(
							deleted.map((item) =>
								h.li.key(item.id).children(
									h.div.children(
										h.strong(item.name),
										h.p
											.class("meta")
											.children([item.design === undefined ? `Project · ${count(item.designs, "design")}` : "Design", daysLeft(item.until)].join(" · ")),
									),
									h.button
										.class("button")
										.attr("aria-label", `Restore ${item.name}`)
										.disabled(h.isRunning(Restore, { id: item.id }))
										.on("click", () => Page.Restore({ item }))
										.children(Icon(h, "undo"), "Restore"),
								),
							),
						),
					]
				: !model.status && Blank(h, "trash", "Nothing deleted", `What you delete stays here for ${KEPT_DAYS} days.`),
		);
	const isShopping = view === "shopping";
	const tab = (label: string, href: string, active: boolean) => h.a.attrs({ href, "aria-current": active ? "page" : undefined }).children(label);
	const section = (name: string, button: ReturnType<typeof action> | false) => h.header.class("project-heading").children(h.h2(name), button);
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
					(p.variant || many || p.cost) && h.p.class("meta").children([p.variant, many && owner.name, p.cost && p.cost + " each"].filter(Boolean).join(" · ")),
					h.div.class("part-links").children(
						p.reference &&
							h.button
								.class("text-button part-size")
								.attrs({ type: "button", "aria-label": `Sizes of ${p.name}` })
								.on("click", () => Page.Open({ action: "sizes", index, project: owner.id }))
								.children(outerSize(p.reference), measured(p.reference) && h.span.class("meta").children(measured(p.reference))),
						[p.url, ...(p.links ?? [])].filter(Boolean).map((url, i) =>
							h.a
								.key(String(i))
								.class("part-supplier")
								.attrs({
									href: url,
									title: new URL(url).hostname,
									"aria-label": `${p.name} at ${storeName(storeKey(url))}`,
									rel: "external noopener noreferrer",
									target: "_blank",
								})
								.children(storeName(storeKey(url))),
						),
					),
				),
				action("part", "Edit " + p.name, "edit", index, false, owner.id),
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
					: h.p.class("meta").children("Nothing left to buy. Go build.")),
			shown.map((n) => row(n.project, n.part, n.index, !id)),
		);
	};
	if (!id) {
		const linked = (link: Project["designs"][number]) => {
			const design = designs.find((d) => d.id === link.design);
			const version = design?.versions.find((v) => v.number === link.version);
			return design && version ? { design, version } : undefined;
		};
		/** Fronts a line: the picture of a design, with those of two more behind it, or an icon. */
		const front = (pictures: readonly (string | null | undefined)[], icon: IconName = "open") =>
			h.span
				.class("project-stack")
				.attr("aria-hidden", "true")
				.children(
					pictures.length
						? pictures
								.slice(0, 3)
								.map((src, i) => h.span.key(String(i)).children(Picture(h, src)))
								.toReversed()
						: h.span.class("project-folder", icon === "plug" && "part").children(Icon(h, icon)),
				);
		const line = (key: string, href: string, picture: ReturnType<typeof front>, name: string, about: string, toBuy = 0, design?: Design) => {
			if (design) order.push(design.id);
			const link = h.a
				.attrs({ href, inert: design && selecting ? "" : undefined })
				.children(
					picture,
					h.div.children(
						h.strong(name),
						h.p.class("meta").children(h.span(about), toBuy > 0 && h.span.class("to-buy").children(Icon(h, "plug"), `${toBuy} to buy`)),
					),
					!design && Icon(h, "next"),
				);
			return h.li.key(key).children(
				design
					? DesignRow(h, {
							key: design.id,
							props: { design, projects, layout: "index", selecting, checked: designSelection?.ids.includes(design.id) ?? false },
							slots: { link },
							onEmit: { Deleted: () => Page.DesignDeleted(), Selected: ({ range }) => selected(design.id, range) },
						})
					: link,
			);
		};
		const designLink = ({ design, version, follows }: Project["designs"][number]) =>
			AppRoute.Design.href({ params: { id: design }, search: follows ? {} : { v: version } });
		/** How the one design of a project stands, or how many there are. */
		const projectAbout = (p: Project) => {
			const [only] = p.designs;
			if (!only) return "Nothing designed yet";
			if (p.designs.length > 1) return count(p.designs.length, "design");
			const { print, earlier } = standing(printsOf(h.props.prints, only.design), only.version);
			return [linked(only) ? `v${only.version}` : "Deleted design", stateOf(print, earlier)?.text].filter(Boolean).join(" · ");
		};
		const picturesOf = (p: Project) => p.designs.flatMap((link) => linked(link)?.version.pictures[0] ?? []);
		const opensOn = (p: Project) => {
			const only = onlyDesign(p);
			return only && linked(only) ? only : undefined;
		};
		const projectLine = (p: Project, isFound = false) => {
			const only = opensOn(p);
			const about = (isFound ? "Project · " : "") + projectAbout(p);
			return line(
				p.id,
				only ? designLink(only) : projectLink(p.id),
				front(picturesOf(p)),
				p.name,
				about,
				p.parts.filter((part) => !part.owned).length,
				only ? linked(only)?.design : undefined,
			);
		};
		const { local, open } = h.props;
		// Such as one saved a moment ago, before its project is here.
		const loose = designs.filter((design) => !projects.some((p) => p.designs.some((link) => link.design === design.id)));
		const looseLine = (design: Design, about: string) => {
			const version = versionOf(design);
			return line(
				`design/${design.id}`,
				AppRoute.Design.href({ params: { id: design.id } }),
				front([version.pictures[0]]),
				design.name,
				`${about}v${version.number}`,
				0,
				design,
			);
		};
		const hasDesigns = projects.length + loose.length + local.length > 0;
		const results = () => {
			const matches = finder(query);
			const found = projects.filter((p) => matches(p.name, p.brief));
			const lines = [
				...found.map((p) => projectLine(p, true)),
				...designs.flatMap((design) => {
					const home = projects.find((p) => p.designs.some((link) => link.design === design.id));
					// Its project is found and opens on it.
					if (!matches(design.name) || (home && opensOn(home) && found.includes(home))) return [];
					if (!home) return [looseLine(design, "Design · ")];
					const link = home.designs.find((one) => one.design === design.id)!;
					const about = `Design in ${home.name} · v${link.version}`;
					return [line(`design/${design.id}`, designLink(link), front([linked(link)?.version.pictures[0]]), design.name, about, 0, design)];
				}),
				...local.filter((design) => matches(design.name)).map((design) => looseLine(design, "Design saved in this browser · ")),
				...projects.flatMap((p) =>
					p.parts
						.filter((part) => matches(part.name, part.variant))
						.map((part) => {
							const about = [`${part.owned ? "Owned" : "To buy"} for ${p.name}`, part.variant].filter(Boolean).join(" · ");
							return line(`part/${p.id}/${part.id}`, projectLink(p.id), front([], "plug"), `${part.quantity} × ${part.name}`, about);
						}),
				),
			];
			return lines.length
				? h.ul.class("project-index").attr("aria-label", "Found").children(lines)
				: h.p.class("meta").attr("role", "status").children(`Nothing here is called “${query.trim()}”.`);
		};
		const isSearching = !isShopping && query.trim() !== "";
		return main.onMount(AgentPreviews()).children(
			header,
			status,
			hasDesigns &&
				!isShopping &&
				h.div
					.key("search")
					.class("project-search")
					.attr("role", "search")
					.children(
						Icon(h, "search"),
						h.input
							.attrs({ type: "text", enterkeyhint: "search", autocomplete: "off", "aria-label": "Search", placeholder: "Search projects, designs and parts" })
							.value(query)
							.on("input", ({ value }) => Page.Searched({ query: value })),
						query && IconButton(h, { icon: "close", label: "Clear the search", onPress: Page.Searched({ query: "" }) }),
					),
			projects.length > 0 &&
				!isSearching &&
				h.nav
					.key("tabs")
					.class("project-tabs")
					.attr("aria-label", "Project views")
					.children(
						tab("All projects", AppRoute.Projects.href({ search: {} }), !isShopping),
						tab("Shopping list", AppRoute.Projects.href({ search: { view: "shopping" } }), isShopping),
					),
			!isShopping &&
				!isSearching &&
				open &&
				// What the open chat has open comes first.
				h.a
					.key("open")
					.class("job-link")
					.attr("href", AppRoute.Draft.href({ params: { id: open.chat } }))
					.children(
						open.busy ? h.span.class("rattle").attr("aria-hidden", "true") : Icon(h, "designs"),
						h.span
							.class("job-link-text")
							.children(
								h.strong(open.name || "New design"),
								h.span.class("meta").children(open.from === null ? "Open, not saved yet" : `Open, from v${open.from}`),
							),
						Icon(h, "next"),
					),
			!hasDesigns && !isShopping
				? !open &&
						!model.drafts.length &&
						h.figure.class("empty-library").children(
							h.div
								.class("sketch-fan")
								.attr("aria-hidden", "true")
								.children(
									h.span.class("sketch-card").children(Icon(h, "designs")),
									h.span.class("sketch-card").children(Icon(h, "plug")),
									h.span.class("sketch-card").children(Icon(h, "chat")),
								),
							h.figcaption("One build, one place: the designs to print, the parts to buy and the chats about it."),
						)
				: isShopping
					? shoppingList()
					: isSearching
						? results()
						: h.ul.class("project-index").children(
								projects.map((p) => projectLine(p)),
								loose.map((design) => looseLine(design, "")),
							),
			!isShopping &&
				!isSearching &&
				model.drafts.length > 0 &&
				h.section
					.key("drafts")
					.class("project-section")
					.children(
						h.header.class("project-heading").children(h.h2("Being designed")),
						h.ul
							.class("project-index project-drafts")
							.children(
								model.drafts.map((draft) =>
									h.li
										.key(draft.id)
										.children(
											front([`/api/draft/${draft.id}/${draft.revision}/preview.png`]),
											h.div.children(h.strong(draft.name || "New design"), h.p.class("meta").children(`Draft by ${draft.author}`)),
										),
								),
							),
					),
			!isShopping &&
				!isSearching &&
				local.length > 0 &&
				h.section
					.key("local")
					.class("project-section")
					.children(
						h.header.class("project-heading").children(h.h2("Saved in this browser")),
						h.p.class("meta").children("Gone when you clear its data. To keep one in the studio, open it, choose Adjust and save it to the studio."),
						h.ul.class("project-index").children(local.map((design) => looseLine(design, ""))),
					),
			!isShopping &&
				!isSearching &&
				deleted.length > 0 &&
				h.p
					.key("deleted")
					.class("deleted-link")
					.children(
						h.a
							.class("text-button")
							.attr("href", AppRoute.Projects.href({ search: { view: "deleted" } }))
							.children(Icon(h, "trash"), "Recently deleted"),
					),
		);
	}
	const { parts, notes = [] } = project;
	const pieces = project.designs.map((link) => {
		const design = designs.find((d) => d.id === link.design);
		return {
			...link,
			id: link.design,
			pin: link.design + ".v" + link.version,
			design,
			saved: design?.versions.find((v) => v.number === link.version),
			test: design?.fits?.find((f) => f.id === link.fit),
			...standing(printsOf(h.props.prints, link.design), link.version),
		};
	});
	const [shown] = pieces.filter((piece) => piece.saved);
	const edit = (what: Edit["action"], label: string, index: number) => action(what, label, "edit", index);
	const piece = ({ design, saved, version, follows, test, print, earlier }: (typeof pieces)[number], index: number, isShown: boolean) => {
		const state = stateOf(print, earlier);
		const name = design?.name ?? "Deleted design";
		const about = !saved
			? "No longer available"
			: [
					isShown && pieces.length > 1 && "Shown above",
					`${follows ? "v" : "Kept at v"}${version}`,
					saved.plates ? `${saved.plates.length} plates` : size(saved.size),
				]
					.filter(Boolean)
					.join(" · ");
		const words = h.span
			.class("project-line-text")
			.children(h.strong(name), h.span.class("meta").children(about), test && h.span.class("meta").children(fitLabel(test)));
		const modify = edit("design", "Edit " + name + " in this project", index);
		if (design && saved) order.push(design.id);
		return design && saved
			? DesignRow(h, {
					key: design.id,
					props: { design, projects, layout: "project", selecting, checked: designSelection?.ids.includes(design.id) ?? false },
					slots: {
						link: h.a
							.attrs({ href: AppRoute.Design.href({ params: { id: design.id }, search: { v: version } }), inert: selecting ? "" : undefined })
							.children(words, state && h.span.class("status-text").attr("data-state", state.state).children(state.text)),
						edit: modify,
					},
					onEmit: { Deleted: () => Page.DesignDeleted(), Selected: ({ range }) => selected(design.id, range) },
				})
			: h.div.key(String(index)).class("project-line project-piece").children(words, modify);
	};
	// The instructions made for the version the project shows, or else the newest there are.
	const guide = pieces
		.flatMap(({ design, version }) => {
			const guides = design?.instructions ?? [];
			const one = guides.find((g) => g.version === version) ?? guides[0];
			return one && design ? [{ ...one, name: design.name, current: one.version === version }] : [];
		})
		.sort((a, b) => +b.current - +a.current)[0];
	const placed = parts.filter((p) => p.reference && !p.reference.unplaced);
	const fits = pieces.flatMap(({ id: design, pin, design: found, version, saved }) => {
		const own = placed.filter((p) => designOf(project, p.reference) === design);
		return saved && own.length ? [{ design, pin, label: `${found!.name} · v${version}`, stl: saved.stl, parts: own }] : [];
	});
	const { pin } = model;
	const against = (pin && (fits.find((v) => v.pin === pin) ?? fits.find((v) => pin.startsWith(v.design + ".v")))) || fits[0];
	const unsure = pieces.length ? placed.filter((p) => !designOf(project, p.reference)) : [];
	const left = pieces.flatMap(({ design, saved, version, follows }) =>
		!design || !saved
			? ["A design of this project is no longer available."]
			: !follows && versionOf(design).number !== version
				? [`${design.name} is kept at v${version}. The main version is v${versionOf(design).number}.`]
				: [],
	);
	const others = [...left, ...unsure.map((p) => `${p.name} isn’t checked. Edit it and choose the design it sits in.`)];
	const isOpen = (key: string) => model.open.includes(key);
	const fold = (key: string, label: string) =>
		h.h2.children(
			h.button
				.class("text-button")
				.attrs({ type: "button", "aria-expanded": isOpen(key) ? "true" : "false" })
				.on("click", () => Page.Fold({ section: key }))
				.children(label, Icon(h, "next")),
		);
	const isEmpty = !pieces.length && !parts.length && !notes.length && !project.brief;
	return main.children(
		header,
		status,
		(isEmpty || project.brief) && h.p.class("project-brief").children(project.brief || "What you design, buy and decide in this project’s chats is kept here."),
		h.div.class("project-build").children(
			pieces.length > 0 &&
				h.div.class("project-stage").children(
					shown?.saved &&
						ModelView(h, { stl: shown.saved.stl, plates: shown.saved.plates, paint: shown.saved.paint, view: shown.design!.id, label: shown.design!.name }, []),
					h.div.children(
						shown && piece(shown, pieces.indexOf(shown), true),
						pieces.map((one, index) => one !== shown && piece(one, index, false)),
					),
					// For the whole build, so a button after the designs and not one more line among them.
					guide &&
						h.div.class("project-guide").children(
							h.a
								.class("button")
								.attr("href", instructionsLink(guide.design, guide.id))
								.children(Icon(h, "tool"), `Assembly instructions · ${count(guide.steps.length, "step")}`),
							// Only the owner says whether it went together.
							guide.result &&
								h.span
									.class("status-text")
									.attr("data-state", guide.result.result === "worked" ? "completed" : "held")
									.children(guide.result.result === "worked" ? "Built" : "Needs a change"),
							!guide.current && h.p.class("meta").children(`Made for ${guide.name} v${guide.version}`),
						),
				),
			parts.length > 0 &&
				h.section.class("project-section project-buy").children(
					section("Buy", parts.some((p) => !p.owned) && action("copy", "Copy list", "copy")),
					parts.map((p, index) => row(project, p, index, false)),
				),
			h.div.class("project-more").children(
				BuildWarnings(h, {
					key: "warnings" + JSON.stringify(fits.map(({ stl, parts }) => [stl, parts.map((p) => [p.id, p.name, p.reference])])) + others.join(),
					props: {
						fits: fits.map((v) => ({ label: v.label, stl: v.stl, parts: v.parts, pin: v.pin, current: v === against })),
						isNamed: pieces.length > 1,
						others,
						open: isOpen("warnings"),
					},
					onEmit: { Toggled: () => Page.Fold({ section: "warnings" }), Shown: ({ pin }) => Page.Show({ pin }) },
				}),
				notes.length > 0 &&
					h.section
						.class("project-fold")
						.children(
							fold("notes", `Notes (${notes.length})`),
							isOpen("notes") &&
								h.ul
									.class("project-notes")
									.children(
										notes.map((note, index) =>
											h.li
												.key(note.id)
												.children(
													h.div.children(h.p(note.text), note.source && h.p.class("meta").children(note.source)),
													edit("note", "Edit note " + (index + 1), index),
												),
										),
									),
						),
				h.section.class("project-fold").children(
					h.div.class("project-chat-line").children(
						project.chats.length > 0 && fold("chats", `Chats (${project.chats.length})`),
						h.a
							.class("text-button")
							.attr("href", AppRoute.ProjectChat.href({ params: { id } }))
							.children(Icon(h, "chat"), "Chat about this project"),
					),
					project.chats.length > 0 &&
						isOpen("chats") &&
						h.ul
							.class("project-chats")
							.children(
								project.chats.map((chat, i) =>
									h.li
										.key(chat)
										.children(
											h.a.attr("href", AppRoute.Chat.href({ params: { id: chat } })).children(chats.find((c) => c.id === chat)?.title ?? "Chat"),
											action("chat", "Take chat " + (i + 1) + " out", "close", i),
										),
								),
							),
				),
			),
		),
	);
});
