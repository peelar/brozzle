import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { DimensionRequest } from "../../src/api.ts";
import { mountPhoto, photoMeasure, PhotoState } from "./photo.ts";
import { type Message, post, wire } from "./studio.ts";
import { Actions } from "./ui.ts";

const Change = UiSchema.TaggedEnum({
	Photo: { state: PhotoState },
	Mark: { index: Schema.Number, estimated: Schema.Boolean },
	Named: { index: Schema.Number, name: Schema.String },
	Added: {},
	Submit: { values: Schema.Array(Schema.Number), skip: Schema.Boolean },
	Failed: { error: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Done: { text: Schema.String }, Closed: {} });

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

const Measure = Mount.makeStream("Measure", { args: { photo: Schema.Boolean } }, (form: HTMLFormElement, { photo }) =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.gen(function* () {
			const controller = new AbortController();
			mountPhoto(
				form,
				controller.signal,
				(state) => Queue.offerUnsafe(queue, Change.Photo({ state })),
				(index) => Queue.offerUnsafe(queue, Change.Mark({ index, estimated: true })),
				photo,
			);
			yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
		}),
	),
);

export const dimensionForm = (h: Html.H<typeof Message.Type>, chat: string, part: DimensionRequest) => Dimensions(h, { key: part.task, props: { chat, part } });

/** Sizes the person measures by himself, without a form the agent asked for. */
export const OWN: DimensionRequest = { task: "", title: "Measure", fields: [] };
const MAX = 8;

/** The form the agent asked for, or, with `OWN`, the person's own sizes, named as he likes, for the message box. */
export const Dimensions = Html.component({
	name: "Dimensions",
	props: Schema.Struct({ chat: Schema.NullOr(Schema.String), part: wire<DimensionRequest>() }),
	model: Schema.Struct({
		pending: Schema.Boolean,
		error: Schema.String,
		estimates: Schema.Array(Schema.Boolean),
		names: Schema.Array(Schema.String),
		photo: PhotoState,
	}),
	message: Change,
	events: Events,
	restore: false,
}).make({
	init: ({ props }) => ({
		pending: false,
		error: "",
		estimates: props.part.fields.length ? props.part.fields.map(() => false) : [false],
		names: [""],
		photo: { step: "", result: "", points: 0, error: "" },
	}),
	update: {
		Photo: ($, { state }) => $.evolve({ photo: state }),
		Mark: ($, { index, estimated }) => $.evolve({ estimates: $.model.estimates.with(index, estimated) }),
		Named: ($, { index, name }) => $.evolve({ names: $.model.names.with(index, name) }),
		Added: ($) => ($.model.names.length >= MAX ? $.model : $.evolve({ names: [...$.model.names, ""], estimates: [...$.model.estimates, false] })),
		Submit: ($, { values, skip }) => {
			const { chat, part } = $.props;
			if (!part.task) {
				if (skip) return $.emit(Events.Closed());
				const sizes = values.map((value, i) => `${$.model.names[i]!.trim()} ${value} mm${$.model.estimates[i] ? " (photo estimate)" : ""}`);
				return $.emit(Events.Done({ text: `Measured: ${sizes.join(", ")}.` }));
			}
			return $.model.pending || chat === null
				? $.model
				: $.evolve({ pending: true, error: "" }).run(Send.make({ chat, task: part.task, values, skip, photoEstimates: skip ? [] : $.model.estimates }));
		},
		Failed: ($, { error }) => $.evolve({ pending: false, error }),
	},
	view: (h, { pending, estimates, error, photo, names }) => {
		const { part } = h.props;
		const isOwn = !part.task;
		// What the person measures on a part is his only when he types it, so the size it has so far is just a hint.
		const size = (index: number, label: string, suggested?: number) =>
			h.input.on("input", Change.Mark({ index, estimated: false })).attrs({
				name: String(index),
				type: "number",
				min: "0.01",
				max: "100000",
				step: "any",
				required: "",
				inputmode: "decimal",
				"aria-label": label,
				...(suggested !== undefined && (part.part ? { placeholder: `About ${suggested}` } : { value: String(suggested) })),
			});
		const estimate = (index: number) =>
			h.small
				.class("photo-label")
				.attrs({ hidden: estimates[index] ? undefined : "" })
				.children(" · Estimate");
		// Group fields visually, but return measurements in the original request order.
		const groups = Map.groupBy(
			part.fields.map((field, index) => ({ ...field, index })),
			(field) => field.object ?? part.title,
		);
		const fields = isOwn
			? h.div.class("sizes own").children(
					names.map((name, index) =>
						h.div
							.key(String(index))
							.class("own-size")
							.children(
								h.label.children(
									h.span.children(`Size ${index + 1}`, estimate(index)),
									h.input
										.attrs({ required: "", maxlength: "60", placeholder: "e.g. Drawer inside width", "aria-label": `What size ${index + 1} is` })
										.value(name)
										.on("input", ({ value }) => Change.Named({ index, name: value })),
								),
								h.label.children(h.span("mm"), size(index, `Size ${index + 1} in mm`)),
							),
					),
					names.length < MAX && h.button.class("text-button").attr("type", "button").on("click", Change.Added()).children("Add a size"),
				)
			: h.div.class("sizes").children(
					[...groups].map(([object, fields]) =>
						h.fieldset.key(object).children(
							h.legend(object),
							fields.map(({ label, suggested, index }) =>
								h.label.key(String(index)).children(h.span.children(label, estimate(index)), size(index, `${object} ${label.toLowerCase()}`, suggested)),
							),
						),
					),
				);
		return h.form
			.class("measurements")
			.attr("aria-label", "Dimensions")
			.onMount(Measure({ photo: part.photo === true }))
			.on("submit", ({ fields }) => Change.Submit({ values: (isOwn ? names : part.fields).map((_, i) => Number(fields[i])), skip: false }))
			.children(
				h.p.class("eyebrow").children("Measurements · mm"),
				h.h2(part.title),
				h.p
					.class("meta")
					.children(
						isOwn
							? "Name each size and what it belongs to. They go into your message."
							: part.part
								? "Measure them on yours. The project keeps them with the part."
								: "The design starts from these sizes. You can change them on the model afterwards.",
					),
				fields,
				...photoMeasure(
					h,
					isOwn ? names.map((name, i) => name.trim() || `Size ${i + 1}`) : part.fields.map(({ object, label }) => `${object} · ${label}`),
					pending,
					photo,
				),
				h.p.class("note-error").attr("role", "alert").children(error),
				Actions(
					h,
					h.button
						.class("button primary")
						.attr("type", "submit")
						.disabled(pending)
						.children(isOwn ? "Add to the message" : "Use measurements"),
					h.button
						.class("text-button")
						.attr("type", "button")
						.disabled(pending)
						.on("click", Change.Submit({ values: [], skip: true }))
						.children(isOwn ? "Cancel" : "Skip"),
				),
			);
	},
});
