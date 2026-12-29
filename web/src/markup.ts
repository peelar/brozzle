// Drawing over a view of a design, to show the agent what a message means.
import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Canvas, Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { Design, PlateArea } from "../../src/api.ts";
import { ModelView, snapshotOf } from "./model-view.ts";
import { post, wire } from "./studio.ts";
import { Icon, IconButton } from "./ui.ts";
import { versionOf } from "./versions.ts";

/** How a message about a version of a design begins, so that the agent knows which one. */
export const about = (design: Pick<Design, "id" | "name">, version: number, plate?: PlateArea) =>
	`About ${design.name} v${version}${plate ? ` · ${plate.name}` : ""} (${design.id}${plate ? `, plate ${plate.number}` : ""}): `;

const Stroke = Schema.Array(Canvas.Point);
type Stroke = typeof Stroke.Type;

/** A picture to draw on, at its own size in pixels. */
export const Still = Schema.Struct({ src: Schema.String, width: Schema.Number, height: Schema.Number });
export type Still = typeof Still.Type;

/** The 3D view `view` as the person turned it, else the picture, else none. */
export async function takeStill(view: HTMLCanvasElement | null, picture: string | null): Promise<Still | null> {
	const blob = view ? await snapshotOf(view) : null;
	if (!blob) {
		if (!picture) return null;
		const image = new Image();
		image.src = picture;
		await image.decode();
		return { src: picture, width: image.naturalWidth, height: image.naturalHeight };
	}
	// The 3D view is see-through where there's no model, so it gets its background.
	const shot = await createImageBitmap(blob);
	const canvas = new OffscreenCanvas(shot.width, shot.height);
	const context = canvas.getContext("2d")!;
	context.fillStyle = getComputedStyle(view!.parentElement!).backgroundColor;
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.drawImage(shot, 0, 0);
	const still = await canvas.convertToBlob({ type: "image/png" });
	return { src: URL.createObjectURL(still), width: canvas.width, height: canvas.height };
}
export const Forget = Command.make("ForgetStill", { args: { src: Schema.String } }, ({ src }) =>
	Effect.sync(() => {
		if (src.startsWith("blob:")) URL.revokeObjectURL(src);
		return Component.noop;
	}),
);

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
	/** `hint` says where the drawing goes, which `action` does. */
	props: Schema.Struct({ still: Still, name: Schema.String, hint: Schema.String, action: Schema.String }),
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
		const { still, hint, action } = h.props;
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
				h.p.class("meta").children(hint),
				model.failed && h.p.class("note-error").attr("role", "alert").children("The picture couldn't be made. Try again."),
				h.div.class("markup-actions").children(
					Button(h, { onPress: MarkMessage.Finished(), props: { disabled: model.composing || model.strokes.length === 0 } })
						.class("button primary")
						.children(model.composing ? h.span.class("spinner") : Icon(h, "chat"), action),
					IconButton(h, { icon: "undo", label: "Undo", disabled: model.strokes.length === 0, onPress: MarkMessage.Undid() }),
					h.span.class("gap"),
					Button(h, { onPress: MarkMessage.Cancelled() }).class("text-button").children("Cancel"),
				),
			);
	},
});

const ChatMarkMessage = UiSchema.TaggedEnum({
	ClickedDraw: {},
	TookStill: { still: Schema.NullOr(Still) },
	Drew: { file: Schema.instanceOf(File) },
	Closed: {},
	Failed: { error: Schema.String },
});
const ChatMarkEvents = UiSchema.TaggedEnum({ Done: { file: Schema.instanceOf(File) }, Closed: {} });
/** Who asked: the agent's paused call `task` in `chat`, else the person, whose drawing goes to the message box. */
const Asked = Schema.NullOr(Schema.Struct({ chat: Schema.String, task: Schema.String }));

const TakeChatStill = Command.make("TakeChatStill", { args: { key: Schema.String } }, ({ key }) =>
	Effect.tryPromise(() => takeStill(document.querySelector<HTMLCanvasElement>(`[data-markup="${CSS.escape(key)}"] .model-view canvas`), null)).pipe(
		Effect.map((still) => ChatMarkMessage.TookStill({ still })),
		Effect.orElseSucceed(() => ChatMarkMessage.TookStill({ still: null })),
	),
);
/** No file closes it. */
const SendDrawing = Command.make(
	"SendDrawing",
	{ args: { asked: Schema.Struct({ chat: Schema.String, task: Schema.String }), file: Schema.NullOr(Schema.instanceOf(File)) } },
	({ asked, file }) => {
		const form = new FormData();
		form.set("chat", asked.chat);
		form.set("task", asked.task);
		if (file) form.set("file", file);
		return Effect.tryPromise({ try: (signal) => post("markup", form, signal), catch: (e) => (e as Error).message }).pipe(
			Effect.match({ onSuccess: () => Component.noop, onFailure: (error) => ChatMarkMessage.Failed({ error }) }),
		);
	},
);

/** Mark up in the chat: turn the design, freeze the view, draw on it. */
export const ChatMarkUp = Html.component({
	name: "ChatMarkUp",
	props: Schema.Struct({ design: wire<Design>(), version: Schema.Number, request: Schema.NullOr(Schema.String), asked: Asked }),
	model: Schema.Struct({ still: Schema.NullOr(Still), taking: Schema.Boolean, sending: Schema.Boolean, error: Schema.String }),
	message: ChatMarkMessage,
	events: ChatMarkEvents,
	restore: false,
}).make({
	init: () => ({ still: null, taking: false, sending: false, error: "" }),
	update: {
		ClickedDraw: ($) => ($.model.taking ? $.model : $.evolve({ taking: true }).run(TakeChatStill.make({ key: $.props.design.id }))),
		TookStill: ($, { still }) => $.evolve({ still, taking: false, error: still ? "" : "The view couldn't be frozen. Turn it and try again." }),
		Drew: ($, { file }) => {
			const forget = $.model.still ? [Forget.make({ src: $.model.still.src })] : [];
			const { asked } = $.props;
			if (!asked)
				return $.evolve({ still: null })
					.run(...forget)
					.emit(ChatMarkEvents.Done({ file }));
			return $.evolve({ sending: true, error: "" }).run(...forget, SendDrawing.make({ asked, file }));
		},
		Closed: ($) => {
			const { still } = $.model;
			const { asked } = $.props;
			const next = $.evolve({ still: null }).run(...(still ? [Forget.make({ src: still.src })] : []));
			// The agent waits for a drawing, so closing it answers. The person's own closes the view only.
			if (!still && asked) return next.evolve({ sending: true }).run(SendDrawing.make({ asked, file: null }));
			return still ? next : next.emit(ChatMarkEvents.Closed());
		},
		Failed: ($, { error }) => $.evolve({ sending: false, error }),
	},
	view: (h, { still, taking, sending, error }) => {
		const { design, request, asked } = h.props;
		const version = versionOf(design, h.props.version);
		return h.section
			.class("chat-tool chat-markup")
			.attrs({ "aria-label": "Mark up", "data-markup": design.id })
			.children(
				h.p.class("eyebrow").children(`Mark up · ${design.name} v${version.number}`),
				h.h2(request ?? "Show where you mean"),
				still
					? MarkUp(h, {
							key: still.src,
							props: {
								still,
								name: `${design.id}-v${version.number}-marked.png`,
								hint: asked ? "Draw on it with a finger or the mouse." : "Draw on it with a finger or the mouse, then say what you mean in the message.",
								action: asked ? "Send drawing" : "Add to the message",
							},
							onEmit: { Done: ({ file }) => ChatMarkMessage.Drew({ file }), Closed: () => ChatMarkMessage.Closed() },
						})
					: [
							ModelView(
								h,
								{
									stl: version.stl,
									plates: version.plates,
									paint: version.paint,
									view: `markup-${design.id}`,
									label: `${design.name} v${version.number} in 3D`,
								},
								[],
							),
							h.p.class("meta").children("Turn it to the side you mean, then draw on it."),
							h.div.class("actions").children(
								Button(h, { onPress: ChatMarkMessage.ClickedDraw(), props: { disabled: taking || sending } })
									.class("button primary")
									.children(Icon(h, "markup"), "Draw on this view"),
								Button(h, { onPress: ChatMarkMessage.Closed(), props: { disabled: sending } })
									.class("text-button")
									.children(asked ? "Skip" : "Cancel"),
							),
						],
				error && h.p.class("note-error").attr("role", "alert").children(error),
			);
	},
});
