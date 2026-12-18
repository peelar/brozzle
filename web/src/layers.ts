// What the slicer will draw, one layer at a time, seen from above.
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KINDS, type Layer } from "./slicing/gcode.ts";
import { readLayers } from "./slicing/slicer.ts";
import { wire } from "./studio.ts";

const COLORS = ["#ff712f", "#f2b632", "#b5503c", "#4f86c6", "#39815f"];
type Frame = { left: number; top: number; width: number; height: number };

/** What all layers fit in, so that the picture holds still between them. */
function frameOf(layers: readonly Layer[]): Frame {
	let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
	for (const { lines } of layers) {
		for (let at = 0; at < lines.length; at += 2) {
			[left, right] = [Math.min(left, lines[at]!), Math.max(right, lines[at]!)];
			[top, bottom] = [Math.min(top, lines[at + 1]!), Math.max(bottom, lines[at + 1]!)];
		}
	}
	return { left, top, width: right - left, height: bottom - top };
}

const DrawLayer = Mount.make(
	"DrawLayer",
	{ args: { layers: wire<readonly Layer[]>(), frame: wire<Frame>(), at: Schema.Number } },
	(canvas: HTMLCanvasElement, _args, changes) =>
		Effect.gen(function* () {
			const context = canvas.getContext("2d")!;
			let last: { layers: readonly Layer[]; frame: Frame; at: number } | undefined;
			const draw = () => {
				if (!last || !canvas.clientWidth) return;
				const { layers, frame, at } = last;
				const ratio = Math.min(devicePixelRatio, 2);
				canvas.width = canvas.clientWidth * ratio;
				canvas.height = canvas.clientHeight * ratio;
				const scale = Math.min(canvas.width / frame.width, canvas.height / frame.height) * 0.92;
				const x = (value: number) => (value - frame.left - frame.width / 2) * scale + canvas.width / 2;
				// The plate's Y points away from the reader.
				const y = (value: number) => canvas.height / 2 - (value - frame.top - frame.height / 2) * scale;
				context.lineCap = "round";
				context.lineWidth = Math.max(ratio, 0.4 * scale);
				const { lines, kinds } = layers[at]!;
				for (const [kind, color] of COLORS.entries()) {
					context.strokeStyle = color;
					context.beginPath();
					for (let line = 0; line < kinds.length; line++) {
						if (kinds[line] !== kind) continue;
						context.moveTo(x(lines[line * 4]!), y(lines[line * 4 + 1]!));
						context.lineTo(x(lines[line * 4 + 2]!), y(lines[line * 4 + 3]!));
					}
					context.stroke();
				}
				canvas.dataset.lines = String(kinds.length);
			};
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					const observer = new ResizeObserver(draw);
					observer.observe(canvas);
					return observer;
				}),
				(observer) => Effect.sync(() => observer.disconnect()),
			);
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					last = next;
					draw();
				}),
			);
		}).pipe(Effect.scoped, Effect.as(Component.noop)),
);

const LayersMessage = UiSchema.TaggedEnum({
	Read: { layers: wire<readonly Layer[]>(), frame: wire<Frame>() },
	Failed: { reason: Schema.String },
	Moved: { at: Schema.Number },
});

const Read = Command.make("Read", { args: { gcode: Schema.String } }, ({ gcode }) =>
	Effect.tryPromise({
		try: async (signal) => {
			const layers = await readLayers(new URL(gcode, document.baseURI).href, signal);
			if (!layers.length) throw new Error("This G-code has no layers to show.");
			return { layers, frame: frameOf(layers) };
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (read) => LayersMessage.Read(read), onFailure: (reason) => LayersMessage.Failed({ reason }) })),
);

/** Give it a key, since it reads `gcode` once. */
export const Layers = Html.component({
	name: "Layers",
	props: Schema.Struct({ gcode: Schema.String }),
	model: Schema.Struct({
		read: Schema.NullOr(Schema.Struct({ layers: wire<readonly Layer[]>(), frame: wire<Frame>() })),
		at: Schema.Number,
		error: Schema.NullOr(Schema.String),
	}),
	message: LayersMessage,
	restore: false,
}).make({
	init: ($) => $.set({ read: null, at: 0, error: null }).run(Read.make({ gcode: $.props.gcode })),
	update: {
		// The middle says more about a print than its floor.
		Read: ($, read) => $.evolve({ read, at: Math.floor(read.layers.length / 2) }),
		Failed: ($, { reason }) => $.evolve({ error: reason }),
		Moved: ($, { at }) => $.evolve({ at }),
	},
	view: (h, { read, at, error }) => {
		if (error) return h.p.class("problem").attr("role", "alert").children(error);
		const layer = read?.layers[at];
		const kinds = new Set(layer?.kinds);
		return h.figure
			.class("layers")
			.attr("aria-busy", read ? undefined : "true")
			.children(
				h.div
					.class("layers-plate")
					.children(
						read
							? h.canvas.attrs({ role: "img", "aria-label": `Layer ${at + 1}` }).onMount(DrawLayer({ ...read, at }))
							: h.span.class("spinner").attrs({ role: "status", "aria-label": "Reading the layers" }),
					),
				h.input
					.attrs({
						type: "range",
						min: "0",
						max: String((read?.layers.length ?? 1) - 1),
						"aria-label": "Layer",
						"aria-valuetext": layer ? `Layer ${at + 1}, ${layer.z.toFixed(2)} mm` : undefined,
						disabled: read ? undefined : "",
					})
					.value(String(at))
					.on("input", ({ value }) => LayersMessage.Moved({ at: Number(value) })),
				h.figcaption.children(
					h.p.children(
						h.strong(read ? `Layer ${at + 1} of ${read.layers.length}` : "Layer"),
						h.span.class("meta").children(layer ? `${layer.z.toFixed(2)} mm` : ""),
					),
					h.ul.class("legend").children(
						KINDS.slice(0, 5).map((kind, index) =>
							h.li
								.key(kind)
								.attr("data-kind", String(index))
								.attr("data-off", kinds.has(index) ? undefined : "")
								.children(kind),
						),
					),
				),
			);
	},
});
