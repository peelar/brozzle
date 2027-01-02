import { Effect, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Combobox, Dialog } from "effect/ui/kit";
import type { AgentModel } from "../../src/api.ts";
import { recommendedAgentModels } from "../../src/portable.ts";
import { wire } from "./studio.ts";
import { Icon } from "./ui.ts";

const Message = UiSchema.TaggedEnum({ Opened: { open: Schema.Boolean }, Typed: { query: Schema.String }, Picked: { value: Schema.String } });
const Events = UiSchema.TaggedEnum({ Picked: { provider: Schema.String, model: Schema.String } });
const keyOf = (provider: string, model: string) => `${provider}/${model}`;
const NONE = "none";

// The kit's inline list resolves highlighted IDs from the document. Settings mounts in a shadow root.
const RevealHighlighted = Mount.makeStream(
	"RevealHighlightedModel",
	{ args: { value: Schema.NullOr(Schema.String) } },
	(list: HTMLDivElement, initial, changes) =>
		Stream.concat(Stream.make(initial), changes).pipe(
			Stream.tap(({ value }) =>
				Effect.sync(() => {
					if (value !== null) list.querySelector(`[data-model="${CSS.escape(value)}"]`)?.scrollIntoView({ block: "nearest" });
				}),
			),
			Stream.drain,
		),
);

export const ModelPicker = Html.component({
	name: "ModelPicker",
	props: Schema.Struct({
		models: wire<readonly AgentModel[]>(),
		current: wire<{ provider: string; model: string } | null>(),
		builtIn: wire<{ provider: string; model: string } | null>(),
		label: Schema.String,
		inline: Schema.Boolean,
		allowNone: Schema.Boolean,
	}),
	model: Schema.Struct({ open: Schema.Boolean, query: Schema.String }),
	message: Message,
	events: Events,
	restore: false,
}).make({
	init: () => ({ open: false, query: "" }),
	update: {
		Opened: ($, { open }) => $.evolve({ open, query: "" }),
		Typed: ($, { query }) => $.evolve({ query }),
		Picked: ($, { value }) => {
			const model = $.props.models.find(({ provider, id }) => keyOf(provider, id) === value);
			if (!model && (value !== NONE || !$.props.allowNone)) return $.model;
			return $.evolve({ open: false, query: "" }).emit(Events.Picked({ provider: model?.provider ?? "", model: model?.id ?? "" }));
		},
	},
	view: (h, { open, query }) => {
		const { models, current, builtIn, label, inline, allowNone } = h.props;
		const selected = current ? keyOf(current.provider, current.model) : NONE;
		const selectedModel = models.find(({ provider, id }) => keyOf(provider, id) === selected);
		const defaultKey = builtIn && keyOf(builtIn.provider, builtIn.model);
		const selectedName = selectedModel?.name ?? current?.model ?? "None";
		const recommended = recommendedAgentModels(models);
		const ordered = [
			...recommended,
			...models.filter(({ recommendation }) => !recommendation).sort((a, b) => a.name.localeCompare(b.name) || a.providerName.localeCompare(b.providerName)),
		];
		const byKey = new Map(ordered.map((model) => [keyOf(model.provider, model.id), model]));
		const items = ordered.map(({ provider, id, name, recommendation }) => ({
			value: keyOf(provider, id),
			label: name,
			group: recommendation ? "Recommended" : recommended.length ? "Other models" : "All models",
		}));
		if (allowNone) items.push({ value: NONE, label: "None", group: "" });
		const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
		const filteredItems = items.filter(({ value, label }) => {
			const model = byKey.get(value);
			const text = `${label} ${model?.providerName ?? ""} ${value}`.toLowerCase();
			return words.every((word) => text.includes(word));
		});

		const catalog = () =>
			Combobox(h, {
				props: { open: false, inline: true, inputValue: query, items, filteredItems, value: selected, autoHighlight: true, form: "", virtualized: !inline },
				onEmit: {
					RequestedOpen: () => undefined,
					RequestedClose: () => undefined,
					RequestedInputValue: ({ inputValue }) => Message.Typed({ query: inputValue }),
					Picked: ({ value }) => (typeof value === "string" ? Message.Picked({ value }) : undefined),
					Highlighted: () => undefined,
					Settled: () => undefined,
				},
				view: (picker) => {
					const results = h.div.class("model-results").attr("style", inline ? `--model-rows: ${items.length}` : undefined);
					return h.div.class("model-catalog").children(
						h.div
							.class("model-search")
							.children(
								Icon(h, "search"),
								picker.input(h.input.attrs({ "aria-label": "Search models", placeholder: "Search models", enterkeyhint: "search", form: "" })),
							),
						picker.empty(h.div.class("model-catalog-empty")).children("No matching models."),
						(inline ? results : results.onMount(RevealHighlighted({ value: picker.highlighted }))).children(
							picker.list(h.div.attr("aria-label", "Models")).children(
								picker.groups.map(({ key: group = "", items }) =>
									picker.group({ element: h.div.key(group), group }).children(
										group && picker.groupLabel({ element: h.div.class("model-group-label"), group }).children(group),
										items.map(({ value, label }) => {
											const model = byKey.get(value);
											return picker
												.item({ element: h.div.class("model-result").attr("data-model", value), value })
												.children(
													h.span.class("model-result-check").children(value === selected && Icon(h, "check")),
													h.span
														.class("model-result-label")
														.children(
															h.strong(label),
															model &&
																h.span(
																	[model.providerName, value === defaultKey && "Default", model.textOnly ? "Text only" : model.recommendation?.caption]
																		.filter(Boolean)
																		.join(" · "),
																),
														),
												);
										}),
									),
								),
							),
						),
					);
				},
			});
		if (inline) return catalog();
		return Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => Message.Opened({ open: true }),
				RequestedClose: () => Message.Opened({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.div
					.class("model-picker")
					.children(
						dialog
							.trigger(h.button.class("model-choice").attrs({ "aria-label": label, "aria-description": selectedName }))
							.children(
								h.strong(selectedName),
								h.span(
									selectedModel
										? [selectedModel.providerName, selectedModel.textOnly ? "Text only" : selectedModel.recommendation?.caption].filter(Boolean).join(" · ")
										: "When tokens run out",
								),
							),
						dialog
							.portal(h.div)
							?.children(
								dialog.backdrop(h.div.class("model-picker-backdrop")),
								dialog
									.viewport(h.div.class("model-picker-viewport"))
									.children(
										dialog
											.popup(h.div.class("model-picker-popup"))
											.children(
												dialog.title(h.h2).children(`${label} model`),
												dialog.close(h.button.class("icon-button model-picker-close").attr("aria-label", "Close")).children(Icon(h, "close")),
												open && catalog(),
											),
									),
							),
					),
		});
	},
});
