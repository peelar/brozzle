import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { DimensionRequest } from "../../src/api.ts";
import { mountPhoto, photoMeasure, PhotoState } from "./photo.ts";
import { type Message, post, wire } from "./studio.ts";

const Change = UiSchema.TaggedEnum({
	Photo: { state: PhotoState },
	Mark: { index: Schema.Number, estimated: Schema.Boolean },
	Submit: { values: Schema.Array(Schema.Number), skip: Schema.Boolean },
	Failed: { error: Schema.String },
});

const Send = Command.make(
	"SendDimensions",
	{
		args: {
			chat: Schema.String,
			task: Schema.String,
			values: Schema.Array(Schema.Number),
			photoEstimates: Schema.Array(Schema.Boolean),
			skip: Schema.Boolean,
		},
	},
	(body) =>
		Effect.tryPromise({ try: (signal) => post("dimensions", body, signal), catch: (e) => (e as Error).message }).pipe(
			Effect.match({ onSuccess: () => Component.noop, onFailure: (error) => Change.Failed({ error }) }),
		),
);

const Measure = Mount.makeStream("Measure", {}, (form: HTMLFormElement) =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.gen(function* () {
			const controller = new AbortController();
			mountPhoto(
				form,
				controller.signal,
				(state) => Queue.offerUnsafe(queue, Change.Photo({ state })),
				(index) => Queue.offerUnsafe(queue, Change.Mark({ index, estimated: true })),
			);
			yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
		}),
	),
);

export const dimensionForm = (h: Html.H<typeof Message.Type>, chat: string, part: DimensionRequest) => Dimensions(h, { key: part.task, props: { chat, part } });

const Dimensions = Html.component({
	name: "Dimensions",
	props: Schema.Struct({ chat: Schema.String, part: wire<DimensionRequest>() }),
	model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String, estimates: Schema.Array(Schema.Boolean), photo: PhotoState }),
	message: Change,
	restore: false,
}).make({
	init: ({ props }) => ({ pending: false, error: "", estimates: props.part.fields.map(() => false), photo: { step: "", result: "", points: 0, error: "" } }),
	update: {
		Photo: ($, { state }) => $.evolve({ photo: state }),
		Mark: ($, { index, estimated }) => $.evolve({ estimates: $.model.estimates.with(index, estimated) }),
		Submit: ($, { values, skip }) =>
			$.model.pending
				? $.model
				: $.evolve({ pending: true, error: "" }).run(
						Send.make({
							chat: $.props.chat,
							task: $.props.part.task,
							values,
							skip,
							photoEstimates: skip ? [] : $.model.estimates,
						}),
					),
		Failed: ($, { error }) => $.evolve({ pending: false, error }),
	},
	view: (h, { pending, estimates, error, photo }) => {
		const { part } = h.props;
		// Group fields visually, but return measurements in the original request order.
		const groups = Map.groupBy(
			part.fields.map((field, index) => ({ ...field, index })),
			(field) => field.object ?? part.title,
		);
		return h.form
			.class("measurements")
			.attr("aria-label", "Dimensions")
			.onMount(Measure({}))
			.on("submit", ({ fields }) => Change.Submit({ values: part.fields.map((_, i) => Number(fields[i])), skip: false }))
			.children(
				h.p.class("eyebrow").children("Measurements · mm"),
				h.h3(part.title),
				h.p.class("meta").children("The design starts from these sizes. You can change them on the model afterwards."),
				h.div.class("sizes").children(
					[...groups].map(([object, fields]) =>
						h.fieldset.key(object).children(
							h.legend(object),
							fields.map(({ label, suggested, index }) =>
								h.label.key(String(index)).children(
									h.span.children(
										label,
										h.small
											.class("photo-label")
											.attrs({ hidden: estimates[index] ? undefined : "" })
											.children(" · Estimate"),
									),
									h.input.on("input", Change.Mark({ index, estimated: false })).attrs({
										name: String(index),
										type: "number",
										min: "0.01",
										max: "100000",
										step: "any",
										required: "",
										inputmode: "decimal",
										"aria-label": `${object} ${label.toLowerCase()}`,
										value: suggested === undefined ? undefined : String(suggested),
									}),
								),
							),
						),
					),
				),
				...photoMeasure(h, part, pending, photo),
				h.p.class("note-error").attr("role", "alert").children(error),
				h.div.class("actions").children(
					h.button.class("button primary").attr("type", "submit").disabled(pending).children("Use measurements"),
					h.button
						.class("text-button")
						.attr("type", "button")
						.disabled(pending)
						.on("click", Change.Submit({ values: [], skip: true }))
						.children("Skip"),
				),
			);
	},
});
