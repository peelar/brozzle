import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { BoardItem, Instructions, Print, PrintOutcome } from "../../src/api.ts";
import { Message, request, wire } from "./studio.ts";
import { Actions, IconButton } from "./ui.ts";

export const outcomeLabels = { worked: "Worked", change: "Needs a change", failed: "Print failed" };
const hints = { worked: "What worked well?", change: "What would you change?", failed: "What went wrong?" };
/** What the card asks about: a print, or putting the parts together, where `job` is the instructions. */
const ABOUT = {
	print: { name: "Print outcome", ask: "How did it turn out?", labels: outcomeLabels, hints, save: "Save outcome" },
	assembly: {
		name: "How it went together",
		ask: "Did it go together?",
		labels: { worked: "Went together", change: "Needs a change" },
		hints: { ...hints, change: "What didn’t fit?" },
		save: "Save",
	},
};
const Outcome = wire<PrintOutcome | null>();
const Action = UiSchema.TaggedEnum({
	Pick: { result: wire<PrintOutcome["result"]>() },
	Typed: { note: Schema.String },
	Keep: {},
	Close: {},
	Saved: {},
	Save: { outcome: Outcome },
	Failed: { error: Schema.String },
	Discuss: { pickPhotos: Schema.optional(Schema.Boolean) },
});
const Events = UiSchema.TaggedEnum({ Discuss: { pickPhotos: Schema.optional(Schema.Boolean) }, Saved: {} });
const Save = Command.make(
	"RecordOutcome",
	{ args: { job: Schema.String, previous: Outcome, outcome: Outcome, assembly: Schema.Boolean } },
	({ assembly, ...body }) =>
		(assembly
			? request("instructions/result", { id: body.job, result: body.outcome?.result ?? null, note: body.outcome?.note ?? "" })
			: request("outcomes", body)
		).pipe(Effect.match({ onSuccess: () => Action.Saved(), onFailure: (error) => Action.Failed({ error }) })),
);
/** Inside a list that scrolls by itself, as the steps of instructions do on a desktop, the form would open out of sight. */
const Reveal = Mount.make("RevealOutcome", {}, (actions: HTMLElement) =>
	Effect.sync(() => {
		(actions.parentElement ?? actions).scrollIntoView({ block: "nearest" });
		return Component.noop;
	}),
);

const Card = Html.component({
	name: "PrintOutcome",
	props: Schema.Struct({
		job: Schema.String,
		saved: Outcome,
		troubleshoot: Schema.Boolean,
		version: Schema.optional(Schema.Number),
		assembly: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ draft: Outcome, previous: Outcome, busy: Schema.Boolean, error: Schema.String }),
	message: Action,
	events: Events,
	restore: false,
}).make({
	init: () => ({ draft: null, previous: null, busy: false, error: "" }),
	update: {
		Pick: ($, { result }) =>
			$.evolve({
				draft: {
					result,
					note: $.model.draft?.note ?? $.props.saved?.note ?? "",
					...(result !== "failed" && ($.model.draft ?? $.props.saved)?.inUse && { inUse: true as const }),
				},
				previous: $.model.draft ? $.model.previous : $.props.saved,
			}),
		Keep: ($) => {
			const { result, note, inUse } = $.model.draft!;
			return $.evolve({ draft: { result, note, ...(!inUse && { inUse: true as const }) } });
		},
		Typed: ($, { note }) => $.evolve({ draft: { ...$.model.draft!, note } }),
		Close: ($) => $.evolve({ draft: null, previous: null, busy: false, error: "" }),
		Saved: ($) => $.evolve({ draft: null, previous: null, busy: false, error: "" }).emit(Events.Saved()),
		Save: ($, { outcome }) =>
			$.model.busy
				? $.model
				: $.evolve({ busy: true, error: "" }).run(Save.make({ job: $.props.job, previous: $.model.previous, outcome, assembly: !!$.props.assembly })),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
		Discuss: ($, { pickPhotos }) => $.emit(Events.Discuss({ pickPhotos })),
	},
	view: (h, { draft, previous, busy, error }) => {
		const { saved, troubleshoot, assembly } = h.props;
		const about = ABOUT[assembly ? "assembly" : "print"];
		const labels: Partial<Record<PrintOutcome["result"], string>> = about.labels;
		const help =
			troubleshoot &&
			!draft &&
			Actions(
				h,
				h.button.class("button").on("click", Action.Discuss({})).children("Troubleshoot"),
				h.button
					.class("text-button")
					.on("click", Action.Discuss({ pickPhotos: true }))
					.children("With photo"),
			);
		const answers = (outcome: PrintOutcome) =>
			Actions(
				h,
				h.button
					.class("button primary")
					.disabled(busy)
					.on("click", Action.Save({ outcome }))
					.children(busy ? "Saving…" : about.save),
				h.button.class("text-button").disabled(busy).on("click", Action.Close()).children("Cancel"),
			);
		const card = h.div.class("outcome").attr("role", "group").attr("aria-label", about.name);
		if (saved && !draft)
			return card.children(
				h.div.class("outcome-summary").children(
					h.strong.attr("data-result", saved.result).children(labels[saved.result] ?? ""),
					!troubleshoot && h.button.class("text-button").on("click", Action.Discuss({})).children("Discuss"),
					h.button
						.class("text-button")
						.on("click", Action.Pick({ result: saved.result }))
						.children("Edit"),
				),
				saved.inUse && h.p.class("meta").children(`In use · v${h.props.version}`),
				saved.note && h.p(saved.note),
				help,
			);
		return card.children(
			h.div
				.class("card-head")
				.children(
					h.strong(about.ask),
					draft && previous && IconButton(h, { icon: "trash", label: "Forget this outcome", disabled: busy, onPress: Action.Save({ outcome: null }) }),
				),
			h.div.class("outcome-options").children(
				(Object.keys(about.labels) as PrintOutcome["result"][]).map((result) =>
					h.button
						.key(result)
						.class("button")
						.disabled(busy)
						.attr("aria-pressed", draft?.result === result ? "true" : "false")
						.on("click", Action.Pick({ result }))
						.children(labels[result] ?? ""),
				),
			),
			help,
			draft && [
				h.textarea
					.attrs({ rows: "2", maxlength: "500", "aria-label": "Outcome note", placeholder: about.hints[draft.result] + " (optional)" })
					.value(draft.note)
					.disabled(busy)
					.on("input", ({ value }) => Action.Typed({ note: value })),
				h.props.version !== undefined &&
					draft.result !== "failed" &&
					h.label.class("check").children(
						h.input
							.attrs({ type: "checkbox" })
							.disabled(busy)
							.checked(!!draft.inUse)
							.on("change", () => Action.Keep()),
						`I’m using this print of v${h.props.version}`,
					),
				!assembly && h.p.class("meta").children("Brozzle can recall this across chats when memories are on."),
				error && h.p.class("note-error").attr("role", "alert").children(error),
				assembly ? answers(draft).onMount(Reveal()) : answers(draft),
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
		props: { job, saved, troubleshoot, ...(print.finished?.state === "completed" && source && { version: source.version }) },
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

/** Asked after the last step of assembly instructions. `discuss` takes what was said to a chat. */
export function assemblyCard<M>(h: Html.H<M>, guide: Instructions, discuss: (text: string) => M) {
	const saved = guide.result ? { result: guide.result.result, note: guide.result.note } : null;
	const text = `About putting ${guide.title} v${guide.version} together: ${saved ? `${ABOUT.assembly.labels[saved.result]}. ${saved.note}` : ""}`;
	return Card(h, {
		key: guide.id,
		props: { job: guide.id, saved, troubleshoot: false, assembly: true },
		// The instructions come back by themselves.
		onEmit: { Discuss: () => discuss(text), Saved: () => undefined },
	});
}
