import { Effect, Schema, Stream } from "effect";
import { Component, Mount, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Draft, Parameter } from "../../src/api.ts";
import { Icon, IconButton } from "./ui.ts";

/** A picture of a model, from the same side every time, so that versions can be compared. Nothing without WebGL. */
export async function pictureOf(stl: Uint8Array): Promise<Blob | null> {
	const { createViewer } = await import("./viewer.ts");
	const canvas = document.createElement("canvas");
	canvas.className = "picture-canvas";
	document.body.append(canvas);
	try {
		const viewer = createViewer(canvas);
		try {
			viewer.show(stl, true);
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
export const snapshotOf = (canvas: HTMLCanvasElement) => (canvas.dataset.triangles ? (shown.get(canvas)?.snapshot() ?? null) : null);

/** How long each shape of a design that grows stays, and the most that all of them take. */
const STEP_MS = 450;
const ALL_STEPS_MS = 6_000;
/** What was played already, so that a design doesn't grow again when its page is opened. */
const played = new Set<string>();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const load = async (url: string) => {
	const response = await fetch(url);
	return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
};

/** `view` names the model: the camera stays while it is the same. An empty `stl` shows nothing yet. `steps` are the shapes on the way to `stl`, which is the last of them. */
const ShowModel = Mount.make(
	"ShowModel",
	{
		args: { stl: Schema.String, view: Schema.String, steps: Schema.optional(Schema.Array(Schema.String)), point: Schema.optional(Schema.Array(Schema.Number)) },
	},
	(canvas: HTMLCanvasElement, _args, changes) =>
		Effect.gen(function* () {
			// Three.js is large, and most visits don't need it.
			const { createViewer } = yield* Effect.tryPromise(() => import("./viewer.ts"));
			const viewer = yield* Effect.acquireRelease(
				Effect.try(() => createViewer(canvas)),
				(viewer) => Effect.sync(() => viewer.close()),
			);
			canvas.ondblclick = () => viewer.fit();
			shown.set(canvas, viewer);
			let last: string | undefined;
			/** Changes that came while another one was playing. */
			let waiting = 0;
			const grow = async (steps: readonly string[], isNew: boolean, signal: AbortSignal) => {
				const shapes = (await Promise.all(steps.map(load))).filter((shape) => shape !== undefined);
				const final = shapes.at(-1);
				if (!final || signal.aborted) return false;
				viewer.makeRoom(final, isNew);
				for (const [i, shape] of shapes.entries()) {
					if (signal.aborted) return true;
					viewer.show(shape, false);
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
			yield* Stream.runForEach(arriving, ({ stl, view, point, steps }) =>
				Effect.tryPromise(async (signal) => {
					waiting--;
					// Nothing to show yet.
					if (!stl) return;
					const isNew = view !== last;
					const isPlayed = played.has(stl);
					played.add(stl);
					if (steps?.length && !isPlayed && !matchMedia("(prefers-reduced-motion: reduce)").matches && (await grow(steps, isNew, signal))) {
						delete canvas.dataset.failed;
						last = view;
						return;
					}
					const model = await load(stl);
					// The design changed again before this one loaded, and the next one is on its way.
					if (!model && (waiting > 0 || steps)) return;
					if (!model) {
						canvas.dataset.failed = "";
						return;
					}
					delete canvas.dataset.failed;
					if (steps && !isNew) viewer.makeRoom(model, false);
					viewer.show(model, isNew, point);
					last = view;
				}).pipe(Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = "")))),
			);
		}).pipe(
			Effect.scoped,
			// Such as a browser without WebGL.
			Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = ""))),
			Effect.as(Component.noop),
		),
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
		isStill = false,
	}: {
		point?: readonly number[];
		stl: string | null;
		view: string;
		label: string;
		busy?: boolean;
		/** Set for a design that is being made, also when it is empty: the camera then makes room as it grows. */
		steps?: readonly string[];
		/** A picture that can't be turned, such as one inside a link. */
		isStill?: boolean;
	},
	tools: C,
) =>
	h.div
		.class("model-view")
		.attrs({ "aria-busy": busy ? "true" : undefined, "data-still": isStill ? "" : undefined })
		.children(
			stl !== null &&
				h.canvas
					.attrs({ role: "img", "aria-label": label, tabindex: isStill ? undefined : "0" })
					.onMount(ShowModel({ stl, view, ...(point && { point }), ...(steps && { steps }) })),
			h.p.class("model-view-failed").children("This browser can't show 3D."),
			busy && h.span.class("spinner").attrs({ role: "status", "aria-label": "Building the shape" }),
			h.div.class("model-tools").children(tools),
		);

export const liveModel = (chat: string, { revision, steps = 0, base, name }: Draft) => {
	const url = (file: string) => `api/draft/${chat}/${revision}/${file}`;
	return { stl: url("model.stl"), steps: Array.from({ length: steps }, (_, i) => url(`step-${i + 1}.stl`)), view: `${chat}/${base?.id ?? name}`, label: name };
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
		const label = name.replaceAll("_", " ");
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
