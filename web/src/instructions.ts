// The cover lists what it takes, each step brings its parts in, and the end shows the finished object and asks how it went.
import { Effect, Queue, Schema, type Scope, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import type { Design, Instructions, Project, Side } from "../../src/api.ts";
import { wordedCheck } from "../../src/design-name.ts";
import { printsOf, standing } from "../../src/pieces.ts";
import { fitName } from "./fit.ts";
import { assemblyCard } from "./outcome.ts";
import { AppRoute, Message, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { crumbs, homeOf, PageHeader, wayBack } from "./trail.ts";
import { Blank, Failed, Icon, IconButton, resizedNote } from "./ui.ts";
import { versionOf } from "./versions.ts";

export const instructionsLink = (design: string, id: string) => AppRoute.Instructions.href({ params: { id: design, guide: id } });

/** Which way the arrow beside a part's name turns, from the `down` icon. */
const ARROW: Record<Side, number> = { top: 0, bottom: 180, left: -90, right: 90, front: 180, back: 0 };
const Position = { at: Schema.Number };
const Action = UiSchema.TaggedEnum({
	Go: Position,
	Replay: {},
	/** A bought part of the project is in the house, or isn't after all. */
	Own: { part: Schema.String },
	Owned: { error: Schema.String },
	Discuss: { text: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Discuss: { text: Schema.String } });
const Own = Command.make("OwnPart", { args: { project: wire<Project>(), part: Schema.String }, group: ["part"] }, ({ project }) =>
	Effect.tryPromise({ try: (signal) => post("projects", project, signal), catch: (error) => (error as Error).message }).pipe(
		Effect.match({ onSuccess: () => Action.Owned({ error: "" }), onFailure: (error) => Action.Owned({ error }) }),
	),
);
const RememberStep = Command.make("RememberStep", { args: Position }, ({ at }) =>
	Effect.sync(() => {
		const url = new URL(location.href);
		if (at) url.searchParams.set("step", String(at));
		else url.searchParams.delete("step");
		history.replaceState(history.state, "", url);
		return Component.noop;
	}),
);

const ShowStep = Mount.make(
	"ShowStep",
	{ args: { guide: wire<Instructions>(), ...Position, replay: Schema.Number } },
	(canvas: HTMLCanvasElement, { guide }, changes) =>
		Effect.gen(function* () {
			const [{ createStepsViewer }, stls] = yield* Effect.tryPromise((signal) =>
				Promise.all([
					import("./steps-viewer.ts"),
					Promise.all(
						guide.parts.map(async (_, i) => {
							const response = await fetch(`/api/instructions/${guide.id}/${i}.stl`, { signal });
							if (!response.ok) throw new Error();
							return new Uint8Array(await response.arrayBuffer());
						}),
					),
				]),
			);
			const viewer = yield* Effect.acquireRelease(
				Effect.try(() => createStepsViewer(canvas, guide, stls)),
				(viewer) => Effect.sync(() => viewer.close()),
			);
			const fit = () => viewer.fit();
			canvas.addEventListener("dblclick", fit);
			yield* Effect.addFinalizer(() => Effect.sync(() => canvas.removeEventListener("dblclick", fit)));
			const total = guide.steps.length;
			yield* Stream.runForEach(changes, ({ at }) =>
				Effect.try(() => {
					const step = at > 0 && at <= total;
					viewer.show(step ? at - 1 : total, step);
					if (at === total + 1) viewer.fit();
				}),
			);
		}).pipe(
			Effect.scoped,
			Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = ""))),
			Effect.as(Component.noop),
		),
);

// A swipe on the caption strip chooses the step it stops on. Ignore intermediate rows when scrolling to a chosen step.
const FollowStep = Mount.makeStream("FollowStep", { args: Position }, (list: HTMLOListElement, initial, changes) =>
	Stream.callback<number>((queue) =>
		Effect.gen(function* () {
			const wide = matchMedia("(min-width: 900px)");
			const rows = Array.from(list.children);
			// Open a linked step before observing swipes. A swipe can interrupt an animated initial scroll.
			if (!wide.matches) list.scrollLeft = (rows[initial.at] as HTMLElement).offsetLeft;
			let scrolling: Element | undefined;
			const observer = new IntersectionObserver(
				(entries) => {
					if (wide.matches) return;
					for (const entry of entries) {
						if (entry.intersectionRatio < 0.6 || scrolling) continue;
						Queue.offerUnsafe(queue, rows.indexOf(entry.target));
					}
				},
				{ root: list, threshold: 0.6 },
			);
			const controller = new AbortController();
			const { signal } = controller;
			// A swipe takes over from a button's smooth scroll, even if it stops on a skipped step.
			for (const type of ["pointerdown", "touchstart", "wheel"]) list.addEventListener(type, () => (scrolling = undefined), { passive: true, signal });
			list.addEventListener(
				"scrollend",
				() => {
					if (wide.matches) return;
					const distance = (row: Element) => Math.abs((row as HTMLElement).offsetLeft - list.scrollLeft);
					// The end of a button's scroll is no swipe. That of the one before can come after the next has begun.
					if (scrolling) {
						if (distance(scrolling) <= 2) scrolling = undefined;
						return;
					}
					const nearest = rows.reduce((best, row) => (distance(row) < distance(best) ? row : best));
					Queue.offerUnsafe(queue, rows.indexOf(nearest));
				},
				{ signal },
			);
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					controller.abort();
					observer.disconnect();
				}),
			);
			for (const row of rows) observer.observe(row);
			yield* Stream.runForEach(changes, ({ at }) =>
				Effect.sync(() => {
					const item = rows[at] as HTMLElement;
					const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
					scrolling = undefined;
					if (wide.matches) item.scrollIntoView({ block: "nearest", behavior });
					else if (Math.abs(list.scrollLeft - item.offsetLeft) > 2) {
						scrolling = item;
						list.scrollTo({ left: item.offsetLeft, behavior });
					}
				}),
			).pipe(Effect.forkScoped);
		}),
	),
);

/** 0 is the cover, 1 to `total` the steps, `total + 1` the finished object. */
const position = (guide: Instructions, at: number) => Math.max(0, Math.min(Math.trunc(at), guide.steps.length + 1));
const go = (at: number) => Action.Go({ at });
const Player = Html.component({
	name: "Instructions",
	props: Schema.Struct({
		guide: wire<Instructions>(),
		back: Schema.Struct({ href: Schema.String, label: Schema.String }),
		/** The project the design is a piece of. It names the bought parts and knows which are in the house. */
		project: wire<Project | undefined>(),
		/** How the printed parts stand, in a word or two. */
		printed: Schema.String,
		/** The version the design is on, when these were made for another. */
		on: Schema.UndefinedOr(Schema.Number),
		/** What goes into an opening of the design that nobody has tried yet. */
		untested: Schema.UndefinedOr(Schema.String),
	}),
	model: Schema.Struct({ ...Position, replay: Schema.Number, error: Schema.String }),
	message: Action,
	events: Events,
	restore: false,
}).make({
	init: ($) => {
		const at = position($.props.guide, Number(new URLSearchParams(globalThis.location?.search).get("step")) || 0);
		return $.set({ at, replay: 0, error: "" }).run(RememberStep.make({ at }));
	},
	update: {
		Go: ($, action) => {
			const at = position($.props.guide, action.at);
			return at === $.model.at ? $.model : $.evolve({ at }).run(RememberStep.make({ at }));
		},
		Replay: ($) => ($.props.guide.steps[$.model.at - 1] ? $.evolve({ replay: $.model.replay + 1 }) : $.model),
		Own: ($, { part }) => {
			const project = structuredClone($.props.project!);
			const found = project.parts.find(({ id }) => id === part)!;
			found.owned = !found.owned;
			return $.evolve({ error: "" }).run(Own.make({ project, part }));
		},
		Owned: ($, { error }) => $.evolve({ error }),
		Discuss: ($, { text }) => $.emit(Events.Discuss({ text })),
	},
	subscriptions: ({ model: { at }, props: { guide } }) => [
		HtmlSubscription.onDocument(
			"keydown",
			({ key, defaultPrevented, alt, ctrl, meta, editable }) => {
				if (defaultPrevented || alt || ctrl || meta || editable) return;
				// Space already presses a focused button.
				if (key === " " && globalThis.document?.activeElement?.closest("button, a")) return;
				if (key === "r" || key === "R") return Action.Replay();
				const to = { ArrowRight: at + 1, " ": at + 1, ArrowLeft: at - 1, Home: 0, End: guide.steps.length }[key];
				return to === undefined ? undefined : go(to);
			},
			{ preventDefault: true },
		),
	],
	view: (h, { at, replay, error }) => {
		const { guide, back, project, printed, on, untested } = h.props;
		const { parts, steps, needs = [] } = guide;
		const total = steps.length,
			end = at === total + 1;
		const current = steps[at - 1];
		const bodies = parts.filter((part) => part.need === undefined);
		const amount = (count: number, name: string) => (count > 1 ? `${count} × ${name}` : name);
		const need = ({ name, quantity, tool }: (typeof needs)[number]) => {
			// A bought part goes by the name the project gives it.
			const part = tool ? undefined : project?.parts.find((one) => one.name.toLowerCase() === name.toLowerCase());
			return h.li.key("need " + name).children(
				part
					? h.button
							.class("icon-button", "part-state")
							.disabled(h.isRunning(Own, { part: part.id }))
							.on("click", () => Action.Own({ part: part.id }))
							.attrs({ "aria-pressed": part.owned ? "true" : "false", "aria-label": "Owned · " + name, title: part.owned ? "Mark as needed" : "Mark as owned" })
							.children(h.span.children(part.owned && Icon(h, "check")))
					: Icon(h, tool ? "tool" : "plug"),
				h.strong(amount(quantity, name)),
				part && !part.owned && h.span.class("meta").children("To buy"),
			);
		};
		const row = (i: number, title: string, body: View.Children<typeof Action.Type, never>, warning?: string) => {
			const done = i > 0 && i < at;
			return h.li
				.key(String(i))
				.class("assembly-guide-step")
				.attrs({ "aria-current": i === at ? "step" : undefined, "data-done": done ? "" : undefined })
				.children(
					h.button
						.class("assembly-guide-head")
						.attr("type", "button")
						.on("click", go(i))
						.children(
							h.span.class("assembly-guide-number stencil").children(done ? Icon(h, "check") : i > 0 && i <= total && String(i)),
							h.h2(title),
							warning && Icon(h, "alert"),
						),
					h.div.class("assembly-guide-body").children(h.div.children(body)),
				);
		};
		return h.section
			.class("assembly-guide")
			.attrs({ "aria-label": "Assembly instructions", "data-at": !at ? "cover" : end ? "end" : "step" })
			.children(
				h.div.class("model-view").children(
					h.canvas
						.attrs({ role: "img", tabindex: "0", "aria-label": current ? `${guide.title}, step ${at}: ${current.title}` : guide.title })
						.onMount(ShowStep({ guide, at, replay })),
					h.p.class("model-view-failed").children("This browser can’t show 3D."),
					current && h.p.class("assembly-guide-count").children(h.span(String(at)), h.span(`of ${total}`)),
					(end || current?.warning) &&
						h.span
							.class("sticker assembly-guide-sticker")
							.attr("data-state", end ? "completed" : "failed")
							.children(end ? "Built" : "Check fit"),
					h.div
						.class("model-tools")
						.children(
							current?.from && current.parts.length > 0 && IconButton(h, { label: "Replay", icon: "reload", onPress: Action.Replay() }),
							end && IconButton(h, { label: "Start over", icon: "reload", onPress: go(0) }),
						),
				),
				h.nav
					.class("assembly-guide-rail")
					.attr("aria-label", "Steps")
					.children(
						steps.map((step, i) =>
							h.button
								.key(String(i))
								.attrs({
									type: "button",
									"aria-label": `Step ${i + 1}: ${step.title}`,
									"data-warning": step.warning ? "" : undefined,
									"data-state": i + 1 < at ? "done" : i + 1 === at ? "current" : "next",
								})
								.on("click", go(i + 1)),
						),
					),
				h.ol
					.class("assembly-guide-steps")
					.onMount(FollowStep({ at }).pipe(Mount.map(go)))
					.children(
						row(0, guide.title, [
							// What it takes: the printed parts with how they stand, then what is bought and the tools.
							h.ul
								.class("assembly-needs")
								.children(
									h.li
										.key("printed")
										.children(
											Icon(h, "prints"),
											h.strong(`${bodies.length} printed ${bodies.length === 1 ? "part" : "parts"}`),
											h.span.class("meta").children(printed),
											h.span
												.class("assembly-guide-parts")
												.children(bodies.map(({ name }) => h.span.class("assembly-guide-chip placed").children(wordedCheck(name)))),
										),
									needs.map(need),
								),
							untested && h.p.class("warning").children(Icon(h, "alert"), h.span(`Nobody has tried how the ${untested} fits yet. Try one first.`)),
							on !== undefined && h.p.class("meta").children(`Made for v${guide.version}. The main version is v${on}.`),
							guide.resized && h.p.class("warning").children(Icon(h, "alert"), h.span(resizedNote(guide.resized, "instructions"))),
							error && h.p.class("note-error").attr("role", "alert").children(error),
						]),
						steps.map(({ title, text, parts: indexes, uses = [], from, warning }, i) =>
							row(
								i + 1,
								title,
								[
									text && h.p(text),
									h.p.class("assembly-guide-parts").children(
										indexes.map((index) => parts[index]!.need === undefined && h.span.class("assembly-guide-chip").children(wordedCheck(parts[index]!.name))),
										uses.map(({ need, count }) => h.span.class("assembly-guide-chip bought").children(amount(count, needs[need]!.name))),
										from && h.span.class("assembly-guide-side").children(Icon(h, "down").style({ rotate: `${ARROW[from]}deg` }), `from the ${from}`),
									),
									warning && h.p.class("warning").children(Icon(h, "alert"), h.span(warning)),
								],
								warning,
							),
						),
						row(total + 1, "Built", [h.p("Everything is in place. Any parts left over?"), assemblyCard(h, guide, (text) => Action.Discuss({ text }))]),
					),
				h.footer.class("assembly-guide-nav steps").children(
					current &&
						h.button
							.class("button")
							.on("click", go(at - 1))
							.children("Back"),
					end
						? h.a.class("button primary").attr("href", back.href).children(back.label)
						: h.button
								.key("next")
								.class("button primary")
								.on("click", go(at + 1))
								.children(!at ? "Start" : at === total ? "Finish" : "Next"),
				),
			);
	},
});

export const instructionsView = StudioDef.fragment((h, model: StudioModel, design: string, id: string) => {
	// The instructions belong to their design. A project it is a piece of names the bought parts and knows which are there.
	const projects = AsyncResult.getOrElse(h.queries.projects, () => []);
	const project = projects.find(({ designs }) => designs.some((piece) => piece.design === design));
	const page = (designs: readonly Design[], content: View.Content<typeof Message.Type, Scope.Scope> | false, busy = false) => {
		const found = designs.find((d) => d.id === design);
		const guide = found?.instructions?.find((g) => g.id === id);
		const parent = found ? AppRoute.Design({ params: { id: design }, search: { v: guide?.version } }) : homeOf(projects);
		const back = wayBack(model, designs, parent);
		const player = () => {
			const { print, earlier } = standing(printsOf(model.prints, design), guide!.version);
			const on = versionOf(found!).number;
			const fit = project?.designs.find((piece) => piece.design === design)?.fit;
			const test = found!.fits?.find((one) => one.id === fit);
			// Opened from its project, it ends there.
			const fromProject = project && back.href.split("?")[0] === AppRoute.Project.href({ params: { id: project.id }, search: {} });
			return Player(h, {
				key: guide!.id,
				props: {
					guide: guide!,
					back: fromProject ? { href: back.href, label: "Back to the project" } : { href: AppRoute.print(parent), label: "Back to the design" },
					project,
					printed:
						// One plate says nothing about the others.
						print?.state === "printing" || print?.state === "completed"
							? print.plate === undefined
								? print.state === "printing"
									? "Printing"
									: "Printed"
								: `Plate ${print.plate}: ${print.state === "printing" ? "printing" : "printed"}`
							: earlier
								? `v${earlier.version}${earlier.plate === undefined ? "" : ` plate ${earlier.plate}`} printed`
								: "Not printed",
					on: on === guide!.version ? undefined : on,
					untested: test && !test.result ? fitName(test) : undefined,
				},
				onEmit: { Discuss: ({ text }) => Message.ClickedDiscuss({ text, project: project?.id }) },
			});
		};
		return h.main
			.class("page instructions")
			.attrs({ "aria-busy": busy ? "true" : undefined, "aria-label": busy ? "Loading the instructions" : undefined })
			.children(
				PageHeader(h, { back, of: crumbs.design(projects, found, guide?.version), title: "Assembly instructions" }),
				content || (!busy && (guide ? player() : Blank(h, "file", "Instructions missing", "They were deleted, or the link is wrong."))),
			);
	};
	return AsyncResult.match(h.queries.designs, {
		onInitial: () => page([], false, true),
		onFailure: () => page([], Failed(h, "Couldn’t load these instructions.", Message.ClickedReload())),
		onSuccess: ({ value }) => page(value, false),
	});
});
