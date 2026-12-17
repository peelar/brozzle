// Assembly instructions as one panel: the saved parts in 3D, and the steps as the content beside or under them. A cover
// shows every part first, each step brings its parts in, and the end shows the finished object.
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Mount } from "effect/ui";
import type { Instructions, Side } from "../../src/api.ts";
import { AppRoute, Message, StudioDef, wire } from "./studio.ts";
import { Blank, Failed, ICONS, type IconName, IconLink } from "./ui.ts";

export const instructionsLink = (design: string, id: string) => AppRoute.Instructions.href({ params: { id: design, guide: id } });

/** Which way the arrow beside a part's name turns, from the `down` icon. */
const ARROW: Record<Side, number> = { top: 0, bottom: 180, left: -90, right: 90, front: 180, back: 0 };
const SVG = "http://www.w3.org/2000/svg";

function element<T extends keyof HTMLElementTagNameMap>(tag: T, className = "", text = "") {
	const node = document.createElement(tag);
	node.className = className;
	node.textContent = text;
	return node;
}

function icon(name: IconName) {
	const glyph: { stroke: string; tint?: string; fill?: string } = ICONS[name];
	const svg = document.createElementNS(SVG, "svg");
	svg.setAttribute("class", "icon");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	for (const [className, d] of [["icon-tint", glyph.tint], ["icon-fill", glyph.fill], ["", glyph.stroke]] as const) {
		if (!d) continue;
		const path = document.createElementNS(SVG, "path");
		if (className) path.setAttribute("class", className);
		path.setAttribute("d", d);
		svg.append(path);
	}
	return svg;
}

const chip = (name: string, placed = false) => element("span", placed ? "assembly-guide-chip placed" : "assembly-guide-chip", name);
const within = (target: EventTarget | null, selector: string) => target instanceof Element && !!target.closest(selector);

// Plain DOM, as the assembly view: the step changes often and only this view knows it.
const Player = Mount.make("Instructions", { args: { guide: wire<Instructions>(), back: Schema.String } }, (root: HTMLElement, { guide, back }) =>
	Effect.gen(function* () {
		const controller = new AbortController();
		const { signal } = controller;
		let viewer: import("./steps-viewer.ts").StepsViewer | undefined;
		const total = guide.steps.length;
		/** 0 is the cover, 1 to `total` the steps, `total + 1` the finished object. */
		const last = total + 1;
		const wide = matchMedia("(min-width: 900px)");
		const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

		const frame = element("div", "model-view");
		const canvas = element("canvas");
		canvas.setAttribute("role", "img");
		canvas.tabIndex = 0;
		const count = element("p", "assembly-guide-count");
		const number = element("span", "", "");
		count.append(number, element("span", "", `of ${total}`));
		const sticker = element("span", "sticker assembly-guide-sticker");
		const replay = element("button", "icon-button");
		replay.type = "button";
		replay.setAttribute("aria-label", "Replay");
		replay.title = "Replay";
		replay.append(icon("reload"));
		const tools = element("div", "model-tools");
		tools.append(replay);
		frame.append(canvas, element("p", "model-view-failed", "This browser can’t show 3D."), count, sticker, tools);

		const rail = element("nav", "assembly-guide-rail");
		rail.setAttribute("aria-label", "Steps");
		const segments = guide.steps.map((step, i) => {
			const segment = element("button");
			segment.type = "button";
			segment.setAttribute("aria-label", `Step ${i + 1}: ${step.title}`);
			if (step.warning) segment.dataset.warning = "";
			segment.onclick = () => go(i + 1);
			rail.append(segment);
			return segment;
		});

		const list = element("ol", "assembly-guide-steps");
		const row = (title: string, label: string, body: (Node | false)[], warning?: string) => {
			const item = element("li", "assembly-guide-step");
			const head = element("button", "assembly-guide-head");
			head.type = "button";
			const mark = element("span", "assembly-guide-number stencil", label);
			head.append(mark, element("h2", "", title));
			if (warning) head.append(icon("alert"));
			const inner = element("div");
			inner.append(...body.filter((node): node is Node => !!node));
			const wrap = element("div", "assembly-guide-body");
			wrap.append(inner);
			item.append(head, wrap);
			list.append(item);
			return { item, head, mark };
		};
		const parts = (names: Node[]) => {
			const line = element("p", "assembly-guide-parts");
			line.append(...names);
			return line;
		};
		const rows = [
			row(guide.title, "", [
				element("p", "", `${guide.parts.length} ${guide.parts.length === 1 ? "part" : "parts"} · ${total} ${total === 1 ? "step" : "steps"}. Check that every part is printed.`),
				parts(guide.parts.map(({ name }) => chip(name, true))),
			]),
			...guide.steps.map((step, i) => {
				const side = step.from && element("span", "assembly-guide-side");
				if (side && step.from) {
					const arrow = icon("down");
					arrow.style.rotate = `${ARROW[step.from]}deg`;
					side.append(arrow, `from the ${step.from}`);
				}
				const warning = step.warning ? element("p", "warning") : undefined;
				if (warning && step.warning) warning.append(icon("alert"), element("span", "", step.warning));
				return row(step.title, String(i + 1), [
					!!step.text && element("p", "", step.text),
					parts([...step.parts.map(index => chip(guide.parts[index]!.name)), ...(side ? [side] : [])]),
					warning || false,
				], step.warning);
			}),
			row("Built", "", [element("p", "", `All ${guide.parts.length} parts are in place. Check the fit on the printed parts.`)]),
		];
		rows.forEach(({ head }, i) => (head.onclick = () => go(i)));

		const previous = element("button", "button", "Back");
		const next = element("button", "button primary", "Next");
		const again = element("button", "button", "Start over");
		const done = element("a", "button primary", "Back to the design");
		done.href = back;
		for (const button of [previous, next, again]) button.type = "button";
		const nav = element("footer", "assembly-guide-nav");
		nav.append(previous, again, next, done);
		root.append(frame, rail, list, nav);

		let at = -1;
		/** Where a programmatic scroll goes, so the steps it passes don't take over. */
		let scrolling: number | undefined;
		const go = (position: number, animate = true) => {
			position = Math.max(0, Math.min(position, last));
			if (position === at) return;
			at = position;
			const step = position >= 1 && position <= total ? guide.steps[position - 1]! : undefined;
			root.dataset.at = position === 0 ? "cover" : position === last ? "end" : "step";
			number.textContent = step ? String(position) : "";
			count.hidden = !step;
			sticker.hidden = !(step?.warning || position === last);
			sticker.textContent = position === last ? "Built" : "Check fit";
			sticker.dataset.state = position === last ? "completed" : "failed";
			replay.hidden = !step?.from;
			rows.forEach(({ item, mark }, i) => {
				if (i === position) item.setAttribute("aria-current", "step");
				else item.removeAttribute("aria-current");
				item.toggleAttribute("data-done", i > 0 && i < position && i <= total);
				if (i > 0 && i <= total) mark.replaceChildren(i < position ? icon("check") : String(i));
			});
			segments.forEach((segment, i) => {
				segment.dataset.state = i + 1 < position ? "done" : i + 1 === position ? "current" : "next";
			});
			previous.hidden = position === 0 || position === last;
			next.hidden = position === last;
			again.hidden = done.hidden = position !== last;
			next.textContent = position === 0 ? "Start" : position === total ? "Finish" : "Next";
			canvas.setAttribute("aria-label", step ? `${guide.title}, step ${position}: ${step.title}` : guide.title);
			const url = new URL(location.href);
			if (position) url.searchParams.set("step", String(position));
			else url.searchParams.delete("step");
			history.replaceState(history.state, "", url);
			const { item } = rows[position]!;
			if (wide.matches) item.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" });
			else if (Math.abs(list.scrollLeft - item.offsetLeft) > 2) {
				scrolling = position;
				list.scrollTo({ left: item.offsetLeft, behavior: still() ? "auto" : "smooth" });
			}
			if (!viewer) return;
			if (step) viewer.show(position - 1, animate);
			else {
				viewer.show(total, false);
				if (position === last) viewer.fit();
			}
		};
		previous.onclick = () => go(at - 1);
		next.onclick = () => go(at + 1);
		again.onclick = () => go(0);
		replay.onclick = () => {
			if (at >= 1 && at <= total) viewer?.show(at - 1, true);
		};
		canvas.ondblclick = () => viewer?.fit();
		document.addEventListener("keydown", (event) => {
			if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || within(event.target, "input, textarea, select, [contenteditable]")) return;
			// Space already presses a focused button.
			if (event.key === " " && within(event.target, "button, a")) return;
			const to = { ArrowRight: at + 1, " ": at + 1, ArrowLeft: at - 1, Home: 0, End: total }[event.key];
			if (to !== undefined) {
				event.preventDefault();
				go(to);
			} else if (event.key === "r" || event.key === "R") replay.click();
		}, { signal });

		// A swipe on the caption strip of a phone chooses the step it stops on.
		const observer = new IntersectionObserver((entries) => {
			if (wide.matches) return;
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				const position = rows.findIndex(({ item }) => item === entry.target);
				if (scrolling !== undefined && position !== scrolling) continue;
				scrolling = undefined;
				go(position);
			}
		}, { root: list, threshold: 0.6 });
		for (const { item } of rows) observer.observe(item);
		// A person who grabs the strip while it slides takes over, and where any scroll ends is the step, even one the slide skipped.
		for (const type of ["pointerdown", "touchstart", "wheel"]) list.addEventListener(type, () => (scrolling = undefined), { passive: true, signal });
		list.addEventListener("scrollend", () => {
			scrolling = undefined;
			if (wide.matches) return;
			const nearest = rows.reduce((best, { item }, i) => Math.abs(item.offsetLeft - list.scrollLeft) < Math.abs(rows[best]!.item.offsetLeft - list.scrollLeft) ? i : best, 0);
			go(nearest);
		}, { signal });
		yield* Effect.addFinalizer(() => Effect.sync(() => {
			controller.abort();
			observer.disconnect();
			viewer?.close();
		}));

		go(Number(new URL(location.href).searchParams.get("step")) || 0, false);

		yield* Effect.tryPromise(async () => {
			const [{ createStepsViewer }, ...stls] = await Promise.all([
				import("./steps-viewer.ts"),
				...guide.parts.map(async (_, i) => {
					const response = await fetch(`/api/instructions/${guide.id}/${i}.stl`, { signal });
					if (!response.ok) throw new Error();
					return new Uint8Array(await response.arrayBuffer());
				}),
			]);
			if (signal.aborted) return;
			viewer = createStepsViewer(canvas, guide, stls as Uint8Array[]);
			const step = at >= 1 && at <= total;
			viewer.show(step ? at - 1 : total, step);
		}).pipe(Effect.catch(() => Effect.sync(() => void (frame.dataset.failed = ""))));
		return yield* Effect.never;
	}),
);

export const instructionsView = StudioDef.fragment((h, design: string, id: string) =>
	AsyncResult.match(h.queries.designs, {
		onInitial: () => h.main.class("page").attrs({ "aria-busy": "true", "aria-label": "Loading the instructions" }),
		onFailure: () => h.main.class("page").children(Failed(h, "The instructions couldn't be loaded.", Message.ClickedReload())),
		onSuccess: ({ value }) => {
			const found = value.find(d => d.id === design);
			const guide = found?.instructions?.find(g => g.id === id);
			const back = AppRoute.Design.href({ params: { id: design }, search: guide ? { v: guide.version } : {} });
			return h.main.class("page instructions").children(
				h.header.class("bar").children(
					IconLink(h, { icon: "back", label: found?.name ?? "Design", href: back }),
					h.h1.attr("title", guide?.title ?? "").children(guide?.title ?? "Instructions"),
					guide && h.span.class("design-version").children(`v${guide.version}`),
				),
				guide
					? h.section.key(guide.id).class("assembly-guide").attr("aria-label", "Assembly instructions").onMount(Player({ guide, back }))
					: Blank(h, "Instructions missing", "These instructions are gone.", [h.a.class("button").attr("href", back).children("Back to the design")]),
			);
		},
	}),
);
