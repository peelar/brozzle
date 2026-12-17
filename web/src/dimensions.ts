import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { DimensionRequest } from "../../src/api.ts";
import { mountPhoto, photoMeasure } from "./photo.ts";
import { type Message, post, wire } from "./studio.ts";

const Measure = Mount.make("Measure", { args: { chat: Schema.String, part: wire<DimensionRequest>() } }, (form: HTMLFormElement, { chat, part }) =>
	Effect.gen(function* () {
		const inputs = Array.from(form.querySelectorAll<HTMLInputElement>(":scope > .sizes input"));
		const buttons = Array.from(form.querySelectorAll<HTMLButtonElement>(":scope > .actions button, :scope > .photo-open"));
		const error = form.querySelector(':scope > [role="alert"]')!;
		const controller = new AbortController();
		const { signal } = controller;
		const photoEstimates = mountPhoto(form, inputs, signal);
		const submit = async (e: SubmitEvent) => {
			e.preventDefault();
			if (buttons[0]!.disabled) return;
			const skip = e.submitter?.classList.contains("skip") ?? false;
			error.textContent = "";
			for (const b of buttons) b.disabled = true;
			try {
				await post("dimensions", { chat, task: part.task, values: skip ? [] : inputs.map((field) => field.valueAsNumber), photoEstimates: skip ? [] : photoEstimates, skip }, signal);
			} catch (reason) {
				error.textContent = (reason as Error).message;
				for (const b of buttons) b.disabled = false;
			}
		};
		form.addEventListener("submit", submit, { signal });
		yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
		return yield* Effect.never;
	}),
);

/** The fields of each object together, in the order the agent asked for them. */
const byObject = ({ title, fields }: DimensionRequest) => {
	const groups = new Map<string, { label: string; suggested?: number; index: number }[]>();
	// A form asked before fields named their object has none.
	fields.forEach(({ object = title, label, suggested }, index) => groups.set(object, [...(groups.get(object) ?? []), { label, ...(suggested !== undefined && { suggested }), index }]));
	return [...groups];
};

export const dimensionForm = (h: Html.H<typeof Message.Type>, chat: string, part: DimensionRequest) =>
	h.form
		.key(part.task)
		.class("measurements")
		.attr("aria-label", "Dimensions")
		.onMount(Measure({ chat, part }))
		.children(
			h.p.class("eyebrow").children("Measurements · mm"),
			h.h3(part.title),
			h.p.class("meta").children("The design starts from these sizes. You can change them on the model afterwards."),
			h.div.class("sizes").children(
				byObject(part).map(([object, fields]) =>
					h.fieldset.key(object).children(
						h.legend(object),
						fields.map(({ label, suggested, index }) =>
							h.label.key(String(index)).children(
								h.span.children(label, h.small.class("photo-label").attr("hidden", "").children(" · Estimate")),
								h.input.attrs({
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
			...photoMeasure(h, part),
			h.p.class("note-error").attr("role", "alert"),
			h.div
				.class("actions")
				.children(
					h.button.class("button primary").attr("type", "submit").children("Use measurements"),
					h.button.class("button skip").attrs({ type: "submit", formnovalidate: "" }).children("Skip"),
				),
		);
