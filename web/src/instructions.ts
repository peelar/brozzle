// The cover shows every part, each step brings its parts in, and the end shows the finished object.
import { Effect, Queue, Schema, type Scope, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import type { Design, Instructions, Side } from "../../src/api.ts";
import { wordedCheck } from "../../src/design-name.ts";
import { AppRoute, Message, StudioDef, type StudioModel, wire } from "./studio.ts";
import { crumbs, PageHeader, wayBack } from "./trail.ts";
import { Blank, Failed, Icon, IconButton } from "./ui.ts";

export const instructionsLink = (design: string, id: string) => AppRoute.Instructions.href({ params: { id: design, guide: id } });

/** Which way the arrow beside a part's name turns, from the `down` icon. */
const ARROW: Record<Side, number> = { top: 0, bottom: 180, left: -90, right: 90, front: 180, back: 0 };
const Position = { at: Schema.Number };
const Action = UiSchema.TaggedEnum({ Go: Position, Replay: {} });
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
						if (entry.intersectionRatio < 0.6 || (scrolling && scrolling !== entry.target)) continue;
						scrolling = undefined;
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
					scrolling = undefined;
					if (wide.matches) return;
					const distance = (row: Element) => Math.abs((row as HTMLElement).offsetLeft - list.scrollLeft);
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
	props: Schema.Struct({ guide: wire<Instructions>(), back: Schema.String }),
	model: Schema.Struct({ ...Position, replay: Schema.Number }),
	message: Action,
	restore: false,
}).make({
	init: ($) => {
		const at = position($.props.guide, Number(new URLSearchParams(globalThis.location?.search).get("step")) || 0);
		return $.set({ at, replay: 0 }).run(RememberStep.make({ at }));
	},
	update: {
		Go: ($, action) => {
			const at = position($.props.guide, action.at);
			return at === $.model.at ? $.model : $.evolve({ at }).run(RememberStep.make({ at }));
		},
		Replay: ($) => ($.props.guide.steps[$.model.at - 1] ? $.evolve({ replay: $.model.replay + 1 }) : $.model),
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
	view: (h, { at, replay }) => {
		const { guide, back } = h.props;
		const { parts, steps } = guide;
		const total = steps.length,
			end = at === total + 1;
		const current = steps[at - 1];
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
					h.div.class("model-tools").children(current?.from && IconButton(h, { label: "Replay", icon: "reload", onPress: Action.Replay() })),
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
							h.p(`${parts.length} ${parts.length === 1 ? "part" : "parts"} · ${total} ${total === 1 ? "step" : "steps"}. Check that every part is printed.`),
							h.p.class("assembly-guide-parts").children(parts.map(({ name }) => h.span.class("assembly-guide-chip placed").children(wordedCheck(name)))),
						]),
						steps.map(({ title, text, parts: indexes, from, warning }, i) =>
							row(
								i + 1,
								title,
								[
									text && h.p(text),
									h.p.class("assembly-guide-parts").children(
										indexes.map((index) => h.span.class("assembly-guide-chip").children(wordedCheck(parts[index]!.name))),
										from && h.span.class("assembly-guide-side").children(Icon(h, "down").style({ rotate: `${ARROW[from]}deg` }), `from the ${from}`),
									),
									warning && h.p.class("warning").children(Icon(h, "alert"), h.span(warning)),
								],
								warning,
							),
						),
						row(total + 1, "Built", [h.p(`All ${parts.length} parts are in place. Check the fit on the printed parts.`)]),
					),
				h.footer.class("assembly-guide-nav steps").children(
					current &&
						h.button
							.class("button")
							.on("click", go(at - 1))
							.children("Back"),
					end && h.button.class("text-button").on("click", go(0)).children("Start over"),
					end
						? h.a.class("button primary").attr("href", back).children("Back to the design")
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
	const page = (designs: readonly Design[], content: View.Content<typeof Message.Type, Scope.Scope> | false, busy = false) => {
		const found = designs.find((d) => d.id === design);
		const guide = found?.instructions?.find((g) => g.id === id);
		const parent = found ? AppRoute.Design({ params: { id: design }, search: { v: guide?.version } }) : AppRoute.Designs();
		return h.main
			.class("page instructions")
			.attrs({ "aria-busy": busy ? "true" : undefined, "aria-label": busy ? "Loading the instructions" : undefined })
			.children(
				PageHeader(h, { back: wayBack(model, designs, parent), of: crumbs.design(found, guide?.version), title: "Assembly instructions" }),
				content ||
					(!busy &&
						(guide
							? Player(h, { key: guide.id, props: { guide, back: AppRoute.print(parent) } })
							: Blank(h, "file", "Instructions missing", "These instructions are gone."))),
			);
	};
	return AsyncResult.match(h.queries.designs, {
		onInitial: () => page([], false, true),
		onFailure: () => page([], Failed(h, "The instructions couldn't be loaded.", Message.ClickedReload())),
		onSuccess: ({ value }) => page(value, false),
	});
});
