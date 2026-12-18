import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Project } from "../../src/api.ts";
import { workspace } from "./account-panel.ts";
import { Assembly } from "./assembly-view.ts";
import { LinksDialog } from "./links.ts";
import { copy } from "./insecure.ts";
import { type Context, type Edit, fitLabel, ProjectEditor, projectLink } from "./project-editor.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, Navigation, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { Blank, Failed, Icon, IconLink, type IconName, Picture, size } from "./ui.ts";

const empty: Project = { id: "", revision: 0, name: "", chats: [], designs: [], parts: [] };
const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

export const projectsView = StudioDef.fragment((h, model: StudioModel, id?: string, view?: string, pin?: string) => {
	const projects = AsyncResult.getOrElse(h.queries.projects, () => []);
	const designs = AsyncResult.getOrElse(h.queries.designs, () => []).filter((d) => !isLocal(d.id));
	const chats = model.chats ?? [];
	const project = projects.find((p) => p.id === id) ?? empty;
	const failed = AsyncResult.isFailure(h.queries.projects) || AsyncResult.isFailure(h.queries.designs);
	if (!failed && (AsyncResult.isInitial(h.queries.projects) || AsyncResult.isInitial(h.queries.designs)))
		return h.main.class("page projects").attr("aria-busy", "true");
	return Projects(h, {
		key: id ?? "projects",
		props: { context: { project, projects, designs, chats }, id, view, pin, failed },
		onEmit: { Reload: () => Message.ClickedReload() },
	});
});

const Page = UiSchema.TaggedEnum({
	Reload: {},
	Open: { action: wire<Edit["action"]>(), index: Schema.Number },
	Closed: { destination: Schema.NullOr(Schema.String) },
	Copy: {},
	Toggle: { index: Schema.Number },
	Finished: { status: Schema.String },
});
const Copy = Command.make("CopyShoppingList", { args: { project: wire<Project>() } }, ({ project }) =>
	Effect.promise(async () => {
		const list = project.parts
			.filter((p) => !p.owned)
			.map((p) => [p.quantity + " × " + p.name, p.variant, p.cost && p.cost + " each", p.url, ...(p.links ?? [])].filter(Boolean).join(" · "))
			.join("\n");
		return Page.Finished({ status: (await copy(list).catch(() => false)) ? "Shopping list copied." : "Couldn't copy the list." });
	}),
);
const Toggle = Command.make("TogglePart", { args: { project: wire<Project>(), part: Schema.String }, group: ["part"] }, ({ project }) =>
	Effect.tryPromise({ try: (signal) => post("projects", project, signal), catch: (error) => (error as Error).message }).pipe(
		Effect.match({ onSuccess: () => Page.Finished({ status: "" }), onFailure: (status) => Page.Finished({ status }) }),
	),
);
const Events = UiSchema.TaggedEnum({ Reload: {} });
const Model = Schema.Struct({ edit: Schema.NullOr(wire<Edit>()), status: Schema.String });
const ProjectsDef = Html.component({
	name: "Projects",
	props: Schema.Struct({
		context: wire<Context>(),
		id: Schema.UndefinedOr(Schema.String),
		view: Schema.UndefinedOr(Schema.String),
		pin: Schema.UndefinedOr(Schema.String),
		failed: Schema.Boolean,
	}),
	model: Model,
	message: Page,
	events: Events,
	restore: false,
});
const Projects = ProjectsDef.make({
	init: () => ({ edit: null, status: "" }),
	update: {
		Reload: ($) => $.emit(Events.Reload()),
		// Keep the revision the editor opened with, even when a newer one arrives over SSE.
		Open: ($, { action, index }) => $.evolve({ edit: { action, index, context: $.props.context }, status: "" }),
		Closed: ($, { destination }) => {
			const next = $.evolve({ edit: null });
			if (destination === null) return next;
			return destination
				? next.run(Navigation.Project.push({ params: { id: destination }, search: {} }).pipe(Command.asNoop))
				: next.run(Navigation.Projects.push().pipe(Command.asNoop));
		},
		Copy: ($) => $.run(Copy.make({ project: $.props.context.project })),
		Toggle: ($, { index }) => {
			const project = structuredClone($.props.context.project);
			const part = project.parts[index]!;
			part.owned = !part.owned;
			return $.evolve({ status: "" }).run(Toggle.make({ project, part: part.id }));
		},
		Finished: ($, { status }) => $.evolve({ status }),
	},
	view: (h, model) => library(h, model),
});

const library = ProjectsDef.fragment((h, model: typeof Model.Type) => {
	const {
		id,
		view,
		pin,
		failed,
		context: { project, projects, designs, chats },
	} = h.props;
	const action = (action: Edit["action"] | "copy", label: string, icon: IconName, index = -1, primary = false) =>
		h.button
			.class(primary ? "button primary" : "icon-button")
			.attrs({ "aria-label": label, title: label })
			.on("click", () => (action === "copy" ? Page.Copy() : Page.Open({ action, index })))
			.children(Icon(h, icon), primary && label);
	const header = h.header
		.class("bar")
		.children(
			id && IconLink(h, { icon: "back", label: "All projects", href: AppRoute.Projects.href() }),
			h.h1.class("tag").children(project.name || "Projects"),
			h.span.class("gap"),
			!id
				? action("name", "New project", "plus", -1, true)
				: project.id && [
						workspace() && LinksDialog(h, { key: `links-${project.id}`, props: { kind: "project", id: project.id, name: project.name } }),
						action("name", "Edit project", "compose"),
						action("delete", "Delete project", "trash"),
					],
		);
	const main = h.main.class("page projects");
	const editor = model.edit && ProjectEditor(h, { key: "editor", props: { edit: model.edit }, onEmit: { Closed: (e) => Page.Closed(e) } });
	if (failed) return main.children(header, editor, Failed(h, "Couldn't load the project library.", Page.Reload()));
	if (id && !project.id) return main.children(header, editor, Blank(h, "Project missing", "This project is no longer available."));
	const status = [editor, h.p.class("project-status").attr("role", "status").children(model.status)];
	if (!id)
		return main.children(
			header,
			status,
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
	const missing = parts.filter((p) => !p.owned);
	const shopping = view === "shopping";
	const assembly = view === "assembly";
	const tab = (label: string, key: string, active: boolean) =>
		h.a.attrs({ href: projectLink(id, key), "aria-current": active ? "page" : undefined }).children(label);
	const tabs = h.nav
		.class("project-tabs")
		.attr("aria-label", "Project views")
		.children(tab("Overview", "", !shopping && !assembly), tab("Shopping list", "shopping", shopping), tab("Assembly", "assembly", assembly));
	const section = (name: string, button: ReturnType<typeof action> | false) =>
		h.header.class("project-heading").children(h.h2.class("tag").children(name), button);
	const purchased = h.section.class("project-section").children(
		shopping
			? section(count(missing.length, "item") + " needed", missing.length ? action("copy", "Copy list", "copy") : false)
			: section("Parts", action("part", "Add part", "plus")),
		!(shopping ? missing : parts).length && h.p.class("meta").children(shopping ? "Nothing left to buy." : "Add a board, cable or fastener."),
		parts.map((p, index) =>
			shopping && p.owned
				? false
				: h.div
						.key(p.id)
						.class("project-row")
						.children(
							h.button
								.class("icon-button", "part-state")
								.disabled(h.isRunning(Toggle, { part: p.id }))
								.on("click", () => Page.Toggle({ index }))
								.attrs({
									"aria-pressed": p.owned ? "true" : "false",
									"aria-label": "Owned · " + p.name,
									title: p.owned ? "Mark as needed" : "Mark as owned",
								})
								.children(h.span.children(p.owned && Icon(h, "check"))),
							h.div.class("project-text").children(
								h.strong(p.quantity + " × " + p.name),
								p.variant && h.p(p.variant),
								!shopping && p.reference && h.p.class("meta").children(size([p.reference.width, p.reference.depth, p.reference.height]), " · In assembly"),
								!shopping && p.source && h.p.class("meta").children(p.source),
								p.cost && h.p.class("meta").children(p.cost + " each"),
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
							action("part", "Edit " + p.name, "compose", index),
						),
		),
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
										.on("click", () => Page.Open({ action: "part", index: i }))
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
		shopping
			? purchased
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
																design.versions[0]!.number > version && h.p.class("meta").children("v" + design.versions[0]!.number + " available"),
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
