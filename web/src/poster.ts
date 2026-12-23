// What is on the bench, on the home page: the print or design that matters most as a poster, and a few more as rows.
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { AsyncResult } from "effect/reactivity";
import type { Board, BoardItem, Chat, Design, PlateArea } from "../../src/api.ts";
import { fileNameOf, printSubject, type Subject, subjectOf } from "../../src/design-name.ts";
import { areasOf } from "../../src/plates.ts";
import { awaiting } from "./chats.ts";
import type { Shape, View } from "./ink-viewer.ts";
import { printPicture } from "./printing.ts";
import { AppRoute, FRESH, Message, needsBoard, StudioDef, type StudioModel, wire } from "./studio.ts";
import { duration, Icon, type IconName } from "./ui.ts";
import { versionOf } from "./versions.ts";

/** The part to draw. `plates` are those of a whole design with several, which are shown close together. */
type Part = { stl: string; plates: PlateArea[]; color: string | null };

const TURN = 0.35;
const BUILD_MS = 1100;
/** A larger model isn't worth its download and memory for a picture on the home page. */
const LARGEST = 24 * 1024 * 1024;
/** The parts drawn this visit, so that coming home shows them at once, without the model or WebGL. */
const stills = new Map<string, ImageBitmap>();
const MOST_STILLS = 6;

/** Draws a part from then on, until `signal` ends it. */
async function open({ stl, ...part }: Part, signal: AbortSignal): Promise<(view: View) => Promise<ImageBitmap>> {
	const response = await fetch(stl, { signal });
	if (!response.ok || Number(response.headers.get("content-length")) > LARGEST) {
		await response.body?.cancel();
		throw new Error("No shape to draw");
	}
	const shape: Shape = { stl: new Uint8Array(await response.arrayBuffer()), ...part };
	// The length isn't always known before the download.
	if (shape.stl.length > LARGEST) throw new Error("Too large to draw");
	signal.throwIfAborted();
	const worker = new Worker(new URL("./ink.worker.ts", import.meta.url), { type: "module" });
	signal.addEventListener("abort", () => worker.terminate());
	const ask = <Answer>(message: Shape | View) =>
		new Promise<Answer>((resolve, reject) => {
			worker.onmessage = ({ data }) => resolve(data);
			worker.onerror = reject;
			worker.postMessage(message);
		});
	if (await ask<boolean>(shape).catch(() => false)) return (view) => ask<ImageBitmap>(view);
	worker.terminate();
	// Not every browser has WebGL in a worker. Starting it here holds up the page, so not for somebody who is only passing through.
	const [{ createInkViewer }] = await Promise.all([import("./ink-viewer.ts"), new Promise((resolve) => setTimeout(resolve, 1_000))]);
	signal.throwIfAborted();
	const viewer = createInkViewer(shape);
	signal.addEventListener("abort", () => viewer.close());
	return (view) => Promise.resolve(viewer.draw(view));
}

/** Builds the part up the first time, and shows it at once after that. Dragging turns it, and a tap still opens it. */
const DrawPart = Mount.make("DrawPart", { args: { part: wire<Part>() } }, (stage: HTMLElement, { part }) =>
	Effect.gen(function* () {
		const canvas = stage.querySelector("canvas")!;
		const flat = canvas.getContext("2d")!;
		const key = JSON.stringify(part);
		const gone = new AbortController();
		let [turn, printed] = [TURN, 1];
		const show = (picture: ImageBitmap) => {
			flat.clearRect(0, 0, canvas.width, canvas.height);
			flat.drawImage(picture, 0, 0);
		};
		const fail = () => {
			if (!gone.signal.aborted) stage.dataset.failed = "";
		};

		let opening: ReturnType<typeof open> | undefined;
		let last: Promise<unknown> = Promise.resolve();
		/** Pictures are drawn in turn, since a drag may ask for one while the part is being built up. */
		const picture = (view: View) => {
			const next = last.then(async () => (await (opening ??= open(part, gone.signal)))(view));
			last = next.catch(() => undefined);
			return next;
		};
		/** A fast drag skips views instead of queueing them. */
		let [isDrawing, isStale] = [false, false];
		const draw = async () => {
			isStale = true;
			if (isDrawing) return;
			isDrawing = true;
			while (isStale && !gone.signal.aborted) {
				isStale = false;
				const next = await picture({ printed, turn });
				show(next);
				next.close();
			}
			isDrawing = false;
		};
		const build = async () => {
			const still = await picture({ printed: 1, turn: TURN });
			stills.set(key, still);
			if (stills.size > MOST_STILLS) {
				const [oldest] = stills.keys();
				stills.get(oldest!)?.close();
				stills.delete(oldest!);
			}
			if (matchMedia("(prefers-reduced-motion: reduce)").matches) show(still);
			else
				for (let start = performance.now(), t = 0; t < 1 && !gone.signal.aborted;) {
					t = Math.min(1, (performance.now() - start) / BUILD_MS);
					printed = Math.max(0.02, 1 - (1 - t) ** 3);
					await draw();
					await new Promise(requestAnimationFrame);
				}
			stage.dataset.drawn = "";
		};

		let from: number | null = null;
		let moved = 0;
		const down = ({ clientX }: PointerEvent) => {
			from = clientX;
			moved = 0;
		};
		const move = ({ clientX, pointerId }: PointerEvent) => {
			if (from === null || "failed" in stage.dataset) return;
			moved += Math.abs(clientX - from);
			// It turns only once the pointer has clearly moved.
			if (moved >= 6) {
				if (!stage.hasPointerCapture(pointerId)) stage.setPointerCapture(pointerId);
				turn += (clientX - from) / 110;
				void draw().catch(fail);
			}
			from = clientX;
		};
		const up = () => (from = null);
		const click = (event: MouseEvent) => {
			if (moved >= 6) {
				event.preventDefault();
				event.stopPropagation();
			}
			moved = 0;
		};
		yield* Effect.acquireRelease(
			Effect.sync(() => {
				stage.addEventListener("pointerdown", down);
				stage.addEventListener("pointermove", move);
				stage.addEventListener("pointerup", up);
				stage.addEventListener("pointercancel", up);
				stage.addEventListener("click", click, true);
				// The browser would drag the link instead.
				stage.addEventListener("dragstart", (event) => event.preventDefault());
			}),
			() => Effect.sync(() => gone.abort()),
		);

		const known = stills.get(key);
		if (known) {
			show(known);
			stage.dataset.drawn = "";
		} else void build().catch(fail);
		return yield* Effect.never;
	}).pipe(Effect.scoped, Effect.as(Component.noop)),
);

/** The landing page's yellow plate with its grid, seen from the same side as the part. */
const at = (u: number, v: number) => `${(300 + 136 * (u - v)).toFixed(1)} ${(351 + 60 * (u + v)).toFixed(1)}`;
const GRID = Array.from({ length: 19 }, (_, n) => (n - 9) / 10)
	.map((line) => `M${at(-1, line)}L${at(1, line)}M${at(line, -1)}L${at(line, 1)}`)
	.join("");

const stage = <M>(h: Html.H<M>, part: Part | undefined, picture: string | null) => {
	const place = h.div.key(JSON.stringify(part ?? picture)).class("poster-part");
	return (part ? place.onMount(DrawPart({ part })) : place.attr("data-failed", "")).children(
		h.svg
			.attrs({ viewBox: "0 0 600 520", "aria-hidden": "true" })
			.children(
				h.path.class("poster-plate-edge").attr("d", "M300 239L572 359L300 479L28 359Z"),
				h.path.class("poster-plate").attr("d", "M300 231L572 351L300 471L28 351Z"),
				h.path.class("poster-grid").attr("d", GRID),
			),
		part && h.canvas.attrs({ width: "1200", height: "1040", "aria-hidden": "true" }),
		// Without the model or WebGL, the saved picture stands in.
		picture && h.img.attrs({ src: picture, alt: "", loading: "lazy", draggable: "false" }),
	);
};

type Thing = {
	key: string;
	name: string;
	href: string;
	status: string;
	/** More to know about the first one. */
	detail?: string | null | undefined;
	icon: IconName;
	kind: "alert" | "printing" | "done" | "waiting" | "rest";
	/** Percent, of a print that is on the printer. */
	progress?: number | null;
	/** Its page is the list of prints that run. */
	isRunning?: boolean;
	part?: Part | undefined;
	picture?: string | null | undefined;
};

/** The design's own shape. For one plate of it only that plate, and nothing for a strip that tests a fit. */
function partOf({ design: ref, isStrip }: Subject, designs: readonly Design[], color: string | null | undefined): Part | undefined {
	const design = !isStrip && ref && designs.find(({ id }) => id === ref.id);
	if (!design) return undefined;
	const version = versionOf(design, ref.version);
	if (ref.plate === undefined) return { stl: version.stl, plates: areasOf(version.plates), color: color ?? null };
	const plate = version.plates?.find(({ number }) => number === ref.plate);
	return plate && { stl: plate.stl, plates: [], color: color ?? null };
}
/** As its owner named it, without the version: the poster is about the thing. */
function nameOf({ design: ref, name, plate, isStrip }: Subject, designs: readonly Design[]) {
	const design = !isStrip && ref && designs.find(({ id }) => id === ref.id);
	return design ? [design.name, plate].filter(Boolean).join(" · ") : name;
}

/** The most pressing first. */
function thingsOf(model: StudioModel, board: Board | null, designs: readonly Design[]): Thing[] {
	const things: Thing[] = [];
	/** The designs that are there already. */
	const used = new Set<string | undefined>();
	const add = (thing: Thing, design?: string) => {
		used.add(design);
		things.push(thing);
	};
	const itemThing = (item: BoardItem) => {
		const subject = subjectOf(item.title, item.design, designs);
		const isOwnFile = subject.design && item.title === `${fileNameOf(subject.design)}.gcode.3mf`;
		return {
			subject,
			thing: {
				key: item.id,
				name: isOwnFile || subject.isStrip ? nameOf(subject, designs) : item.title,
				part: partOf(subject, designs, item.color),
				picture: printPicture(item, designs),
			},
		};
	};

	const prints = AppRoute.Prints.href();
	const alerts = model.alerts.filter(({ state }) => state === "open");
	const printing = board?.printing ?? [];
	const alertOf = (item: BoardItem) => alerts.find(({ printer, job }) => printer === item.printer && job === item.title);
	const seen = new Set(printing.map((item) => alertOf(item)?.id));
	for (const { id, job, why } of alerts)
		if (!seen.has(id)) add({ key: id, name: job, href: prints, status: "Check print", detail: why, icon: "alert", kind: "alert", isRunning: true });
	const urgency = (item: BoardItem) => (alertOf(item) ? 2 : item.halted ? 1 : 0);
	for (const item of printing.toSorted((a, b) => urgency(b) - urgency(a))) {
		const { subject, thing } = itemThing(item);
		const alert = alertOf(item);
		const state = item.halted === "error" ? "Error" : item.halted ? "Paused" : "Printing";
		const left = !item.halted && item.minutes !== null ? `${duration(item.minutes)} left` : null;
		add(
			{
				...thing,
				href: prints,
				status: alert ? "Check print" : item.progress === null ? state : `${state} at ${item.progress}%`,
				detail: alert?.why ?? item.note ?? left,
				icon: alert || item.halted === "error" ? "alert" : item.halted ? "pause" : "prints",
				kind: alert || item.halted ? "alert" : "printing",
				progress: item.progress,
				isRunning: true,
			},
			subject.design?.id,
		);
	}

	// The last print that ended, until its owner says how it turned out.
	const last = board?.done[0];
	const outcome = last?.record?.outcome ?? Object.values(model.prints).find(({ queueItemId }) => last?.id === `queue-${queueItemId}`)?.finished?.outcome;
	if (last && !outcome && (last.state === "completed" || last.state === "failed") && Date.now() - Date.parse(last.at) < FRESH) {
		const { subject, thing } = itemThing(last);
		const hasFailed = last.state === "failed";
		const ended: Thing = {
			...thing,
			href: AppRoute.PrintRecord.href({ params: { id: last.id } }),
			status: hasFailed ? "Failed" : "Come and get it.",
			icon: hasFailed ? "alert" : "check",
			kind: hasFailed ? "alert" : "done",
		};
		used.add(subject.design?.id);
		// It needs a hand at the printer, before a print that goes well.
		if (hasFailed) things.splice(things.filter(({ kind }) => kind === "alert").length, 0, ended);
		else things.push(ended);
	}

	const waiting = awaiting(model);
	for (const print of waiting) {
		const subject = printSubject(print, designs);
		const planned = board?.planned.find(({ id }) => id === `queue-${print.queueItemId}`);
		add(
			{
				key: print.job,
				name: nameOf(subject, designs),
				href: print.agent ? `/prints/${print.review}` : AppRoute.Chat.href({ params: { id: print.chat } }),
				status: "needs your OK",
				icon: "prints",
				kind: "waiting",
				part: partOf(subject, designs, planned?.color),
				picture: subject.picture,
			},
			subject.design?.id,
		);
	}

	const chats = (model.chats ?? []).filter(({ id, archived }) => !archived && !waiting.some(({ chat }) => chat === id));
	const chatThing = (chat: Chat): Thing => {
		// Designs come newest first. One that is there already isn't drawn again.
		const design = designs.find((design) => versionOf(design).chat === chat.id);
		const isNew = design && !used.has(design.id);
		used.add(design?.id);
		return {
			key: `chat-${chat.id}`,
			name: chat.title,
			href: AppRoute.Chat.href({ params: { id: chat.id } }),
			status: chat.busy ? "On it" : "Left off here",
			icon: chat.busy ? "chat" : "clock",
			kind: "rest",
			...(isNew && drawingOf(design)),
		};
	};
	things.push(...chats.filter(({ busy }) => busy).map(chatThing));

	// What to return to this week, the latest first, and only one next to anything else. A chat stands for the design it made.
	const week = Date.now() - 7 * 86_400_000;
	const recent = chats.find(({ id, busy, at }) => !busy && at >= week && !designs.some((design) => used.has(design.id) && versionOf(design).chat === id));
	const leftOff = recent && chatThing(recent);
	const latest = designs.find(({ id }) => !used.has(id));
	const madeAt = latest ? Date.parse(latest.versions[0]!.createdAt) : 0;
	const ready: Thing | undefined =
		latest && madeAt >= week
			? {
					key: `design-${latest.id}`,
					name: latest.name,
					href: AppRoute.Design.href({ params: { id: latest.id }, search: { v: versionOf(latest).number } }),
					status: "Design ready",
					icon: "designs",
					kind: "rest",
					...drawingOf(latest),
				}
			: undefined;
	const both = (recent && madeAt > recent.at ? [ready, leftOff] : [leftOff, ready]).filter((thing) => thing !== undefined);
	things.push(...both.slice(0, things.length ? 1 : 2));
	return things;
}
const drawingOf = (design: Design): Pick<Thing, "part" | "picture"> => {
	const version = versionOf(design);
	return { part: { stl: version.stl, plates: areasOf(version.plates), color: null }, picture: version.pictures[0] };
};

/** Nothing when the bench is empty. */
export const poster = StudioDef.fragment((h, model: StudioModel, designs: readonly Design[]) => {
	// A poster of one thing shouldn't turn into another when the prints arrive a moment later.
	if (AsyncResult.isInitial(h.queries.designs) || (needsBoard(model) && AsyncResult.isInitial(h.queries.board)))
		return h.div.class("welcome").attrs({ "aria-busy": "true", "aria-label": "Loading the bench" });
	const things = thingsOf(
		model,
		AsyncResult.getOrElse(h.queries.board, () => null),
		designs,
	);
	const [first] = things;
	if (!first) return undefined;
	// A print always comes first, drawn or not. A chat needs a design to make a poster.
	const lead = first.kind === "rest" ? things.find(({ part }) => part) : first;
	// The pink bar has the first print that waits.
	const barred = things.find(({ kind }) => kind === "waiting");
	const rows = things.filter((thing) => thing !== lead && thing !== barred).slice(0, lead ? 2 : 3);
	const link = (thing: Thing) =>
		h.a
			.key(thing.key)
			.attrs({ href: thing.href, title: thing.name, "data-kind": thing.kind })
			.on("click", () => (thing.isRunning ? Message.ToggledColumn({ column: "printing" }) : undefined));
	const status = (thing: Thing) => h.span.class("poster-state").children(thing.status);
	const mark = h.h2.class("poster-mark").attr("id", "bench-title").children("On the bench");
	const progress = lead?.progress;
	return h.section
		.class("welcome poster")
		.attr("aria-labelledby", "bench-title")
		.children(
			lead
				? link(lead)
						.class("poster-lead")
						.children(
							(lead.part || lead.picture) && stage(h, lead.part, lead.picture ?? null),
							h.div.class("poster-words").children(
								mark,
								h.strong
									.class("poster-name")
									.attr("data-long", lead.name.length > 22 ? "" : undefined)
									.children(lead.name),
								h.p.class("poster-status").children(status(lead), lead.detail && h.span(lead.detail)),
								progress !== undefined &&
									progress !== null &&
									h.div
										.class("nozzle-line")
										.attrs({ style: `--done: ${progress}%`, "aria-hidden": "true" })
										.children(
											h.span,
											h.svg
												.attr("viewBox", "-34 -73 68 73")
												.children(h.path.class("nozzle-tip").attr("d", "M-20-31H20L8-2H-8Z"), h.path.class("nozzle-block").attr("d", "M-31-70H31V-31H-31Z")),
										),
							),
						)
				: mark,
			rows.length > 0 &&
				h.div
					.class("poster-rows")
					.children(rows.map((thing) => link(thing).class("poster-row").children(Icon(h, thing.icon), h.strong(thing.name), status(thing), Icon(h, "next")))),
		);
});
