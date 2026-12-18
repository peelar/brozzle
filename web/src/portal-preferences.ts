import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { attempt, notice, request, submit, wire } from "./portal-common.ts";

type Choice = {
	models: { id: string; name: string }[];
	model: string;
	defaultModel: string;
	designerModel: string;
	defaultDesignerModel: string;
	usingToken: boolean;
	apiModel?: string;
};
const Selection = Schema.Struct({ model: Schema.String, designerModel: Schema.String });
const ModelMessage = UiSchema.TaggedEnum({
	Loaded: { choice: wire<Choice>(), saved: Schema.Boolean },
	Save: { selection: Selection },
	Failed: { reason: Schema.String },
});
const ChatModels = Command.make("ChatModels", { args: { selection: Schema.NullOr(Selection) } }, ({ selection }) =>
	attempt(
		async (signal) => ModelMessage.Loaded({ choice: await request<Choice>(signal, "/api/chat-model", selection), saved: !!selection }),
		ModelMessage.Failed,
	),
);

export const Models = Html.component({
	name: "Models",
	message: ModelMessage,
	restore: false,
	model: Schema.Struct({ choice: Schema.NullOr(wire<Choice>()), busy: Schema.Boolean, saved: Schema.Boolean, error: Schema.String }),
}).make({
	init: ($) => $.set({ choice: null, busy: false, saved: false, error: "" }).run(ChatModels.make({ selection: null })),
	update: {
		Loaded: ($, { choice, saved }) => $.evolve({ choice, saved, busy: false }),
		Save: ($, { selection }) => ($.model.busy ? $.model : $.evolve({ busy: true, saved: false, error: "" }).run(ChatModels.make({ selection }))),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { choice, saved, busy, error }) => {
		if (!choice) return notice(h, error);
		const { models, model, designerModel, defaultModel, defaultDesignerModel, usingToken, apiModel } = choice;
		const choose = (name: string, chosen: string, fallback: string) =>
			h.select.attr("name", name).children(
				h.option.attr("value", "").children((models.find((m) => m.id === fallback)?.name ?? fallback) + " (default)"),
				models
					.filter((m) => m.id !== fallback)
					.map((m) =>
						h.option
							.key(m.id)
							.attrs({ value: m.id, selected: chosen === m.id ? "" : undefined })
							.children(m.name),
					),
			);
		return h.div.children(
			notice(h, error),
			h.div.attr("id", "conversation").children(
				h.form
					.attr("id", "chat-model")
					.on("submit", ({ fields }) => ModelMessage.Save({ selection: { model: fields.model, designerModel: fields.designerModel } }))
					.children(
						h.div.class("row").children(h.h2("Models"), submit(h, "Save", busy, false)),
						h.label.children("Conversation", choose("model", model, defaultModel)),
						h.label.children("Design", choose("designerModel", designerModel, defaultDesignerModel)),
						h.p
							.class("meta")
							.attr("role", "status")
							.children(
								saved && "Saved. ",
								usingToken
									? `Your API token uses ${apiModel} for both. These choices apply when you connect ChatGPT.`
									: "With your ChatGPT subscription. The conversation model applies to new and existing chats, the design model to the next part the designer starts.",
							),
					),
			),
		);
	},
});

type Memory = { id: string; text: string };
type Preferences = { enabled: boolean; memories: Memory[] };
type Change = { action: "toggle"; enabled: boolean } | { action: "delete"; id: string } | { action: "edit" | "add"; id: string; text: string };
const MemoryMessage = UiSchema.TaggedEnum({
	Loaded: { state: wire<Preferences>(), keepDraft: Schema.Boolean },
	Edit: { id: Schema.NullOr(Schema.String) },
	Typed: { draft: Schema.String },
	Change: { change: wire<Change>() },
	Failed: { reason: Schema.String },
	Cancelled: {},
});
const Remember = Command.make("UpdateMemories", { args: { change: wire<Change | null>() } }, ({ change }) =>
	attempt(async (signal) => {
		if (change?.action === "delete" && !confirm("Delete this memory from your workspace?")) return MemoryMessage.Cancelled();
		const state = await request<Preferences>(signal, "/api/memories", change);
		return MemoryMessage.Loaded({ state, keepDraft: change?.action === "toggle" });
	}, MemoryMessage.Failed),
);
const Focus = Mount.make("MemoryFocus", {}, (input: HTMLTextAreaElement) =>
	Effect.sync(() => {
		input.focus();
		return Component.noop;
	}),
);
const icons = {
	add: "M5 12h14M12 5v14",
	edit: "M4 20l5-1L20 8l-4-4L5 15zM13 7l4 4",
	delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
};
export const Memories = Html.component({
	name: "Memories",
	message: MemoryMessage,
	restore: false,
	model: Schema.Struct({
		state: Schema.NullOr(wire<Preferences>()),
		editing: Schema.NullOr(Schema.String),
		draft: Schema.String,
		busy: Schema.Boolean,
		error: Schema.String,
	}),
}).make({
	init: ($) => $.set({ state: null, editing: null, draft: "", busy: false, error: "" }).run(Remember.make({ change: null })),
	update: {
		Loaded: ($, { state, keepDraft }) => $.evolve({ state, busy: false, editing: keepDraft ? $.model.editing : null, draft: keepDraft ? $.model.draft : "" }),
		Edit: ($, { id }) => $.evolve({ editing: id, draft: $.model.state?.memories.find((item) => item.id === id)?.text ?? "", error: "" }),
		Typed: ($, { draft }) => $.evolve({ draft }),
		Change: ($, { change }) => ($.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Remember.make({ change }))),
		Cancelled: ($) => $.evolve({ busy: false }),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { state, editing, draft, busy, error }) => {
		if (!state) return notice(h, error);
		const { enabled, memories } = state;
		const button = (name: keyof typeof icons, label: string, id = "", labeled = false) =>
			h.button
				.disabled(busy)
				.class(labeled ? "button primary" : "icon-button")
				.attrs({ type: "button", "data-do": "memory-" + name, "aria-label": labeled ? undefined : label, title: labeled ? undefined : label })
				.on("click", name === "delete" ? MemoryMessage.Change({ change: { action: "delete", id } }) : MemoryMessage.Edit({ id }))
				.children(
					h.svg
						.attrs({
							width: "21",
							height: "21",
							viewBox: "0 0 24 24",
							fill: "none",
							stroke: "currentColor",
							"stroke-width": "2",
							"stroke-linecap": "round",
							"stroke-linejoin": "round",
							"aria-hidden": "true",
						})
						.children(h.path.attr("d", icons[name])),
					labeled && label,
				);
		const editor = (item?: Memory) =>
			h.form
				.key("editor")
				.attr("id", "memory-save")
				.on("submit", ({ fields }) => MemoryMessage.Change({ change: { action: item ? "edit" : "add", id: item?.id ?? "", text: fields.text } }))
				.children(
					h.label.children(
						item ? "Edit memory" : "New memory",
						h.textarea
							.attrs({ name: "text", required: "", maxlength: "240", rows: "3", placeholder: "I usually print in PETG with a 0.4 mm nozzle." })
							.onMount(Focus())
							.value(draft)
							.on("input", ({ value }) => MemoryMessage.Typed({ draft: value })),
					),
					h.div.class("actions", "memory-actions").children(
						submit(h, "Save memory", busy),
						h.button
							.class("button")
							.attr("type", "button")
							.on("click", MemoryMessage.Edit({ id: null }))
							.children("Cancel"),
					),
				);
		return h.div.children(
			notice(h, error),
			h.div.class("memory-mode").children(
				h.div.children(
					h.strong("Use memories"),
					h.p
						.class("meta")
						.children(
							enabled
								? "Brozzle remembers your preferences and can search past chats, including archived ones. Your AI provider can see relevant messages, pictures and print outcomes."
								: "Brozzle won’t save preferences or look up past chats and prints. Your history stays here.",
						),
				),
				h.button
					.class("switch")
					.disabled(busy)
					.attrs({ type: "button", role: "switch", "aria-label": "Use memories", "aria-checked": enabled ? "true" : "false" })
					.on("click", MemoryMessage.Change({ change: { action: "toggle", enabled: !enabled } })),
			),
			h.section.class("memories").children(
				h.div
					.class("memory-heading")
					.children(
						h.h2.children("Saved memories ", h.small(`${memories.length} / 24`)),
						editing === null && memories.length > 0 && memories.length < 24 && button("add", "Add memory"),
					),
				editing === "" && editor(),
				memories.map((item) =>
					editing === item.id
						? editor(item)
						: h.div
								.key(item.id)
								.class("memory-item")
								.children(h.span(item.text), editing === null && [button("edit", "Edit memory", item.id), button("delete", "Delete memory", item.id)]),
				),
				!memories.length && editing === null && button("add", "Add first memory", "", true),
			),
		);
	},
});
