// A design from outside: the one in a link, or a file picked here. Nothing is sent until it is saved.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FileDrop } from "effect/ui/kit";
import { Bench } from "./bench.ts";
import keyTag from "./key-tag.json" with { type: "json" };
import { MODEL_FILES } from "./cad.ts";
import { type Setup, wire } from "./studio.ts";
import { crumbs, PageHeader, Way } from "./trail.ts";
import { Icon } from "./ui.ts";

const OpenMessage = UiSchema.TaggedEnum({
	Picked: { file: Schema.instanceOf(File) },
	Rejected: {},
	Saved: { design: Schema.String, version: Schema.Number },
});
const OpenEvents = UiSchema.TaggedEnum({ Saved: { design: Schema.String, version: Schema.Number } });

export const OpenPage = Html.component({
	name: "OpenPage",
	props: Schema.Struct({ setup: wire<Setup>(), back: Way }),
	model: Schema.Struct({ from: Schema.NullOr(Schema.Union([Schema.Literal("link"), Schema.instanceOf(File)])), rejected: Schema.Boolean }),
	message: OpenMessage,
	events: OpenEvents,
	restore: false,
}).make({
	init: () => ({ from: typeof location !== "undefined" && location.hash.length > 1 ? ("link" as const) : null, rejected: false }),
	update: {
		Picked: ($, { file }) => $.evolve({ from: file, rejected: false }),
		Rejected: ($) => $.evolve({ rejected: true }),
		Saved: ($, saved) => $.emit(OpenEvents.Saved(saved)),
	},
	view: (h, { from, rejected }) =>
		from !== null
			? Bench(h, {
					key: "opened",
					props: {
						from: from === "link" ? from : { file: from },
						setup: h.props.setup,
						back: h.props.back,
						of: crumbs.design(h.props.setup.connected ? [] : null),
					},
					onEmit: { Saved: (saved) => OpenMessage.Saved(saved) },
				})
			: FileDrop(h, {
					props: { accept: MODEL_FILES, multiple: false },
					onEmit: { Picked: ({ files: [file] }) => (file ? OpenMessage.Picked({ file }) : undefined), Rejected: () => OpenMessage.Rejected() },
					view: (drop) =>
						drop.root(h.main.class("page")).children(
							PageHeader(h, {
								back: h.props.setup.connected ? h.props.back : undefined,
								of: h.props.setup.connected ? crumbs.projects() : [],
								title: "Open a design",
							}),
							h.div.class("open-drop", drop.dragOver && "over").children(
								Icon(h, "open"),
								h.p(
									"SolidCraft and shared designs keep their dimensions. STEP, STL and 3MF open as a plain shape. A 3MF with several plates prints one plate at a time.",
								),
								drop.trigger(h.button.class("button primary")).children("Choose a file"),
								!h.props.setup.connected &&
									h.button
										.class("button")
										.on("click", () => OpenMessage.Picked({ file: new File([JSON.stringify(keyTag)], "Key tag.json") }))
										.children("Try an editable key tag"),
								rejected &&
									h.p
										.class("note-error")
										.attr("role", "alert")
										.children(`Open one of ${MODEL_FILES.join(", ")}.`),
							),
						),
				}),
});
