import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Engine } from "../../src/api.ts";
import type { SliceSettings } from "../../src/project.ts";
import { slice } from "./slicing/slicer.ts";
import { wire } from "./studio.ts";
import { duration, weight } from "./ui.ts";

const reading = Schema.Struct({ minutes: Schema.Number, grams: Schema.Number });
const pair = Schema.Struct({ before: reading, after: reading });
const Actions = UiSchema.TaggedEnum({
	Compare: {},
	Measured: { pair },
	Failed: { reason: Schema.String },
});
const args = { before: Schema.String, after: Schema.String, settings: wire<SliceSettings>() };
const Estimate = Command.make("EstimatePair", { args }, ({ before, after, settings }) =>
	Effect.tryPromise({
		try: async (signal) => {
			async function measure(url: string) {
				const response = await fetch(url, { signal });
				if (!response.ok) throw new Error("Couldn’t load the model.");
				const { minutes, grams } = await slice(new Uint8Array(await response.arrayBuffer()), settings, () => {}, signal);
				if (!Number.isFinite(minutes) || !Number.isFinite(grams)) throw new Error("No time estimate available.");
				return { minutes, grams: Number(grams.toFixed(1)) };
			}
			// One WASM worker at a time on phones. Neither file enters the queue.
			return Actions.Measured({ pair: { before: await measure(before), after: await measure(after) } });
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.catch((reason) => Effect.succeed(Actions.Failed({ reason })))),
);

const amount = ({ minutes, grams }: typeof reading.Type, revision: boolean) => duration(minutes) + " · " + (revision ? grams + " g" : weight(grams));
const signed = (n: number, format: (value: number) => string) => (n < 0 ? "−" : n > 0 ? "+" : "") + format(Math.abs(n));
const difference = ({ before, after }: typeof pair.Type) =>
	signed(after.minutes - before.minutes, duration) + " · " + signed(after.grams - before.grams, (g) => Number(g.toFixed(1)) + " g");

export const Compare = Html.component({
	name: "ComparePrints",
	props: Schema.Struct({ ...args, engine: wire<Engine>(), versions: Schema.optional(Schema.Struct({ before: Schema.Number, after: Schema.Number })) }),
	model: Schema.Struct({ busy: Schema.Boolean, pair: Schema.NullOr(pair), error: Schema.String }),
	message: Actions,
	restore: false,
}).make({
	init: () => ({ busy: false, pair: null, error: "" }),
	update: {
		Compare: ($) => $.evolve({ busy: true, error: "" }).run(Estimate.make({ before: $.props.before, after: $.props.after, settings: $.props.settings })),
		Measured: ($, { pair }) => $.evolve({ busy: false, pair }),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { busy, pair, error }) => {
		const { versions, settings, engine } = h.props;
		return h.div
			.class("estimate-pair")
			.children(
				pair
					? [
							h.p.children(versions ? "v" + versions.before : "Test strip", h.strong(amount(pair.before, !!versions))),
							h.p.children(versions ? "v" + versions.after : "Whole part", h.strong(amount(pair.after, !!versions))),
							versions && h.p.children("Difference", h.strong(difference(pair))),
							h.p
								.class("credit")
								.children(
									versions &&
										`Whole designs · ${settings.filament} · ${settings.profile} · ${settings.mode} · ${settings.supports ? "with supports" : "no supports"}. `,
									"Estimated by ",
									h.a.attrs({ href: engine.source, target: "_blank", rel: "noopener noreferrer" }).children(engine.name),
									" · ",
									engine.license,
								),
						]
					: busy
						? h.p.attr("role", "status").children("Slicing both models…")
						: h.button.class("text-button").on("click", Actions.Compare()).children("Compare time and filament"),
				error && h.p.class("note-error").attr("role", "alert").children(error),
			);
	},
});
