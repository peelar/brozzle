import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Engine } from "../../src/api.ts";
import type { SliceSettings } from "../../src/project.ts";
import { slice } from "./slicing/slicer.ts";
import { wire } from "./studio.ts";
import { duration, weight } from "./ui.ts";

const Actions = UiSchema.TaggedEnum({
	Compare: {},
	Measured: { strip: Schema.String, whole: Schema.String },
	Failed: { reason: Schema.String },
});
const args = { strip: Schema.String, whole: Schema.String, settings: wire<SliceSettings>() };
const Estimate = Command.make("EstimatePair", { args }, ({ strip, whole, settings }) =>
	Effect.tryPromise({
		try: async (signal) => {
			async function measure(url: string) {
				const response = await fetch(url, { signal });
				if (!response.ok) throw new Error("Couldn’t load the model.");
				const { minutes, grams } = await slice(new Uint8Array(await response.arrayBuffer()), settings, () => {}, signal);
				if (!Number.isFinite(minutes)) throw new Error("No time estimate available.");
				return duration(minutes) + " · " + weight(grams);
			}
			// One WASM worker at a time on phones. Neither file enters the queue.
			return Actions.Measured({ strip: await measure(strip), whole: await measure(whole) });
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.catch((reason) => Effect.succeed(Actions.Failed({ reason })))),
);

export const Compare = Html.component({
	name: "ComparePrints",
	props: Schema.Struct({ ...args, engine: wire<Engine>() }),
	model: Schema.Struct({ busy: Schema.Boolean, strip: Schema.String, whole: Schema.String, error: Schema.String }),
	message: Actions,
	restore: false,
}).make({
	init: () => ({ busy: false, strip: "", whole: "", error: "" }),
	update: {
		Compare: ($) => $.evolve({ busy: true, error: "" }).run(Estimate.make({ strip: $.props.strip, whole: $.props.whole, settings: $.props.settings })),
		Measured: ($, { strip, whole }) => $.evolve({ busy: false, strip, whole }),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { busy, strip, whole, error }) =>
		h.div
			.class("estimate-pair")
			.children(
				whole
					? [
							h.p.children("Test strip", h.strong(strip)),
							h.p.children("Whole part", h.strong(whole)),
							h.p
								.class("credit")
								.children(
									"Estimated by ",
									h.a.attrs({ href: h.props.engine.source, target: "_blank", rel: "noopener noreferrer" }).children(h.props.engine.name),
									" · ",
									h.props.engine.license,
								),
						]
					: busy
						? h.p.attr("role", "status").children("Slicing both models…")
						: h.button.class("text-button").on("click", Actions.Compare()).children("Compare time and filament"),
				error && h.p.class("note-error").attr("role", "alert").children(error),
			),
});
