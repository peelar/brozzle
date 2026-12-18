// Drawing over a view of a design, to show the agent what a message means.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Canvas, Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { Icon, IconButton } from "./ui.ts";

const Stroke = Schema.Array(Canvas.Point);
type Stroke = typeof Stroke.Type;

/** A picture to draw on, at its own size in pixels. */
export const Still = Schema.Struct({ src: Schema.String, width: Schema.Number, height: Schema.Number });
export type Still = typeof Still.Type;

const MarkMessage = UiSchema.TaggedEnum({
	Pressed: { point: Canvas.Point },
	Moved: { point: Canvas.Point },
	Released: {},
	Undid: {},
	Finished: {},
	Composed: { file: Schema.instanceOf(File) },
	Failed: {},
	Cancelled: {},
});
const MarkEvents = UiSchema.TaggedEnum({ Done: { file: Schema.instanceOf(File) }, Closed: {} });

/** Bright enough on the dark background and on the grey model alike. */
const INK = "#ff2f6d";

const sceneOf = ({ src, width, height }: Still, strokes: readonly Stroke[]): Canvas.Shape[] => [
	Canvas.Image({ src, x: 0, y: 0, width, height }),
	...strokes.map((stroke) =>
		// A tap is a dot.
		stroke.length === 1
			? Canvas.Circle({ ...stroke[0]!, radius: width / 140, fill: INK })
			: Canvas.Path({
					commands: stroke.map((point, i) => (i === 0 ? Canvas.PathCommand.MoveTo(point) : Canvas.PathCommand.LineTo(point))),
					stroke: INK,
					lineWidth: width / 120,
					lineCap: "round",
					lineJoin: "round",
				}),
	),
];

const Compose = Command.make("ComposeMarkup", { args: { still: Still, strokes: Schema.Array(Stroke), name: Schema.String } }, ({ still, strokes, name }) =>
	Effect.tryPromise(async () => {
		const image = new Image();
		image.src = still.src;
		await image.decode();
		const canvas = new OffscreenCanvas(still.width, still.height);
		Canvas.paint(canvas.getContext("2d")!, { width: still.width, height: still.height, shapes: sceneOf(still, strokes) }, (src) =>
			src === still.src ? image : undefined,
		);
		const blob = await canvas.convertToBlob({ type: "image/png" });
		return MarkMessage.Composed({ file: new File([blob], name, { type: "image/png" }) });
	}).pipe(Effect.orElseSucceed(() => MarkMessage.Failed())),
);

export const MarkUp = Html.component({
	name: "MarkUp",
	/** `chat` is the title of the chat it goes to. Null is a new one. */
	props: Schema.Struct({ still: Still, name: Schema.String, chat: Schema.NullOr(Schema.String) }),
	model: Schema.Struct({ strokes: Schema.Array(Stroke), drawing: Schema.Boolean, composing: Schema.Boolean, failed: Schema.Boolean }),
	message: MarkMessage,
	events: MarkEvents,
	restore: false,
}).make({
	init: () => ({ strokes: [], drawing: false, composing: false, failed: false }),
	update: {
		Pressed: ($, { point }) => $.evolve({ strokes: (strokes) => [...strokes, [point]], drawing: true }),
		Moved: ($, { point }) => $.evolve({ strokes: (strokes) => strokes.map((stroke, i) => (i === strokes.length - 1 ? [...stroke, point] : stroke)) }),
		Released: ($) => $.evolve({ drawing: false }),
		Undid: ($) => $.evolve({ strokes: (strokes) => strokes.slice(0, -1) }),
		Finished: ($) =>
			$.model.composing
				? $.model
				: $.evolve({ composing: true, failed: false }).run(Compose.make({ still: $.props.still, strokes: $.model.strokes, name: $.props.name })),
		Composed: ($, { file }) => $.evolve({ composing: false }).emit(MarkEvents.Done({ file })),
		Failed: ($) => $.evolve({ composing: false, failed: true }),
		Cancelled: ($) => $.emit(MarkEvents.Closed()),
	},
	view: (h, model) => {
		const { still, chat } = h.props;
		return h.section
			.class("markup")
			.attr("aria-label", "Mark up")
			.children(
				Canvas.view(h, {
					width: still.width,
					height: still.height,
					shapes: sceneOf(still, model.strokes),
					onPointerDown: ({ x, y }) => MarkMessage.Pressed({ point: { x, y } }),
					onPointerMove: ({ x, y }) => (model.drawing ? MarkMessage.Moved({ point: { x, y } }) : undefined),
					onPointerUp: MarkMessage.Released(),
				})
					.style({ width: "100%", height: "auto" })
					.attrs({ role: "img", "aria-label": "Draw on the design", "data-strokes": String(model.strokes.length) }),
				h.p.class("meta").children(`Draw on it with a finger or the mouse, then say what you mean ${chat === null ? "in a new chat." : `back in “${chat}”`}`),
				model.failed && h.p.class("note-error").attr("role", "alert").children("The picture couldn't be made. Try again."),
				h.div.class("markup-actions").children(
					Button(h, { onPress: MarkMessage.Finished(), props: { disabled: model.composing || model.strokes.length === 0 } })
						.class("button primary")
						.children(model.composing ? h.span.class("spinner") : Icon(h, "chat"), chat === null ? "Discuss in a new chat" : "Add to the chat"),
					IconButton(h, { icon: "undo", label: "Undo", disabled: model.strokes.length === 0, onPress: MarkMessage.Undid() }),
					h.span.class("gap"),
					Button(h, { onPress: MarkMessage.Cancelled() }).class("text-button").children("Cancel"),
				),
			);
	},
});
