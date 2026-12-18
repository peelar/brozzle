import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Print, PrintOutcome } from "../../src/api.ts";
import { Message, request, wire } from "./studio.ts";

const choices = { worked: "Worked", change: "Needs a change", failed: "Print failed" };
const hints = { worked: "What worked well?", change: "What would you change?", failed: "What went wrong?" };
const Outcome = wire<PrintOutcome | null>();
const Action = UiSchema.TaggedEnum({
	Pick: { result: wire<PrintOutcome["result"]>() },
	Typed: { note: Schema.String },
	Close: {},
	Save: { outcome: Outcome },
	Failed: { error: Schema.String },
	Discuss: {},
});
const Events = UiSchema.TaggedEnum({ Discuss: {} });
const Save = Command.make("RecordOutcome", { args: { job: Schema.String, previous: Outcome, outcome: Outcome } }, (body) =>
	request("outcomes", body).pipe(Effect.match({ onSuccess: () => Action.Close(), onFailure: (error) => Action.Failed({ error }) })),
);

const Card = Html.component({
	name: "PrintOutcome",
	props: Schema.Struct({ job: Schema.String, saved: Outcome }),
	model: Schema.Struct({ draft: Outcome, previous: Outcome, busy: Schema.Boolean, error: Schema.String }),
	message: Action,
	events: Events,
	restore: false,
}).make({
	init: () => ({ draft: null, previous: null, busy: false, error: "" }),
	update: {
		Pick: ($, { result }) =>
			$.evolve({ draft: { result, note: $.model.draft?.note ?? $.props.saved?.note ?? "" }, previous: $.model.draft ? $.model.previous : $.props.saved }),
		Typed: ($, { note }) => $.evolve({ draft: { ...$.model.draft!, note } }),
		Close: ($) => $.evolve({ draft: null, previous: null, busy: false, error: "" }),
		Save: ($, { outcome }) =>
			$.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Save.make({ job: $.props.job, previous: $.model.previous, outcome })),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
		Discuss: ($) => $.emit(Events.Discuss()),
	},
	view: (h, { draft, previous, busy, error }) => {
		const saved = h.props.saved;
		const card = h.div.class("outcome").attr("role", "group").attr("aria-label", "Print outcome");
		if (saved && !draft)
			return card.children(
				h.div.class("outcome-summary").children(
					h.strong.attr("data-result", saved.result).children(choices[saved.result]),
					h.button.class("text-button").on("click", Action.Discuss()).children("Discuss"),
					h.button
						.class("text-button")
						.on("click", Action.Pick({ result: saved.result }))
						.children("Edit"),
				),
				saved.note && h.p(saved.note),
			);
		return card.children(
			h.strong("How did it turn out?"),
			h.div.class("outcome-options").children(
				(Object.keys(choices) as (keyof typeof choices)[]).map((result) =>
					h.button
						.key(result)
						.class("button")
						.disabled(busy)
						.attr("aria-pressed", draft?.result === result ? "true" : "false")
						.on("click", Action.Pick({ result }))
						.children(choices[result]),
				),
			),
			draft && [
				h.textarea
					.attrs({ rows: "2", maxlength: "500", "aria-label": "Outcome note", placeholder: hints[draft.result] + " (optional)" })
					.value(draft.note)
					.disabled(busy)
					.on("input", ({ value }) => Action.Typed({ note: value })),
				h.p.class("meta").children("Brozzle can recall this across chats when memories are on."),
				error && h.p.class("note-error").attr("role", "alert").children(error),
				h.div.class("actions").children(
					h.button
						.class("button primary")
						.disabled(busy)
						.on("click", Action.Save({ outcome: draft }))
						.children(busy ? "Saving…" : "Save outcome"),
					h.button.class("text-button").disabled(busy).on("click", Action.Close()).children("Cancel"),
					previous &&
						h.button
							.class("text-button danger")
							.disabled(busy)
							.on("click", Action.Save({ outcome: null }))
							.children("Forget"),
				),
			],
		);
	},
});

export function outcomeCard(h: Html.H<typeof Message.Type>, job: string, print: Print, chat?: string) {
	const saved = print.finished?.outcome ?? null;
	const source = print.local?.source;
	const part = source ? `${source.design} v${source.version}` : print.facts.file;
	return Card(h, {
		key: job,
		props: { job, saved },
		onEmit: {
			Discuss: () =>
				Message.ClickedDiscuss({
					chat,
					text: `About my print of ${part} on ${print.facts.printer} (queue-${print.queueItemId}): ${choices[saved!.result]}. ${saved!.note}`,
				}),
		},
	});
}
