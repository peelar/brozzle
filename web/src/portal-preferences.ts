import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { AgentChange, AgentChoices, AgentModel, AgentPick, Effort, ProviderSupport, ResolvedAgentPick } from "../../src/api.ts";
import { effortName, fitEffort, recommendedAgentModels } from "../../src/portable.ts";
import { attempt, notice, request, submit, wire } from "./portal-common.ts";
import { Icon } from "./ui.ts";

type Role = "chat" | "designer" | "fallback";
type Picks = { chat: ResolvedAgentPick; designer: ResolvedAgentPick; fallback: ResolvedAgentPick | null };
type SavePayload = { chat?: AgentChange; designer?: AgentChange; fallback?: AgentChange | null };

const encodeModel = (provider: string, model: string) => `${provider}/${model}`;
const decodeModel = (value: string): { provider: string; model: string } => {
	const sep = value.indexOf("/");
	return sep < 0 ? { provider: "", model: value } : { provider: value.slice(0, sep), model: value.slice(sep + 1) };
};
const sameModel = (a: { provider: string; model: string }, b: { provider: string; model: string }) => a.provider === b.provider && a.model === b.model;
const findModel = (models: readonly AgentModel[], provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id);

const ModelMessage = UiSchema.TaggedEnum({
	Loaded: { choices: wire<AgentChoices>(), saved: Schema.Boolean },
	Picked: { role: wire<Role>(), pick: wire<AgentPick>() },
	Save: {},
	Failed: { reason: Schema.String },
});
const ChatModels = Command.make("ChatModels", { args: { change: wire<SavePayload | null>() } }, ({ change }) =>
	attempt(
		async (signal) => ModelMessage.Loaded({ choices: await request<AgentChoices>(signal, "/api/chat-model", change), saved: !!change }),
		ModelMessage.Failed,
	),
);
/** What a role runs with once `pick` changes it: an effort the new model doesn't take moves to one it does. */
const changed = ({ models }: AgentChoices, from: ResolvedAgentPick, pick: AgentPick): ResolvedAgentPick => {
	const provider = pick.provider ?? from.provider;
	const model = pick.model ?? from.model;
	return { provider, model, effort: fitEffort(findModel(models, provider, model)?.efforts ?? ["off"], pick.effort ?? from.effort) };
};

/** Leave untouched fields alone, including saved choices the studio can't currently resolve. */
function edits(choices: AgentChoices, picks: Picks): SavePayload | null {
	const change = (role: "chat" | "designer"): AgentChange | undefined => {
		const current = picks[role];
		const previous = choices[role];
		const builtIn = choices.builtIn[role];
		const modelChanged = !sameModel(current, previous);
		if (!modelChanged && current.effort === previous.effort) return undefined;
		const { provider, model } = current;
		const defaultEffort = changed(choices, builtIn, { provider, model }).effort;
		return {
			...(modelChanged && (sameModel(current, builtIn) ? { provider: "", model: "" } : { provider, model })),
			effort: current.effort === defaultEffort ? "" : current.effort,
		};
	};
	const { fallback } = picks;
	const previous = choices.fallback;
	const fallbackChanged = fallback && previous ? !sameModel(fallback, previous) || fallback.effort !== previous.effort : fallback !== previous;
	const chat = change("chat");
	const designer = change("designer");
	return chat || designer || fallbackChanged ? { ...(chat && { chat }), ...(designer && { designer }), ...(fallbackChanged && { fallback }) } : null;
}

export const Models = Html.component({
	name: "Models",
	message: ModelMessage,
	restore: false,
	model: Schema.Struct({
		choices: Schema.NullOr(wire<AgentChoices>()),
		/** What the form shows, saved or not. */
		picks: Schema.NullOr(wire<Picks>()),
		busy: Schema.Boolean,
		saved: Schema.Boolean,
		error: Schema.String,
	}),
}).make({
	init: ($) => $.set({ choices: null, picks: null, busy: false, saved: false, error: "" }).run(ChatModels.make({ change: null })),
	update: {
		Loaded: ($, { choices, saved }) =>
			$.evolve({ choices, picks: { chat: choices.chat, designer: choices.designer, fallback: choices.fallback }, saved, busy: false }),
		Picked: ($, { role, pick }) => {
			const { choices, picks } = $.model;
			if (!choices || !picks) return $.model;
			if (role === "fallback") {
				if (pick.model === "") return $.evolve({ picks: { ...picks, fallback: null }, saved: false });
				const base = picks.fallback ?? { provider: pick.provider ?? choices.chat.provider, model: pick.model ?? choices.chat.model, effort: "low" as Effort };
				return $.evolve({ picks: { ...picks, fallback: changed(choices, base, pick) }, saved: false });
			}
			return $.evolve({ picks: { ...picks, [role]: changed(choices, picks[role], pick) }, saved: false });
		},
		Save: ($) => {
			const { choices, picks, busy } = $.model;
			if (busy || !choices || !picks) return $.model;
			const change = edits(choices, picks);
			return change ? $.evolve({ busy: true, saved: false, error: "" }).run(ChatModels.make({ change })) : $.model;
		},
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { choices, picks, saved, busy, error }) => {
		if (!choices || !picks) return notice(h, error);
		const { models, builtIn } = choices;
		const recommended = recommendedAgentModels(models);
		const supports = (provider: string, use: keyof ProviderSupport) => choices.providers.some(({ id, supports }) => id === provider && supports[use]);
		const offers = {
			chat: recommended,
			designer: recommended.filter(({ provider }) => supports(provider, "design")),
			fallback: recommended.filter(({ provider }) => supports(provider, "fallback")),
		};
		const chatProvider = choices.providers.find(({ id }) => id === picks.chat.provider);
		const option = (value: string, label: string, chosen: string, isDefault = false, caption?: string) =>
			h.option
				.key(value)
				.attrs({ value, selected: value === chosen ? "" : undefined })
				.children(`${label}${isDefault ? " (default)" : ""}${caption ? ` · ${caption}` : ""}`);

		const pickable = (role: Role) => {
			const available = offers[role];
			const current = picks[role];
			if (role === "fallback" ? !current && (!available.length || models.length < 2) : !current?.model) return false;
			const model = current && findModel(models, current.provider, current.model);
			const efforts = model?.efforts ?? [];
			const defaultEffort = role !== "fallback" && current && changed(choices, builtIn[role], { provider: current.provider, model: current.model }).effort;
			const chosenValue = current ? encodeModel(current.provider, current.model) : "";
			const hasChoice = !!current && !!findModel(available, current.provider, current.model);
			const modelName = model?.name ?? current?.model ?? "None";
			const currentLabel = current && !hasChoice ? `${role}-current-model` : undefined;
			const multiProvider = new Set(available.map((m) => m.provider)).size > 1;
			const label = role === "chat" ? "Conversation" : role === "designer" ? "Design" : "Fallback";
			return h.div
				.key(role)
				.class("agent-pick")
				.children(
					h.div.class("model-role").children(Icon(h, role === "chat" ? "chat" : role === "designer" ? "designs" : "reload"), label),
					h.label.class("model-choice").children(
						h.strong.attr("id", currentLabel).children(modelName),
						h.span(
							model ? [model.providerName, model.textOnly ? "Text only" : model.recommendation?.caption].filter(Boolean).join(" · ") : "When tokens run out",
						),
						h.select
							.attrs({ name: role + "-model", "aria-label": label, "aria-describedby": currentLabel })
							.value(chosenValue)
							.disabled(role !== "fallback" && available.length <= Number(hasChoice))
							.on("change", ({ value }) => ModelMessage.Picked({ role, pick: value === "" ? { model: "" } : decodeModel(value) }))
							.children(
								role === "fallback" && option("", "None", chosenValue),
								available.length > 0 &&
									h.optgroup
										.key("recommended")
										.attr("label", "Recommended")
										.children(
											available.map((m) => {
												const isDefault = role !== "fallback" && m.provider === builtIn[role].provider && m.id === builtIn[role].model;
												const label = multiProvider ? `${m.name} · ${m.providerName}` : m.name;
												return option(encodeModel(m.provider, m.id), label, chosenValue, isDefault, m.recommendation?.caption);
											}),
										),
							),
					),
					current &&
						efforts.length > 1 &&
						h.label.class("model-choice").children(
							h.strong(effortName(current.effort)),
							h.span("Effort"),
							h.select
								.attrs({ name: role + "-effort", "aria-label": `${label} effort` })
								.on("change", ({ value }) => ModelMessage.Picked({ role, pick: { effort: value as Effort } }))
								.children(efforts.map((e) => option(e, effortName(e), current.effort, e === defaultEffort))),
						),
				);
		};

		return h.div.children(
			notice(h, error),
			h.section.children(
				h.form
					.attr("id", "chat-model")
					.on("submit", () => ModelMessage.Save())
					.children(
						h.div
							.class("settings-heading")
							.children(
								h.h2("Default models"),
								h.p.attr("role", "status").children(saved && "Saved."),
								submit(h, "Save", busy || !edits(choices, picks), false),
							),
						pickable("chat"),
						pickable("designer"),
						pickable("fallback"),
						!recommended.length && h.p("No recommended models are available from your connected providers."),
						recommended.length > 0 &&
							!offers.designer.length &&
							!offers.fallback.length &&
							picks.designer.model &&
							h.p("No recommended design or fallback models are available."),
						chatProvider && !chatProvider.supports.design && h.p(`${chatProvider.name} designs parts itself. It doesn’t use the design or fallback models.`),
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
	AskedDelete: { id: Schema.NullOr(Schema.String) },
	Typed: { draft: Schema.String },
	Change: { change: wire<Change>() },
	Failed: { reason: Schema.String },
});
const Remember = Command.make("UpdateMemories", { args: { change: wire<Change | null>() } }, ({ change }) =>
	attempt(async (signal) => {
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
		/** The memory whose deletion waits for a yes. */
		deleting: Schema.NullOr(Schema.String),
		draft: Schema.String,
		busy: Schema.Boolean,
		error: Schema.String,
	}),
}).make({
	init: ($) => $.set({ state: null, editing: null, deleting: null, draft: "", busy: false, error: "" }).run(Remember.make({ change: null })),
	update: {
		Loaded: ($, { state, keepDraft }) =>
			$.evolve({ state, busy: false, deleting: null, editing: keepDraft ? $.model.editing : null, draft: keepDraft ? $.model.draft : "" }),
		AskedDelete: ($, { id }) => $.evolve({ deleting: id, error: "" }),
		Edit: ($, { id }) => $.evolve({ editing: id, deleting: null, draft: $.model.state?.memories.find((item) => item.id === id)?.text ?? "", error: "" }),
		Typed: ($, { draft }) => $.evolve({ draft }),
		Change: ($, { change }) => ($.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Remember.make({ change }))),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, { state, editing, deleting, draft, busy, error }) => {
		if (!state) return notice(h, error);
		const { enabled, memories } = state;
		const doomed = memories.find((item) => item.id === deleting);
		const button = (name: keyof typeof icons, label: string, id = "", labeled = false) =>
			h.button
				.disabled(busy)
				.class(labeled ? "button primary" : "icon-button")
				.attrs({ type: "button", "data-do": "memory-" + name, "aria-label": labeled ? undefined : label, title: labeled ? undefined : label })
				.on("click", name === "delete" ? MemoryMessage.AskedDelete({ id }) : MemoryMessage.Edit({ id }))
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
			h.section.children(
				h.div.class("settings-heading").children(
					h.h2("Use memories"),
					h.button
						.class("switch")
						.disabled(busy)
						.attrs({ type: "button", role: "switch", "aria-label": "Use memories", "aria-checked": enabled ? "true" : "false" })
						.on("click", MemoryMessage.Change({ change: { action: "toggle", enabled: !enabled } })),
				),
				h.p
					.class("meta")
					.children(
						enabled
							? "Brozzle remembers your preferences and can search past chats, including archived ones. Your AI provider can see relevant messages, pictures and print outcomes."
							: "Brozzle won’t save preferences or look up past chats and prints. Your history stays here.",
					),
			),
			h.section.children(
				h.div
					.class("settings-heading")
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
				!memories.length && editing === null && [h.p.class("meta").children("No saved memories yet."), button("add", "Add first memory", "", true)],
			),
			doomed &&
				h.dialog
					.key("delete-" + doomed.id)
					.class("memory-dialog")
					.attr("aria-labelledby", "memory-delete-title")
					.modal(true)
					.on("cancel", () => MemoryMessage.AskedDelete({ id: null }))
					.on("close", () => MemoryMessage.AskedDelete({ id: null }))
					.children(
						h.h2.attr("id", "memory-delete-title").children("Delete this memory?"),
						h.p.class("memory-quote").children(`“${doomed.text}”`),
						h.div.class("actions").children(
							h.button
								.class("button danger")
								.disabled(busy)
								.attrs({ type: "button" })
								.on("click", MemoryMessage.Change({ change: { action: "delete", id: doomed.id } }))
								.children("Delete"),
							h.button
								.class("button")
								.attrs({ type: "button", autofocus: "" })
								.on("click", MemoryMessage.AskedDelete({ id: null }))
								.children("Cancel"),
						),
					),
		);
	},
});
