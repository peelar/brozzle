import { Effect, Queue, Schema, Stream } from "effect";
import { Component, Mount, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { joinStls } from "../../src/bodies.ts";
import type { Draft, Paint, Parameter, PlateArea } from "../../src/api.ts";
import { paintOf } from "../../src/colors.ts";
import { cadWords } from "../../src/design-name.ts";
import { areasOf, together } from "../../src/plates.ts";
import type { Parts } from "./parts-view.ts";
import { loadReferences } from "./reference-import.ts";
import { date, Icon, IconButton } from "./ui.ts";
import type { Viewer } from "./viewer.ts";

/** A picture of a model, from the same side every time, so that versions can be compared. Nothing without WebGL. */
export async function pictureOf(stl: Uint8Array, paint?: readonly Paint[]): Promise<Blob | null> {
	const { createViewer } = await import("./viewer.ts");
	const canvas = document.createElement("canvas");
	canvas.className = "picture-canvas";
	document.body.append(canvas);
	try {
		const viewer = createViewer(canvas);
		try {
			viewer.show(stl, true, undefined, undefined, undefined, paint);
			return await viewer.snapshot();
		} finally {
			viewer.close();
		}
	} catch {
		return null;
	} finally {
		canvas.remove();
	}
}

const shown = new WeakMap<HTMLCanvasElement, { snapshot(): Promise<Blob | null> }>();
/** What a model view shows now, from where the person turned it. Null before it shows anything. */
export const snapshotOf = (canvas: HTMLCanvasElement) =>
	canvas.dataset.triangles && !canvas.hasAttribute("data-failed") ? (shown.get(canvas)?.snapshot() ?? null) : null;

export const PreviewFailure = Schema.Struct({ stl: Schema.NullOr(Schema.String), reason: Schema.Literals(["viewer", "webgl2", "download", "parse"]) });
type PreviewFailure = typeof PreviewFailure.Type;
const failureLabel = { viewer: "Viewer download", webgl2: "WebGL2 startup", download: "STL download", parse: "STL parsing" };
const previewFailureKey = "brozzle.last-preview-failure";
export function lastPreviewFailure() {
	try {
		return localStorage.getItem(previewFailureKey);
	} catch {
		return null;
	}
}

/** How long each shape of a design that grows stays, and the most that all of them take. */
const STEP_MS = 450;
const ALL_STEPS_MS = 6_000;
/** What was played already, so that a design doesn't grow again when its page is opened. */
const played = new Set<string>();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const load = async (url: string, signal: AbortSignal, fresh = false) => {
	const response = await fetch(url, { signal, cache: fresh ? "reload" : "default" });
	return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
};

type Bought = NonNullable<Parameters<Viewer["show"]>[4]>;
/** `view` names the model: the camera stays while it is the same. An empty `stl` shows nothing yet. `steps` are the shapes on the way to `stl`, which is the last of them. `plates` lie close together. */
const ShowModel = Mount.makeStream(
	"ShowModel",
	{
		args: {
			stl: Schema.String,
			view: Schema.String,
			fresh: Schema.Boolean,
			steps: Schema.optional(Schema.Array(Schema.String)),
			point: Schema.optional(Schema.Array(Schema.Number)),
			plates: Schema.optional(Schema.Any as Schema.Codec<readonly PlateArea[]>),
			parts: Schema.optional(Schema.Any as Schema.Codec<Parts>),
			paint: Schema.optional(Schema.Any as Schema.Codec<readonly Paint[]>),
		},
	},
	(canvas: HTMLCanvasElement, _, changes) =>
		Stream.callback<PreviewFailure>((queue) => {
			const fail = (stl: PreviewFailure["stl"], reason: PreviewFailure["reason"]) => {
				canvas.dataset.failed = "";
				// Keep only the latest stage and time on this browser, with no file, address or exception text.
				try {
					localStorage.setItem(previewFailureKey, `${failureLabel[reason]} · ${date(Date.now())}`);
				} catch {
					// Storage can be blocked. The preview still has a fallback.
				}
				Queue.offerUnsafe(queue, { stl, reason });
			};
			return Effect.gen(function* () {
				// Three.js is large, and most visits don't need it.
				const { createViewer } = yield* Effect.tryPromise({ try: () => import("./viewer.ts"), catch: () => "viewer" as const });
				const viewer = yield* Effect.acquireRelease(Effect.try({ try: () => createViewer(canvas), catch: () => "webgl2" as const }), (viewer) =>
					Effect.sync(() => viewer.close()),
				);
				canvas.ondblclick = () => viewer.fit();
				shown.set(canvas, viewer);
				let last: string | undefined;
				/** The model and the parts that show, to pull them apart without loading it again. */
				let taken: string | undefined;
				/** Changes that came while another one was playing. */
				let waiting = 0;
				const grow = async (
					shapes: readonly Uint8Array[],
					isNew: boolean,
					signal: AbortSignal,
					parts: Parts | undefined,
					bought: Bought,
					paint: readonly Paint[] | undefined,
				) => {
					const final = shapes.at(-1);
					if (!final || signal.aborted) return false;
					viewer.makeRoom(final, isNew);
					for (const [i, shape] of shapes.entries()) {
						if (signal.aborted) return true;
						viewer.show(shape, false, undefined, i === shapes.length - 1 ? parts : undefined, bought, paint);
						canvas.dataset.step = String(i + 1);
						if (i < shapes.length - 1) await wait(waiting > 0 ? 80 : Math.min(STEP_MS, ALL_STEPS_MS / shapes.length));
					}
					return true;
				};
				const arriving = changes.pipe(
					Stream.tap(() =>
						Effect.sync(() => {
							waiting++;
						}),
					),
					Stream.buffer({ capacity: "unbounded" }),
				);
				yield* Stream.runForEach(arriving, ({ stl, view, point, steps, fresh, plates = [], parts, paint }) => {
					const close = (shape: Uint8Array) =>
						together(
							shape,
							plates.map(({ area }) => area),
						);
					/** The bought parts beside what `moved` brought closer. None of them is in the model. */
					const collect = async (moved: ReturnType<typeof together>["moved"], signal: AbortSignal): Promise<Bought> => {
						const all = parts?.bought ?? [];
						const meshes = await loadReferences(
							all.flatMap((body) => (typeof body === "string" ? [] : body)),
							signal,
						);
						return Promise.all(
							all.map(async (body) => {
								if (typeof body === "string") return (await load(body, signal, fresh)) ?? Promise.reject(new Error());
								return body.map((shape) => {
									const middle = [shape.x + shape.width / 2, shape.y + shape.depth / 2];
									const to = moved(middle);
									return { shape: { ...shape, x: shape.x + to[0]! - middle[0]!, y: shape.y + to[1]! - middle[1]! }, mesh: meshes.get(shape.mesh ?? "") };
								});
							}),
						);
					};
					let reason: PreviewFailure["reason"] = "download";
					return Effect.tryPromise(async (signal) => {
						waiting--;
						// Nothing to show yet.
						if (!stl) return;
						const source = JSON.stringify({ ...parts, stl, isApart: undefined });
						if (parts && taken === source && !fresh) return viewer.setApart(parts.isApart);
						taken = undefined;
						const isNew = view !== last;
						const isPlayed = played.has(stl);
						played.add(stl);
						if (steps?.length && !isPlayed && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
							const shapes = (await Promise.all(steps.map((url) => load(url, signal)))).filter((shape) => shape !== undefined);
							const closed = shapes.map(close);
							const bought = await collect(closed.at(-1)?.moved ?? ((point) => point), signal);
							reason = "parse";
							if (
								await grow(
									closed.map(({ stl }) => stl),
									isNew,
									signal,
									parts,
									bought,
									paint,
								)
							) {
								delete canvas.dataset.failed;
								last = view;
								if (parts) taken = source;
								return;
							}
							reason = "download";
						}
						// Without one of them, the model as it was saved, whose parts are the same.
						const files = parts?.files && (await Promise.all(parts.files.map((url) => load(url, signal, fresh))));
						const placed = files?.every((file) => file !== undefined) ? joinStls(files) : undefined;
						const loaded = placed ?? (await load(stl, signal, fresh));
						// The design changed again before this one loaded, and the next one is on its way.
						if (!loaded && (waiting > 0 || steps)) return;
						if (!loaded) {
							fail(stl, "download");
							return;
						}
						const { stl: model, moved } = placed ? { stl: placed, moved: (point: readonly number[]) => point } : close(loaded);
						// Where the instructions put them means nothing beside a model that is laid out for printing.
						if (files && !placed && parts!.bought) throw new Error();
						const bought = await collect(moved, signal);
						reason = "parse";
						if (steps && !isNew) viewer.makeRoom(model, false);
						// A body that was turned has another mesh, so its triangles are counted again.
						viewer.show(
							model,
							isNew,
							point && moved(point),
							parts && (placed ? { ...parts, triangles: files!.map((file) => (file!.length - 84) / 50) } : { ...parts, standing: [] }),
							bought,
							paint,
						);
						if (parts) taken = source;
						delete canvas.dataset.failed;
						last = view;
					}).pipe(Effect.catch(() => Effect.sync(() => fail(stl, reason))));
				});
			}).pipe(Effect.catch((reason) => Effect.sync(() => fail(null, reason))));
		}),
);

const CHANGE = { new: "New", changed: "Changed", moved: "Moved" };
/** A bought part may be called the same as a printed one, or as another bought one. */
const keyOf = ({ name, bodies, bought }: Parts["groups"][number]) => (bought ? `bought ${bodies[0]} ${name}` : name);
/** The colors of a part's bodies, from the bottom up as they stand. */
const swatch = ({ colors, bands, standing }: Parts, bodies: readonly number[]) => {
	const layers = (body: number) => {
		const own = bands?.[body]?.map(({ color }) => color) ?? [colors[body]!];
		return standing?.[body]?.up?.[2] === -1 ? own.toReversed() : own;
	};
	const all = [...new Set(bodies.flatMap(layers))];
	return all.length > 1
		? `linear-gradient(to top, ${all.map((color, i) => `${color} ${(i * 100) / all.length}% ${((i + 1) * 100) / all.length}%`).join(", ")})`
		: all[0]!;
};
/** The name of each part with its line. The viewer puts them where the parts are, and hides them until then. */
const PartLabels = <M>(h: Html.H<M>, parts: Parts) =>
	h.div
		.key("labels")
		.class("part-labels")
		.children(
			h.svg.attr("aria-hidden", "true").children(parts.groups.map((group) => h.g.key(keyOf(group)).children(h.path, h.circle.attr("r", "3")))),
			parts.groups.map((group) => {
				const { name, bodies, change, bought } = group;
				return h.div
					.key(keyOf(group))
					.class("part-label")
					.children(
						h.strong.children(
							h.span
								.class("part-color")
								.attrs({ ...(bought ? { "data-bought": "" } : { style: `background: ${swatch(parts, bodies)}` }), "aria-hidden": "true" }),
							h.span.class("part-name").children(bodies.length > 1 ? `${bodies.length} × ${name}` : name),
						),
						change && h.span.class("part-change").children(CHANGE[change]),
						bought?.isUnsure && h.span.class("part-change").attr("data-unsure", "").children("Check size"),
					);
			}),
		);

export const ModelView = <M, C extends View.Children<M>>(
	h: Html.H<M>,
	{
		stl,
		view,
		label,
		busy = false,
		point,
		steps,
		plates,
		parts,
		paint,
		isInline = false,
		fresh = false,
		onFailed,
	}: {
		point?: readonly number[];
		stl: string | null;
		view: string;
		label: string;
		busy?: boolean;
		/** Set for a design that is being made, also when it is empty: the camera then makes room as it grows. */
		steps?: readonly string[];
		/** The plates of a whole design with several, which are then shown close together. */
		plates?: readonly PlateArea[] | undefined;
		/** What it is made of, to show each part in its own colour with its name. */
		parts?: Parts | undefined;
		/** Its colors. */
		paint?: readonly Paint[] | undefined;
		/** Among text that scrolls: a swipe up or down, and the wheel, scroll the page past it. */
		isInline?: boolean;
		fresh?: boolean;
		onFailed?: (failure: PreviewFailure) => M;
	},
	tools: C,
) =>
	h.div
		.class("model-view")
		.attrs({ "aria-busy": busy ? "true" : undefined, "data-inline": isInline ? "" : undefined })
		.children(
			stl !== null &&
				h.canvas.attrs({ role: "img", "aria-label": label, tabindex: "0" }).onMount(
					ShowModel({
						stl,
						view,
						fresh,
						...(point && { point }),
						...(steps && { steps }),
						...(plates && { plates: areasOf(plates) }),
						...(parts && { parts }),
						...(paint && { paint }),
					}).pipe(Mount.map((failure) => (onFailed ? onFailed(failure) : Component.noop))),
				),
			parts && PartLabels(h, parts),
			!onFailed && h.p.class("model-view-failed").children("3D preview unavailable."),
			busy && h.span.class("spinner").attrs({ role: "status", "aria-label": "Building the shape" }),
			h.div.class("model-tools").children(tools),
		);

export const liveModel = (chat: string, { revision, steps = 0, base, name, plates, parts }: Draft) => {
	const url = (file: string) => `api/draft/${chat}/${revision}/${file}`;
	return {
		stl: url("model.stl"),
		steps: Array.from({ length: steps }, (_, i) => url(`step-${i + 1}.stl`)),
		view: `${chat}/${base?.id ?? name}`,
		label: name,
		plates,
		paint: paintOf(parts),
	};
};

const FieldMessage = UiSchema.TaggedEnum({ Typed: { text: Schema.String }, Left: {}, Submitted: {}, Stepped: { by: Schema.Number }, Replaced: {} });
const FieldEvents = UiSchema.TaggedEnum({ Changed: { expression: Schema.String } });

const SIMPLE = /^\s*(-?\d+(?:\.\d+)?)\s*([a-z°]*)\s*$/i;

/** One dimension. A plain number can be stepped; anything else is an expression, such as `2 * wall`. */
const ParameterField = Html.component({
	name: "ParameterField",
	props: Schema.Struct({ parameter: Schema.Any as Schema.Codec<Parameter>, disabled: Schema.Boolean }),
	model: Schema.Struct({ text: Schema.NullOr(Schema.String) }),
	message: FieldMessage,
	events: FieldEvents,
	restore: false,
}).make({
	init: () => ({ text: null }),
	onPropsChange: (props, previous) => (props.parameter.expression === previous.parameter.expression ? undefined : FieldMessage.Replaced()),
	update: {
		Replaced: ($) => $.evolve({ text: null }),
		Typed: ($, { text }) => $.evolve({ text }),
		Left: ($) => {
			const { text } = $.model;
			const next = text?.trim();
			if (text === null || !next || next === shownValue($.props.parameter)) return $.evolve({ text: null });
			return $.emit(FieldEvents.Changed({ expression: withUnit(next, $.props.parameter) }));
		},
		Submitted: ($) => {
			const next = $.model.text?.trim();
			return !next || next === shownValue($.props.parameter)
				? $.evolve({ text: null })
				: $.emit(FieldEvents.Changed({ expression: withUnit(next, $.props.parameter) }));
		},
		Stepped: ($, { by }) => {
			const [, number = "0", unit = ""] = SIMPLE.exec($.model.text ?? $.props.parameter.expression) ?? [];
			const next = Number((Number(number) + by).toFixed(3));
			return $.evolve({ text: String(next) }).emit(FieldEvents.Changed({ expression: withUnit(`${next}${unit && ` ${unit}`}`, $.props.parameter) }));
		},
	},
	view: (h, { text }) => {
		const { parameter, disabled } = h.props;
		const { name, unit, value, comment, error } = parameter;
		const [, number, own] = SIMPLE.exec(parameter.expression) ?? [];
		const isSimple = number !== undefined;
		const label = cadWords(name);
		const step = Math.abs(Number(number)) < 5 ? 0.2 : 1;
		return h.form
			.class("parameter")
			.on("submit", () => FieldMessage.Submitted())
			.children(
				h.label.children(
					h.span
						.class("parameter-name")
						.attr("title", comment || name)
						.children(label),
					!isSimple && value !== null && h.span.class("meta").children(`${+value.toFixed(2)} ${unit}`),
				),
				h.div.class("parameter-value").children(
					isSimple && IconButton(h, { icon: "minus", label: `Less ${label}`, disabled, onPress: FieldMessage.Stepped({ by: -step }) }),
					h.input
						.attrs({
							"aria-label": label,
							inputmode: isSimple ? "decimal" : "text",
							autocomplete: "off",
							spellcheck: "false",
							readonly: disabled ? "" : undefined,
							"data-wide": isSimple ? undefined : "",
						})
						.value(text ?? shownValue(parameter))
						.on("input", ({ value }) => FieldMessage.Typed({ text: value }))
						.on("blur", () => FieldMessage.Left()),
					isSimple && h.span.class("unit").children(own || unit),
					isSimple && IconButton(h, { icon: "plus", label: `More ${label}`, disabled, onPress: FieldMessage.Stepped({ by: step }) }),
				),
				error && h.p.class("note-error").children(error),
			);
	},
});

/** A plain number stands without its unit, which is shown next to it. */
const shownValue = ({ expression }: Parameter) => SIMPLE.exec(expression)?.[1] ?? expression;
const withUnit = (text: string, { expression, unit }: Parameter) => {
	const plain = text.replace(",", ".");
	const own = SIMPLE.exec(expression)?.[2] || unit;
	return /^-?\d+(?:\.\d+)?$/.test(plain) && own ? `${plain} ${own}` : text;
};

export const Parameters = <M>(
	h: Html.H<M>,
	parameters: readonly Parameter[],
	{ disabled, onChange }: { disabled: boolean; onChange: (change: Record<string, string>) => M },
) =>
	parameters.length > 0 &&
	h.section
		.class("parameters")
		.attr("aria-label", "Dimensions")
		.children(
			parameters.map((parameter) =>
				ParameterField(h, {
					key: parameter.name,
					props: { parameter, disabled },
					onEmit: { Changed: ({ expression }) => onChange({ [parameter.name]: expression }) },
				}),
			),
		);

export const Problems = <M>(h: Html.H<M>, problems: readonly string[]) =>
	problems.length > 0 && h.p.class("warning").children(Icon(h, "alert"), problems.join(" "));
