// The designs by how they look, to draw on one or add it to the message.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog } from "effect/ui/kit";
import type { Design, MessageReference } from "../../src/api.ts";
import { finder } from "./projects.ts";
import { isLocal } from "./store.ts";
import { wire } from "./studio.ts";
import { DesignPicture, Icon } from "./ui.ts";
import { versionOf } from "./versions.ts";

/** More than a phone shows at once. */
const MANY = 9;

const Message = UiSchema.TaggedEnum({ Picked: { id: Schema.String }, Searched: { query: Schema.String }, Closed: {}, ClickedDraw: {}, ClickedAdd: {} });
const Events = UiSchema.TaggedEnum({ Closed: {}, Drew: { design: Schema.String }, Added: { design: wire<Design>() } });

type Props = { designs: readonly Design[]; own: readonly string[] };
/** Those of the chat first, the latest first, then the rest. */
const shownOf = ({ designs, own }: Props, query: string) => {
	const matches = finder(query);
	const first = own.flatMap((id) => designs.find((design) => design.id === id) ?? []);
	return [...first, ...designs.filter((design) => !first.includes(design))].filter(({ name }) => matches(name));
};
/** A design that the search hides isn't acted on. */
const chosenOf = (props: Props, { picked, query }: { picked: string | null; query: string }) => shownOf(props, query).find(({ id }) => id === picked);

/** Open for as long as it is shown. */
export const DesignPicker = Html.component({
	name: "DesignPicker",
	/** `own` are the ids of the chat's designs, the latest first. `references` are in the message already. */
	props: Schema.Struct({ designs: wire<readonly Design[]>(), own: Schema.Array(Schema.String), references: wire<readonly MessageReference[]>() }),
	model: Schema.Struct({ picked: Schema.NullOr(Schema.String), query: Schema.String }),
	message: Message,
	events: Events,
	restore: false,
}).make({
	init: ($) => ({ picked: $.props.own[0] ?? null, query: "" }),
	update: {
		Picked: ($, { id }) => $.evolve({ picked: id }),
		Searched: ($, { query }) => $.evolve({ query }),
		Closed: ($) => $.emit(Events.Closed()),
		ClickedDraw: ($) => {
			const design = chosenOf($.props, $.model);
			return design ? $.emit(Events.Drew({ design: design.id })) : $.model;
		},
		ClickedAdd: ($) => {
			const design = chosenOf($.props, $.model);
			return design ? $.emit(Events.Added({ design })) : $.model;
		},
	},
	view: (h, model) => {
		const { designs, references } = h.props;
		const shown = shownOf(h.props, model.query);
		const chosen = chosenOf(h.props, model);
		const isAdded = !!chosen && references.some(({ kind, id, version }) => kind === "design" && id === chosen.id && version === versionOf(chosen).number);
		const isFull = !!chosen && !isLocal(chosen.id) && !isAdded && references.length >= 6;
		return Dialog(h, {
			props: { open: true },
			onEmit: { RequestedOpen: () => undefined, RequestedClose: () => Message.Closed(), Settled: () => undefined },
			view: (dialog) =>
				dialog.portal(h.div)?.children(
					dialog.backdrop(h.div.class("backdrop")),
					dialog.viewport(h.div.class("viewport")).children(
						dialog.popup(h.div.class("popup design-picker")).children(
							dialog.title(h.h2.class("tag")).children("Designs"),
							dialog.close(h.button.class("icon-button popup-close").attr("aria-label", "Close")).children(Icon(h, "close")),
							designs.length > MANY &&
								h.div
									.class("project-search")
									.attr("role", "search")
									.children(
										Icon(h, "search"),
										h.input
											.attrs({ type: "text", enterkeyhint: "search", autocomplete: "off", "aria-label": "Search designs", placeholder: "Search designs" })
											.value(model.query)
											.on("input", ({ value }) => Message.Searched({ query: value })),
									),
							h.div
								.class("design-tiles")
								.attrs({ role: "group", "aria-label": "Designs" })
								.children(
									shown.map((design, index) => {
										const { number, pictures } = versionOf(design);
										const tile = h.button
											.key(design.id)
											.class("plate-tile")
											.attrs({ type: "button", "aria-pressed": `${design === chosen}` })
											.on("click", () => Message.Picked({ id: design.id }));
										// Not the search, which would bring up a phone's keyboard.
										return (index === 0 ? dialog.initialFocus(tile) : tile).children(
											DesignPicture(h, pictures[0] ?? null),
											h.span(design.name),
											h.span.class("meta").children(`v${number}${isLocal(design.id) ? " · In this browser" : ""}`),
										);
									}),
								),
							!shown.length && h.p.class("meta").attr("role", "status").children(`Nothing here is called “${model.query.trim()}”.`),
							isFull && h.p.class("meta").attr("role", "status").children("Remove a reference to add another."),
							h.div.class("actions").children(
								Button(h, { onPress: Message.ClickedDraw(), props: { disabled: !chosen } })
									.class("button primary")
									.children(Icon(h, "markup"), "Draw on it"),
								Button(h, { onPress: Message.ClickedAdd(), props: { disabled: !chosen || isAdded || isFull } })
									.class("button")
									.children(isAdded ? "In the message" : "Add to message"),
							),
						),
					),
				) ?? h.div.class("hidden"),
		});
	},
});
