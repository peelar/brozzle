import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { BoardItem, Print, PrintOutcome } from "../../src/api.ts";
import { Message, request, wire } from "./studio.ts";

export const outcomeLabels = { worked: "Worked", change: "Needs a change", failed: "Print failed" };
const hints = { worked: "What worked well?", change: "What would you change?", failed: "What went wrong?" };
const Outcome = wire<PrintOutcome | null>();
const Action = UiSchema.TaggedEnum({
	Pick: { result: wire<PrintOutcome["result"]>() },
	Typed: { note: Schema.String },
	Close: {},
	Saved: {},
	Save: { outcome: Outcome },
	Failed: { error: Schema.String },
	Discuss: { pickPhotos: Schema.optional(Schema.Boolean) },
});
const Events = UiSchema.TaggedEnum({ Discuss: { pickPhotos: Schema.optional(Schema.Boolean) }, Saved: {} });
const Save = Command.make("RecordOutcome", { args: { job: Schema.String, previous: Outcome, outcome: Outcome } }, (body) =>
	request("outcomes", body).pipe(Effect.match({ onSuccess: () => Action.Saved(), onFailure: (error) => Action.Failed({ error }) })),
);

const Card = Html.component({
	name: "PrintOutcome",
	props: Schema.Struct({ job: Schema.String, saved: Outcome, troubleshoot: Schema.Boolean }),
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
		Saved: ($) => $.evolve({ draft: null, previous: null, busy: false, error: "" }).emit(Events.Saved()),
		Save: ($, { outcome }) =>
			$.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Save.make({ job: $.props.job, previous: $.model.previous, outcome })),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
		Discuss: ($, { pickPhotos }) => $.emit(Events.Discuss({ pickPhotos })),
	},
	view: (h, { draft, previous, busy, error }) => {
		const { saved, troubleshoot } = h.props;
		const help =
			troubleshoot &&
			!draft &&
			h.div.class("actions").children(
				h.button.class("button").on("click", Action.Discuss({})).children("Troubleshoot"),
				h.button
					.class("text-button")
					.on("click", Action.Discuss({ pickPhotos: true }))
					.children("With photo"),
			);
		const card = h.div.class("outcome").attr("role", "group").attr("aria-label", "Print outcome");
		if (saved && !draft)
			return card.children(
				h.div.class("outcome-summary").children(
					h.strong.attr("data-result", saved.result).children(outcomeLabels[saved.result]),
					!troubleshoot && h.button.class("text-button").on("click", Action.Discuss({})).children("Discuss"),
					h.button
						.class("text-button")
						.on("click", Action.Pick({ result: saved.result }))
						.children("Edit"),
				),
				saved.note && h.p(saved.note),
				help,
			);
		return card.children(
			h.strong("How did it turn out?"),
			h.div.class("outcome-options").children(
				(Object.keys(outcomeLabels) as (keyof typeof outcomeLabels)[]).map((result) =>
					h.button
						.key(result)
						.class("button")
						.disabled(busy)
						.attr("aria-pressed", draft?.result === result ? "true" : "false")
						.on("click", Action.Pick({ result }))
						.children(outcomeLabels[result]),
				),
			),
			help,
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
	const troubleshoot = saved ? saved.result === "failed" : print.finished?.state === "failed";
	const text = troubleshoot
		? `Help me troubleshoot print job ${job}: ${part} on ${print.facts.printer}. ${saved?.note || "What should I check first?"}`
		: `About my print of ${part} on ${print.facts.printer} (queue-${print.queueItemId}): ${saved ? `${outcomeLabels[saved.result]}. ${saved.note}` : ""}`;
	return Card(h, {
		key: job,
		props: { job, saved, troubleshoot },
		onEmit: {
			Discuss: ({ pickPhotos }) => Message.ClickedDiscuss({ chat, text, pickPhotos }),
			// The chat's print jobs come back by themselves.
			Saved: () => undefined,
		},
	});
}

/** For a print in the history that no chat's print job holds, such as one started outside Brozzle. */
export function recordOutcomeCard(h: Html.H<typeof Message.Type>, item: BoardItem & { record: NonNullable<BoardItem["record"]> }) {
	const job = `record-${item.record.id}`;
	const saved = item.record.outcome;
	const troubleshoot = saved ? saved.result === "failed" : item.state === "failed";
	const where = `${item.title}${item.printer ? ` on ${item.printer}` : ""}${item.record.outside ? ", started outside Brozzle" : ""}`;
	const text = troubleshoot
		? `Help me troubleshoot the print ${where}. ${[item.note, saved?.note].filter(Boolean).join(". ") || "What should I check first?"}`
		: `About my print ${where}: ${saved ? `${outcomeLabels[saved.result]}. ${saved.note}` : ""}`;
	return Card(h, {
		key: job,
		props: { job, saved, troubleshoot },
		onEmit: {
			Discuss: ({ pickPhotos }) => Message.ClickedDiscuss({ text, pickPhotos }),
			// Done reads it from the board, which doesn't hear of the change by itself.
			Saved: () => Message.ClickedReload(),
		},
	});
}
