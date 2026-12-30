// The pages this tab went through, one per history entry, so that a page's back arrow is the browser's own Back.
import { Effect, Option, Schema } from "effect";
import { Command, Mount, Router, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Design, Project } from "../../src/api.ts";
import { holdersOf, onlyDesign } from "./place-design.ts";
import { AppRoute, isNewChat, Message, type StudioModel } from "./studio.ts";
import { Icon, IconLink } from "./ui.ts";

type AnyRoute = typeof AppRoute.Type;
/** A history entry. `top` is where its chat was left, unless that was the end. */
type Step = { url: string; top?: number | undefined };

const KEY = "brozzle-trail";
let steps: Record<number, Step> = {};
let at = 0;

const pathOf = (url: string) => url.split("?")[0]!;
const keep = () => {
	try {
		sessionStorage.setItem(KEY, JSON.stringify(steps));
	} catch {
		// Without storage the trail ends at a reload.
	}
};

/** Picks the trail up after a reload. The browser keeps the entries of a tab and their numbers. */
export const startTrail = Effect.gen(function* () {
	const router = yield* Router.Router;
	try {
		steps = JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as typeof steps;
	} catch {
		steps = {};
	}
	follow(router.location());
	window.addEventListener("pagehide", keep);
});

/** Notes where a navigation went, and returns how to go back from there. */
export function follow({ route, url, index, action }: Router.Location) {
	at = index;
	if (action === "push") for (const key of Object.keys(steps)) if (Number(key) >= index) delete steps[Number(key)];
	const step = steps[index];
	if (step && pathOf(step.url) === pathOf(url)) step.url = url;
	// A page loaded in full numbers its entries from 0 again, so what was noted belongs to other entries.
	else if (action === "initial" || action === "pop") steps = { [index]: { url } };
	else steps[index] = { url };
	keep();
	return wayFrom(route as AnyRoute);
}

/** The entry that shows now. */
export const here = (): Step => (steps[at] ??= { url: "" });

const routeOf = (url: string) => Option.getOrUndefined(AppRoute.parse(url)) as AnyRoute | undefined;
/** The design a page belongs to: its own, or one of those that open from it. */
const designOf = (route: AnyRoute) => {
	switch (route._tag) {
		case "Design":
		case "Adjust":
		case "Editor":
		case "Instructions":
			return route.params.id;
		case "Remix":
			return route.search.design;
		default:
			return undefined;
	}
};
/** Versions, tabs and filters are the same page. A slicing job isn't the form that started it. */
const pageOf = (route: AnyRoute) => (route._tag === "Slicing" ? `slicing/${route.search.job ?? ""}` : pathOf(AppRoute.print(route)));

/** The page before this one, `by` entries back. A design skips the pages that open from it, which lead back to it. */
export function wayFrom(route: AnyRoute): StudioModel["back"] {
	const design = route._tag === "Design" ? route.params.id : undefined;
	for (let index = at - 1; steps[index]; index--) {
		const before = routeOf(steps[index]!.url);
		if (!before) return null;
		if (design === undefined ? pageOf(before) !== pageOf(route) : designOf(before) !== design) return { url: steps[index]!.url, by: at - index };
	}
	return null;
}

const NAMES: Partial<Record<AnyRoute["_tag"], string>> = {
	Draft: "Open design",
	Project: "Project",
	Remix: "Scale or move a hole",
	Designs: "All designs",
	Adjust: "Adjust",
	Instructions: "Assembly instructions",
	Editor: "SolidCraft",
	Open: "Open a design",
	PrintJob: "Print job",
	PrintRecord: "Print job",
	Prints: "Printing",
};
const nameOf = (route: AnyRoute, { chats }: StudioModel, designs: readonly Design[]) => {
	if (isNewChat(route)) return "New chat";
	switch (route._tag) {
		case "Chat":
			return chats?.find(({ id }) => id === route.params.id)?.title || "Chat";
		case "Design":
			return designs.find(({ id }) => id === route.params.id)?.name ?? "Design";
		case "Projects":
			return route.search.view === "shopping" ? "Shopping list" : route.search.view === "deleted" ? "Recently deleted" : "All projects";
		case "Slicing":
			return route.search.job ? "Print job" : "New print";
		default:
			return NAMES[route._tag] ?? "Settings";
	}
};

export const Way = Schema.Struct({ label: Schema.String, href: Schema.String, by: Schema.optional(Schema.Number) });
type Way = typeof Way.Type;

/** Back to where the person came from. A page opened directly goes to `parent`. */
export const wayBack = (model: StudioModel, designs: readonly Design[], parent: AnyRoute): Way => {
	const from = model.back && routeOf(model.back.url);
	return from
		? { label: nameOf(from, model, designs), href: model.back!.url, by: model.back!.by }
		: { label: nameOf(parent, model, designs), href: AppRoute.print(parent) };
};

const StepBack = Mount.make("StepBack", { args: { by: Schema.Number } }, (link: HTMLAnchorElement, { by }) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const onClick = (event: MouseEvent) => {
				// Opening it in a new tab follows the link.
				if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || history.length <= by) return;
				event.preventDefault();
				history.go(-by);
			};
			link.addEventListener("click", onClick);
			return onClick;
		}),
		(onClick) => Effect.sync(() => link.removeEventListener("click", onClick)),
	).pipe(Effect.andThen(Effect.never)),
);

/** The back arrow at the start of a page's header. */
export const BackLink = <M>(h: Html.H<M>, { label, href, by }: Way) => {
	const link = IconLink(h, { icon: "back", label, href });
	return by === undefined ? link : link.onMount(StepBack({ by }));
};

/** The page a design is listed on: that of its project, unless that opens on the design. Without a studio, where `projects` is null, Designs. */
export const homeOf = (projects: readonly Project[] | null, design?: string): AnyRoute => {
	if (!projects) return AppRoute.Designs();
	const project = design === undefined ? undefined : holdersOf(projects, design)[0];
	return project && !onlyDesign(project) ? AppRoute.Project({ params: { id: project.id }, search: {} }) : AppRoute.Projects({ search: {} });
};

/** A page that another belongs to. */
export const Crumb = Schema.Struct({ label: Schema.String, href: Schema.String });
type Crumb = typeof Crumb.Type;
export const crumbs = {
	/** A version of a design, under its project. Without a studio there are no projects, and `projects` is null. */
	design: (projects: readonly Project[] | null, design?: Pick<Design, "id" | "name">, version?: number): Crumb[] => [
		...(projects
			? crumbs.projects(
					design &&
						holdersOf(projects, design.id)
							.slice(0, 1)
							.find((project) => !onlyDesign(project)),
				)
			: [{ label: "Designs", href: AppRoute.Designs.href() }]),
		...(design
			? [{ label: `${design.name}${version ? ` v${version}` : ""}`, href: AppRoute.Design.href({ params: { id: design.id }, search: { v: version } }) }]
			: []),
	],
	printing: (): Crumb[] => [{ label: "Printing", href: AppRoute.Prints.href() }],
	chat: (id: string, chats: StudioModel["chats"]): Crumb[] => [
		{ label: chats?.find((chat) => chat.id === id)?.title || "Chat", href: AppRoute.Chat.href({ params: { id } }) },
	],
	/** The projects, and with one, what belongs to that project: its chats and its instructions. */
	projects: (project?: Pick<Project, "id" | "name">): Crumb[] => [
		{ label: "Projects", href: AppRoute.Projects.href({ search: {} }) },
		...(project ? [{ label: project.name, href: AppRoute.Project.href({ params: { id: project.id }, search: {} }) }] : []),
	],
};

/** What a page belongs to, outermost first, small above its title. */
export const Crumbs = <M>(h: Html.H<M>, of: readonly Crumb[], back?: Way) =>
	h.nav.attr("aria-label", "Breadcrumb").children(
		h.ol.class("crumbs").children(
			of.map(({ label, href }, index) => {
				// The page the arrow returns to is the same one, with the chat it was opened from and the place it was left at.
				const isBack = back?.by !== undefined && pathOf(back.href) === pathOf(href);
				const link = h.a.attrs({ href: isBack ? back.href : href, title: label }).children(h.span(label));
				return h.li.key(href).children(index > 0 && Icon(h, "next"), isBack ? link.onMount(StepBack({ by: back.by! })) : link);
			}),
		),
	);

/**
 * The header of a page that sits under another: the arrow back to where the person came from, what the page belongs to,
 * outermost first, and its title. A `name` is a title that a person gave, and stands as they wrote it.
 * Without a studio, the page that opens a design is the first one, so it has neither an arrow nor a breadcrumb.
 */
export const PageHeader = <M, C extends View.Children<M> = []>(
	h: Html.H<M>,
	{ back, of, title, name = false }: { back: Way | undefined; of: readonly Crumb[]; title: string; name?: boolean },
	actions?: C,
) =>
	h.header
		.key("bar")
		.class("bar")
		.children(
			back && BackLink(h, back),
			h.div.class("bar-title").children(
				of.length > 0 && Crumbs(h, of, back),
				h.h1
					.class(!name && "tag")
					.attr("title", title)
					.children(title),
			),
			actions,
		);

/** Before a version saved from a page of its design shows: goes back to the design's page if it was opened there, so that Back then leaves the design. */
export const ReturnToDesign = Command.make("ReturnToDesign", { args: { design: Schema.String, version: Schema.Number } }, ({ design, version }) =>
	Effect.gen(function* () {
		const entry = (index: number) => routeOf(steps[index]?.url ?? "");
		let index = at;
		for (let route = entry(index); route && route._tag !== "Design" && designOf(route) === design; route = entry(index)) index--;
		const opened = entry(index);
		if (index < at && opened?._tag === "Design" && opened.params.id === design)
			yield* Effect.callback<void>((resume) => {
				const onPop = () => resume(Effect.void);
				window.addEventListener("popstate", onPop, { once: true });
				history.go(index - at);
				return Effect.sync(() => window.removeEventListener("popstate", onPop));
			}).pipe(Effect.timeoutOption("1 second"));
		return Message.ReadyForSaved({ design, version });
	}),
);
