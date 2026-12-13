import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import type { Design } from "../../src/api.ts";
import { AppRoute, Message, StudioDef, wire } from "./studio.ts";
import { Blank, date, Failed, Icon, IconButton, Picture, size } from "./ui.ts";

const KIND = { "one-off": "One-off", product: "Product" } as const;

const PageMessage = UiSchema.TaggedEnum({
	SelectedVersion: { number: Schema.Number },
	SelectedPicture: { index: Schema.Number },
	RequestedZoom: { open: Schema.Boolean },
	ClickedDiscuss: { number: Schema.Number },
});
const PageEvents = UiSchema.TaggedEnum({ Discussed: { text: Schema.String } });

const DesignPage = Html.component({
	name: "DesignPage",
	props: Schema.Struct({ design: wire<Design>(), version: Schema.optional(Schema.Number) }),
	/** The view stays when the version changes, so the same side of two versions can be compared. */
	model: Schema.Struct({ picture: Schema.Number, zoomed: Schema.Boolean }),
	message: PageMessage,
	events: PageEvents,
	restore: false,
}).make({
	init: () => ({ picture: 0, zoomed: false }),
	update: {
		SelectedVersion: ($, { number }) =>
			$.run(Router.patchSearch(AppRoute, AppRoute.Design({ params: { id: $.props.design.id }, search: {} }), { v: number }).pipe(Command.asNoop)),
		SelectedPicture: ($, { index }) => $.evolve({ picture: index }),
		RequestedZoom: ($, { open }) => $.evolve({ zoomed: open }),
		ClickedDiscuss: ($, { number }) => $.emit(PageEvents.Discussed({ text: `About ${$.props.design.name} v${number} (${$.props.design.id}): ` })),
	},
	view: (h, model) => {
		const { design } = h.props;
		const found = design.versions.findIndex(({ number }) => number === h.props.version);
		const at = Math.max(found, 0);
		const version = design.versions[at]!;
		const older = design.versions[at + 1];
		const newer = design.versions[at - 1];
		const index = Math.min(model.picture, version.pictures.length - 1);
		const picture = version.pictures[index];
		const step = (icon: "back" | "next", label: string, target: typeof older) =>
			IconButton(h, { icon, label, disabled: !target, onPress: PageMessage.SelectedVersion({ number: target?.number ?? 0 }) });
		return h.main.class("page design").children(
			h.header.class("bar").children(
				h.a.class("icon-button").attrs({ href: AppRoute.Designs.href(), "aria-label": "All designs", title: "All designs" }).children(Icon(h, "back")),
				h.h1.class("tag").children(design.name),
				h.span.class("gap"),
				IconButton(h, { icon: "chat", label: "Discuss in chat", onPress: PageMessage.ClickedDiscuss({ number: version.number }) }),
			),
			h.div.class("stage").children(
				Dialog(h, {
					props: { open: model.zoomed },
					onEmit: {
						RequestedOpen: () => PageMessage.RequestedZoom({ open: true }),
						RequestedClose: () => PageMessage.RequestedZoom({ open: false }),
						Settled: () => undefined,
					},
					view: (dialog) =>
						h.div.children(
							dialog.trigger(h.button.class("stage-picture").attr("aria-label", "Enlarge the picture")).children(Picture(h, picture)),
							dialog.portal(h.div)?.children(
								dialog.backdrop(h.div.class("backdrop dark")),
								dialog.viewport(h.div.class("viewport")).children(
									dialog.popup(h.div.class("zoom")).children(
										dialog.title(h.h2.class("hidden")).children(`${design.name} v${version.number}`),
										Picture(h, picture),
										dialog.close(h.button.class("icon-button").attr("aria-label", "Close")).children(Icon(h, "close")),
									),
								),
							),
						),
				}),
				h.div.class("thumbs").children(
					version.pictures.map((src, i) =>
						h.button
							.key(`${i}`)
							.class("thumb")
							.attrs({ type: "button", "aria-label": `View ${i + 1} of ${version.pictures.length}`, "aria-pressed": `${i === index}` })
							.on("click", PageMessage.SelectedPicture({ index: i }))
							.children(h.img.attrs({ src, alt: "" })),
					),
				),
			),
			h.section.class("version").attr("aria-label", "Selected version").children(
				h.div.class("stepper").children(
					h.div.class("stepper-nav").children(
						step("back", "Older version", older),
						h.h2.class("stencil").attr("aria-live", "polite").children(`v${version.number}`),
						step("next", "Newer version", newer),
					),
					h.span.class("gap"),
					// `download` keeps the router from treating these as pages.
					h.a.class("button").attrs({ href: version.source, download: "", "aria-label": "Download source" }).children(Icon(h, "code"), "Source"),
					h.a.class("button primary").attrs({ href: version.stl, download: "", "aria-label": "Download STL" }).children(Icon(h, "download"), "STL"),
				),
				h.p.class("version-note").children(version.note),
				h.p.class("meta").children(h.span(size(version.size)), h.span(date(version.createdAt)), h.span(KIND[design.kind])),
			),
			design.versions.length > 1 &&
				h.ol.class("versions").attrs({ "aria-label": "Versions", reversed: "" }).children(
					design.versions.map((other) =>
						h.li.key(`${other.number}`).children(
							h.button
								.attrs({ type: "button", "aria-current": other === version ? "true" : undefined })
								.on("click", PageMessage.SelectedVersion({ number: other.number }))
								.children(h.span.class("stencil").children(`v${other.number}`), h.span(other.note), h.span.class("meta").children(date(other.createdAt))),
						),
					),
				),
		);
	},
});

export const designsView = StudioDef.fragment((h) =>
	h.main.class("page").children(
		h.header.class("bar").children(
			h.h1.class("tag").children("Designs"),
			h.span.class("gap"),
			IconButton(h, { icon: "plus", label: "New design", onPress: Message.ClickedNewDesign() }),
		),
		AsyncResult.match(h.queries.designs, {
			onInitial: () => h.ul.class("gallery").attrs({ "aria-busy": "true", "aria-label": "Loading designs" }),
			onFailure: () => Failed(h, "The designs couldn't be loaded.", Message.ClickedReload()),
			onSuccess: ({ value }) =>
				value.length === 0
					? Blank(h, "No designs yet", "Ask the designer for a part to start your collection.")
					: h.ul.class("gallery").children(
							value.map((design) =>
								h.li.key(design.id).children(
									h.a.attr("href", AppRoute.Design.href({ params: { id: design.id } })).children(
										Picture(h, design.versions[0]!.pictures[0]),
										h.span.class("gallery-name").children(design.name),
										h.span.class("stencil").children(`v${design.versions[0]!.number}`),
									),
								),
							),
						),
		}),
	),
);

export const designView = StudioDef.fragment((h, id: string, version: number | undefined) =>
	AsyncResult.match(h.queries.designs, {
		onInitial: () => h.main.class("page").attrs({ "aria-busy": "true", "aria-label": "Loading the design" }),
		onFailure: () => h.main.class("page").children(Failed(h, "The design couldn't be loaded.", Message.ClickedReload())),
		onSuccess: ({ value }) => {
			const design = value.find((design) => design.id === id);
			return design
				? DesignPage(h, {
						key: id,
						props: { design, ...(version !== undefined && { version }) },
						onEmit: { Discussed: ({ text }) => Message.ClickedDiscuss({ text }) },
					})
				: h.main.class("page").children(
						Blank(h, "Design missing", "This design is gone.", [h.a.class("button").attr("href", AppRoute.Designs.href()).children("All designs")]),
					);
		},
	}),
);
