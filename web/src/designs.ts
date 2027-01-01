import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AlertDialog, Button, Dialog, Popover } from "effect/ui/kit";
import type { Chat, Credit, Design, DirectPrinter, Project } from "../../src/api.ts";
import { fileNameOf } from "../../src/design-name.ts";
import { currentOf } from "../../src/history.ts";
import { printsOf } from "../../src/pieces.ts";
import { portable } from "../../src/portable.ts";
import { workspace } from "./account-panel.ts";
import { Bench } from "./bench.ts";
import { cadFor, readVersion } from "./cad.ts";
import { Fit } from "./fit.ts";
import { instructionsLink } from "./instructions.ts";
import { Checks } from "./checks.ts";
import { Impact } from "./impact.ts";
import { Editor } from "./editor.ts";
import { LinksDialog } from "./links.ts";
import { about, Forget, MarkUp, Still, takeStill } from "./markup.ts";
import { lastPreviewFailure, ModelView, PreviewFailure } from "./model-view.ts";
import { isInstalled } from "./notifications.ts";
import { lookOf, sceneFacts, SceneView, whereIn } from "./scene.ts";
import { holdersOf, PlaceDesign, orphansNote, restoreNote } from "./place-design.ts";
import { ShareDialog } from "./save.ts";
import { deleteLocal, isLocal } from "./store.ts";
import { AppRoute, availablePrinters, Message, Navigation, post, type Setup, StudioDef, type StudioModel, wire } from "./studio.ts";
import { crumbs, homeOf, PageHeader, Way, wayBack } from "./trail.ts";
import { VersionSteps, versionOf } from "./versions.ts";
import { Blank, date, Failed, Icon, IconButton, IconLink, Picture, PlateStrip, resizedNote, size, Warnings } from "./ui.ts";

const KIND = { "one-off": "One-off", ongoing: "Ongoing" } as const;

const Menu = Schema.Literals(["versions", "actions"]);
const destinations = wire<readonly DirectPrinter[]>();
/** One of the pictures by its place, the version like a photo, the model in 3D, or null until the person picks one. */
const Shown = Schema.NullOr(Schema.Union([Schema.Number, Schema.Literals(["use", "3d"])]));
/** Moving it to another project, or putting a copy there. */
const Placing = Schema.Literals(["move", "copy"]);
const PageMessage = UiSchema.TaggedEnum({
	SavedParts: { design: Schema.String, version: Schema.Number },
	/** Picked in the menu, only to look at. */
	SelectedVersion: { number: Schema.Number },
	/** Gone to, so the design is on it. */
	WentToVersion: { number: Schema.Number },
	/** Undefined shows all of them side by side. */
	SelectedPlate: { plate: Schema.UndefinedOr(Schema.Number) },
	SelectedPicture: { index: Shown },
	/** The version like a photo couldn't be drawn. */
	SceneFailed: {},
	PreviewFailed: { failure: PreviewFailure },
	StillUnavailable: { src: Schema.String },
	RetriedPreview: { stl: Schema.String },
	ClickedMarkUp: { picture: Schema.NullOr(Schema.String), fallback: Schema.NullOr(Schema.String) },
	TookStill: { still: Schema.NullOr(Still) },
	MarkedUp: { file: Schema.instanceOf(File) },
	ClosedMarkUp: {},
	RequestedMenu: { menu: Schema.NullOr(Menu) },
	RequestedShare: { open: Schema.Boolean },
	RequestedPlace: { how: Schema.NullOr(Placing) },
	SelectTarget: { printer: Schema.Number },
	Send: { version: Schema.Number },
	Destinations: { version: Schema.Number, targets: destinations },
	RequestedSend: { open: Schema.Boolean },
	RequestedZoom: { open: Schema.Boolean },
	Asked: { text: Schema.String },
	RequestedDelete: { open: Schema.Boolean },
	ConfirmedDelete: {},
	DeleteFailed: { reason: Schema.String },
	Removed: {},
});
const PageEvents = UiSchema.TaggedEnum({
	Saved: { design: Schema.String, version: Schema.Number },
	Target: { printer: Schema.Number },
	Discussed: { text: Schema.String, files: Schema.Array(Schema.instanceOf(File)) },
	Deleted: {},
	/** Back, forward or "Set as main version". */
	Went: { version: Schema.Number },
});

/** What the stage shows now: the 3D view as the person turned it, else the picture, else the first picture when there's no 3D. */
const TakeStill = Command.make(
	"TakeStill",
	{ args: { picture: Schema.NullOr(Schema.String), fallback: Schema.NullOr(Schema.String) } },
	({ picture, fallback }) =>
		Effect.tryPromise(() =>
			takeStill(picture === null ? document.querySelector<HTMLCanvasElement>(".stage .model-view canvas") : null, picture ?? fallback),
		).pipe(
			Effect.map((still) => PageMessage.TookStill({ still })),
			Effect.orElseSucceed(() => PageMessage.TookStill({ still: null })),
		),
);

export const ReloadPreview = Command.make("ReloadPreview", {}, () =>
	Effect.promise(async (cancelled) => {
		// Vite adds these links for lazy chunks and their dependencies. Safari can keep a failed load even across a reload.
		const urls = [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map(({ href }) => href);
		const signal = AbortSignal.any([cancelled, AbortSignal.timeout(10_000)]);
		await Promise.allSettled(urls.map(async (url) => (await fetch(url, { cache: "reload", signal })).arrayBuffer()));
		// Start with a fresh module map and the current HTML, which may name a newer build.
		if (!cancelled.aborted) location.reload();
		return Component.noop;
	}),
);

const Remove = Command.make("RemoveDesign", { args: { design: Schema.String } }, ({ design }) =>
	Effect.tryPromise({
		try: () => (isLocal(design) ? deleteLocal(design) : post("designs/delete", { design })),
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: () => PageMessage.Removed(), onFailure: (reason) => PageMessage.DeleteFailed({ reason }) })),
);

// Only skip the chooser when the printer is the only option.
const FindDestinations = Command.make("FindDestinations", { args: { version: Schema.Number } }, ({ version }) =>
	availablePrinters().pipe(
		Effect.orElseSucceed(() => []),
		Effect.map((targets) => PageMessage.Destinations({ version, targets })),
	),
);

const showVersion = (id: string, v: number) => Router.patchSearch(AppRoute, AppRoute.Design({ params: { id }, search: {} }), { v }).pipe(Command.asNoop);

const plateOf = ({ design, version, plate }: { design: Design; version?: number | undefined; plate?: number | undefined }) =>
	versionOf(design, version).plates?.find(({ number }) => number === plate);

const DesignPage = Html.component({
	name: "DesignPage",
	props: Schema.Struct({
		design: wire<Design>(),
		settings: wire<StudioModel["sliceSettings"]>(),
		printed: Schema.UndefinedOr(Schema.Number),
		kept: Schema.Array(Schema.Number),
		version: Schema.optional(Schema.Number),
		/** The number of the plate that shows, instead of all of them. */
		plate: Schema.optional(Schema.Number),
		setup: Schema.UndefinedOr(wire<Setup>()),
		printer: Schema.Boolean,
		back: Way,
		/** The title of the chat it was opened from, where talking about it goes. Else it goes to a new chat. */
		chat: Schema.optional(Schema.String),
		/** Opens on the design like a photo, also where the agent made no scene of it. */
		inUse: Schema.Boolean,
		/** The chat this version was made in. */
		origin: Schema.optional(Schema.Struct({ id: Schema.String, title: Schema.String })),
		/** Undefined until they have loaded. */
		projects: Schema.UndefinedOr(wire<readonly Project[]>()),
	}),
	/** The view stays when the version changes, so the same side of two versions can be compared. */
	model: Schema.Struct({
		picture: Shown,
		previewFailure: Schema.NullOr(PreviewFailure),
		fresh: Schema.NullOr(Schema.String),
		reloading: Schema.Boolean,
		missingStill: Schema.NullOr(Schema.String),
		/** What is being drawn on. */
		marking: Schema.NullOr(Still),
		menu: Schema.NullOr(Menu),
		zoomed: Schema.Boolean,
		sending: Schema.Boolean,
		finding: Schema.Boolean,
		targets: destinations,
		deleting: Schema.Boolean,
		removing: Schema.Boolean,
		deleteError: Schema.NullOr(Schema.String),
		sharing: Schema.Boolean,
		placing: Schema.NullOr(Placing),
	}),
	message: PageMessage,
	events: PageEvents,
	restore: false,
}).make({
	init: ($) => ({
		picture: $.props.inUse ? ("use" as const) : null,
		previewFailure: null,
		fresh: null,
		reloading: false,
		missingStill: null,
		marking: null,
		menu: null,
		zoomed: false,
		sending: false,
		finding: false,
		targets: [],
		deleting: false,
		removing: false,
		deleteError: null,
		sharing: false,
		placing: null,
	}),
	update: {
		SavedParts: ($, { design, version }) => $.emit(PageEvents.Saved({ design, version })),
		SelectedVersion: ($, { number }) => $.evolve({ menu: null }).run(showVersion($.props.design.id, number)),
		WentToVersion: ($, { number }) => $.run(showVersion($.props.design.id, number)).emit(PageEvents.Went({ version: number })),
		SelectedPlate: ($, { plate }) =>
			// A plate has other pictures from CAD.
			$.evolve({ picture: typeof $.model.picture === "number" ? null : $.model.picture, zoomed: false }).run(
				Router.patchSearch(AppRoute, AppRoute.Design({ params: { id: $.props.design.id }, search: {} }), { plate }).pipe(Command.asNoop),
			),
		SelectedPicture: ($, { index }) => $.evolve({ picture: index }),
		// Nobody picked it, so the model shows instead, or else a picture of it.
		SceneFailed: ($) => ($.model.picture === null ? $.evolve({ picture: "3d" }) : $.model),
		PreviewFailed: ($, { failure }) => $.evolve({ previewFailure: failure }),
		StillUnavailable: ($, { src }) => $.evolve({ missingStill: src, zoomed: false }),
		RetriedPreview: ($, { stl }) =>
			$.model.reloading
				? $.model
				: $.model.previewFailure?.reason === "viewer"
					? $.evolve({ reloading: true }).run(ReloadPreview.make())
					: $.evolve({ picture: "3d", previewFailure: null, fresh: stl, missingStill: null, zoomed: false }),
		ClickedMarkUp: ($, args) => $.run(TakeStill.make(args)),
		TookStill: ($, { still }) => $.evolve({ marking: still }),
		ClosedMarkUp: ($) => ($.model.marking ? $.evolve({ marking: null }).run(Forget.make({ src: $.model.marking.src })) : $.model),
		MarkedUp: ($, { file }) => {
			const { design, version } = $.props;
			const { number } = versionOf(design, version);
			const forget = $.model.marking ? [Forget.make({ src: $.model.marking.src })] : [];
			return $.evolve({ marking: null })
				.run(...forget)
				.emit(PageEvents.Discussed({ text: about(design, number, plateOf($.props)), files: [file] }));
		},
		RequestedMenu: ($, { menu }) => $.evolve({ menu }),
		// The dialogs stand outside the menu, so the menu can close behind them.
		RequestedShare: ($, { open }) => $.evolve({ sharing: open, menu: null }),
		RequestedPlace: ($, { how }) => $.evolve({ placing: how, menu: null }),
		Send: ($, { version }) => $.evolve({ finding: true }).run(FindDestinations.make({ version })),
		Destinations: ($, { version, targets }) => {
			const next = $.evolve({ finding: false, targets });
			const { design, version: selected } = $.props;
			if (versionOf(design, selected).number !== version) return next;
			if (targets.length !== 1) return next.evolve({ sending: true });
			return next
				.run(Navigation.Slicing.push({ search: { design: design.id, v: version, plate: plateOf($.props)?.number } }).pipe(Command.asNoop))
				.emit(PageEvents.Target({ printer: targets[0]!.id }));
		},
		SelectTarget: ($, { printer }) => $.evolve({ sending: false }).emit(PageEvents.Target({ printer })),
		RequestedSend: ($, { open }) => $.evolve({ sending: open, menu: null }),
		RequestedZoom: ($, { open }) => $.evolve({ zoomed: open }),
		Asked: ($, { text }) => $.emit(PageEvents.Discussed({ text, files: [] })),
		RequestedDelete: ($, { open }) => ($.model.removing ? $.model : $.evolve({ deleting: open, deleteError: null, menu: null })),
		ConfirmedDelete: ($) => ($.model.removing ? $.model : $.evolve({ removing: true, deleteError: null }).run(Remove.make({ design: $.props.design.id }))),
		DeleteFailed: ($, { reason }) => $.evolve({ removing: false, deleteError: reason }),
		Removed: ($) => $.evolve({ removing: false, deleting: false }).emit(PageEvents.Deleted()),
	},
	view: (h, model) => {
		const { design, setup, printer } = h.props;
		const { targets } = model;
		const isOwn = isLocal(design.id);
		const version = versionOf(design, h.props.version);
		const plate = plateOf(h.props);
		// What the stage, the file and the checks are of.
		const part = plate ? { ...plate, pictures: plate.picture === null ? [] : [plate.picture] } : version;
		const title = `${design.name} v${version.number}${plate ? ` · ${plate.name}` : ""}`;
		const canSend = !isOwn && setup?.connected && workspace();
		const prepare = AppRoute.Slicing.href({ search: { design: design.id, v: version.number, plate: plate?.number } });
		const failure = model.previewFailure;
		const failed = failure !== null && (failure.stl === null || failure.stl === part.stl);
		const look = lookOf(design, version, plate);
		// A scene the agent made says what the version is for, so that shows until the person picks another view.
		const shown = model.picture ?? (look.scene ? "use" : "3d");
		const inUse = shown === "use" ? look : undefined;
		const chosen = typeof shown === "number" ? shown : null;
		const fallback = chosen === null && failed && !inUse;
		const selected = chosen ?? (fallback ? 0 : null);
		const index = selected === null ? null : Math.min(selected, part.pictures.length - 1);
		const picture = index === null ? undefined : part.pictures[index];
		const unavailable = fallback && (!picture || model.missingStill === picture);
		const retry = PageMessage.RetriedPreview({ stl: part.stl });
		const retryButton = () =>
			Button(h, { onPress: retry, props: { disabled: model.reloading } })
				.class("text-button stage-retry")
				.children("Retry 3D");
		const diagnostic = model.menu === "actions" && lastPreviewFailure();
		const share = {
			version: version.number,
			origin: {
				id: design.id,
				version: version.number,
				newest: design.versions[0]!.number,
				name: design.name,
				kind: design.kind,
				note: version.note,
				plates: version.plates,
			},
			source: async () => portable(await readVersion(design, version.number)),
		};
		const canLink = !isOwn && !!document.documentElement.dataset.workspace;
		const stl = h.a
			.class("button", !canSend && "primary")
			.attrs({ href: part.stl, download: "", "aria-label": "Download STL" })
			.children(Icon(h, "download"), "STL");
		const actions = () => [
			!isOwn &&
				Button(h, { onPress: PageMessage.Asked({ text: about(design, version.number, plate) }) })
					.class("design-action")
					.children(Icon(h, "chat"), h.props.chat === undefined ? "Discuss in a new chat" : "Discuss in the chat"),
			Button(h, { onPress: PageMessage.RequestedShare({ open: true }) })
				.class("design-action")
				.children(Icon(h, "share"), "Share"),
			...(isOwn || !h.props.projects
				? []
				: [
						Button(h, { onPress: PageMessage.RequestedPlace({ how: "move" }) })
							.class("design-action")
							.children(Icon(h, "open"), "Move to a project"),
						Button(h, { onPress: PageMessage.RequestedPlace({ how: "copy" }) })
							.class("design-action")
							.children(Icon(h, "copy"), "Copy to a project"),
					]),
			Button(h, { onPress: PageMessage.RequestedDelete({ open: true }) })
				.class("design-action danger")
				.children(Icon(h, "trash"), "Delete"),
			diagnostic && h.p.class("meta preview-diagnostic").children("Last 3D preview failure on this device", h.br, diagnostic),
		];
		const versions = () =>
			h.ol
				.class("versions")
				.attrs({ "aria-label": "Versions", reversed: "" })
				.children(
					design.versions.map((other) =>
						h.li.key(`${other.number}`).children(
							h.button
								.attrs({ type: "button", "aria-current": other === version ? "true" : undefined })
								.on("click", PageMessage.SelectedVersion({ number: other.number }))
								.children(
									h.span.class("stencil").children(`v${other.number}`),
									h.span(other.note),
									h.span.class("meta").children(date(other.createdAt), other.number === currentOf(design) && " · Main"),
								),
						),
					),
				);
		const menu = (name: typeof Menu.Type) =>
			Popover(h, {
				key: name,
				props: { open: model.menu === name, align: "end", sideOffset: 4 },
				onEmit: {
					RequestedOpen: () => PageMessage.RequestedMenu({ menu: name }),
					RequestedClose: () => PageMessage.RequestedMenu({ menu: null }),
					Settled: () => undefined,
				},
				view: (popup) =>
					h.div.children(
						name === "versions"
							? popup
									.trigger({ element: h.button.class("design-version").attr("aria-label", `Design version v${version.number}`) })
									.children(`v${version.number}`, Icon(h, "next"))
							: popup.trigger({ element: h.button.class("icon-button").attr("aria-label", "Design actions") }).children(Icon(h, "more")),
						popup
							.portal(h.div)
							?.children(
								popup
									.positioner(h.div)
									.children(
										popup
											.popup(h.div.class("design-actions", name === "versions" && "history"))
											.children(
												popup.title(h.h2.class("hidden")).children(name === "versions" ? "Version history" : design.name),
												name === "versions" ? versions() : actions(),
											),
									),
							),
					),
			});
		// Also that of a one-off, which opens here: this is the way to the project's own page.
		const [project] = holdersOf(h.props.projects ?? [], design.id);
		return h.main.class("page design").children(
			PageHeader(h, { back: h.props.back, of: setup?.connected === false ? crumbs.design(null) : crumbs.projects(project), title: design.name, name: true }, [
				design.versions.length === 1 ? h.span.class("design-version").children(`v${version.number}`) : menu("versions"),
				menu("actions"),
			]),
			model.sharing &&
				(canLink
					? LinksDialog(h, {
							key: "links",
							props: { kind: "design", id: design.id, name: design.name, opened: true, copy: share },
							onEmit: { Closed: () => PageMessage.RequestedShare({ open: false }) },
						})
					: ShareDialog(h, {
							key: `copy-${version.number}`,
							props: { opened: true, origin: share.origin, source: share.source },
							onEmit: { Closed: () => PageMessage.RequestedShare({ open: false }) },
						})),
			model.placing &&
				h.props.projects &&
				PlaceDesign(h, {
					key: model.placing,
					props: { design, copy: model.placing === "copy", projects: h.props.projects },
					onEmit: { Closed: () => PageMessage.RequestedPlace({ how: null }) },
				}),
			AlertDialog(h, {
				key: "delete",
				props: { open: model.deleting },
				onEmit: {
					RequestedOpen: () => PageMessage.RequestedDelete({ open: true }),
					RequestedClose: () => PageMessage.RequestedDelete({ open: false }),
					Settled: () => undefined,
				},
				view: (dialog) =>
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup")).children(
								dialog.title(h.h2.class("tag")).children(`Delete ${design.name}?`),
								dialog
									.description(h.p)
									.children(
										isOwn
											? "This browser has the only copy. You can’t restore it."
											: `${design.versions.length === 1 ? "Its one version goes" : `All ${design.versions.length} versions go`}, and links to it stop working. Prints already queued keep their own file.${orphansNote(h.props.projects ?? [], design.id)} ${restoreNote}`,
									),
								model.deleteError && h.p.class("note-error").attr("role", "alert").children(model.deleteError),
								h.div.class("actions").children(
									Button(h, { onPress: PageMessage.ConfirmedDelete(), props: { disabled: model.removing } })
										.class("button danger")
										.children(model.removing && h.span.class("spinner"), "Delete"),
									dialog.initialFocus(dialog.close(h.button.class("button"))).children("Cancel"),
								),
							),
						),
					) ?? h.div.class("hidden"),
			}),
			Dialog(h, {
				key: "send",
				props: { open: model.sending },
				onEmit: {
					RequestedOpen: () => PageMessage.RequestedSend({ open: true }),
					RequestedClose: () => PageMessage.RequestedSend({ open: false }),
					Settled: () => undefined,
				},
				view: (dialog) =>
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup", "send-popup")).children(
								dialog.title(h.h2.class("tag")).children("Send to printer"),
								dialog.description(h.p.class("meta")).children(title),
								targets.map((target) =>
									h.a
										.key(String(target.id))
										.class("button", "printer-target", targets.length === 1 && "primary")
										.attr("href", prepare)
										.on("click", PageMessage.SelectTarget({ printer: target.id }))
										.children(Icon(h, "prints"), target.name, Icon(h, "next")),
								),
								targets.length > 0
									? h.p.class("meta").children("Choose print settings next. Printing requires your approval.")
									: h.a
											.class("button")
											.attr("href", AppRoute.Printer.href())
											.children(Icon(h, "prints"), printer ? "Check printer" : "Connect a printer"),
								setup?.engines.slicer &&
									h.div.class("preview-only").children(
										h.a
											.attr("href", prepare)
											.on("click", PageMessage.SelectTarget({ printer: 0 }))
											.children("Preview only"),
										h.p.class("meta").children("Slice it here, then download the file and print it yourself."),
									),
								dialog.close(h.button.class("icon-button popup-close").attr("aria-label", "Close")).children(Icon(h, "close")),
							),
						),
					) ?? h.div.class("hidden"),
			}),
			h.div.class("stage").children(
				model.marking
					? MarkUp(h, {
							key: model.marking.src,
							props: {
								still: model.marking,
								name: `${fileNameOf({ id: design.id, version: version.number, ...(plate && { plate: plate.number }) })}-marked.png`,
								hint: `Draw on it with a finger or the mouse, then say what you mean ${h.props.chat === undefined ? "in a new chat." : `back in “${h.props.chat}”`}`,
								action: h.props.chat === undefined ? "Discuss in a new chat" : "Add to the chat",
							},
							onEmit: { Done: ({ file }) => PageMessage.MarkedUp({ file }), Closed: () => PageMessage.ClosedMarkUp() },
						})
					: h.div.class("stage-view").children(
							inUse
								? SceneView(h, inUse, { label: `${title} ${whereIn(inUse)}`, still: false, onFailed: PageMessage.SceneFailed() })
								: unavailable
									? h.div.class("model-view stage-unavailable").children(h.p.attr("role", "status").children("3D preview unavailable."), retryButton())
									: picture === undefined
										? ModelView(
												h,
												{
													stl: part.stl,
													plates: plate ? undefined : version.plates,
													paint: part.paint,
													view: plate ? `${design.id}/plate-${plate.number}` : design.id,
													label: `${title} in 3D`,
													fresh: model.fresh === part.stl,
													onFailed: (failure) => PageMessage.PreviewFailed({ failure }),
												},
												[],
											)
										: Dialog(h, {
												props: { open: model.zoomed },
												onEmit: {
													RequestedOpen: () => PageMessage.RequestedZoom({ open: true }),
													RequestedClose: () => PageMessage.RequestedZoom({ open: false }),
													Settled: () => undefined,
												},
												view: (dialog) =>
													h.div.children(
														dialog.trigger(h.button.class("stage-picture").attr("aria-label", "Enlarge the picture")).children(
															fallback
																? h.img
																		.class("picture")
																		.attrs({ src: picture, alt: "" })
																		.on("error", () => PageMessage.StillUnavailable({ src: picture }))
																: Picture(h, picture),
														),
														dialog
															.portal(h.div)
															?.children(
																dialog.backdrop(h.div.class("backdrop dark")),
																dialog
																	.viewport(h.div.class("viewport"))
																	.children(
																		dialog
																			.popup(h.div.class("zoom"))
																			.children(
																				dialog.title(h.h2.class("hidden")).children(title),
																				Picture(h, picture),
																				dialog.close(h.button.class("icon-button").attr("aria-label", "Close")).children(Icon(h, "close")),
																			),
																	),
															),
													),
											}),
							fallback && !unavailable && retryButton(),
							VersionSteps(h, design, version.number, { onGo: (number) => PageMessage.WentToVersion({ number }) }),
							version.number !== currentOf(design) &&
								Button(h, { onPress: PageMessage.WentToVersion({ number: version.number }) })
									.class("button set-main")
									.children("Set as main version"),
							!unavailable &&
								!inUse &&
								IconButton(h, {
									icon: "markup",
									label: "Mark up",
									onPress: PageMessage.ClickedMarkUp({ picture: picture ?? null, fallback: part.pictures[0] ?? null }),
								}).class("stage-markup"),
						),
				h.div.class("thumbs").children(
					h.button
						.key("3d")
						.class("thumb thumb-3d")
						.attrs({
							type: "button",
							"aria-label": "View in 3D",
							"aria-pressed": `${index === null && !failed && !inUse}`,
							disabled: model.marking || model.reloading ? "" : undefined,
						})
						.on("click", failed ? retry : PageMessage.SelectedPicture({ index: "3d" }))
						.children(Icon(h, "designs"), h.span.class("stencil").children("3D")),
					h.button
						.key("use")
						.class("thumb thumb-3d")
						.attrs({ type: "button", "aria-label": `View ${whereIn(look)}`, "aria-pressed": `${!!inUse}`, disabled: model.marking ? "" : undefined })
						.on("click", PageMessage.SelectedPicture({ index: "use" }))
						.children(Icon(h, "photo"), h.span.class("stencil").children(look.scene ? "In use" : "On a table")),
					part.pictures.map((src, i) =>
						h.button
							.key(`${i}`)
							.class("thumb")
							.attrs({
								type: "button",
								"aria-label": `View ${i + 1} of ${part.pictures.length}`,
								"aria-pressed": `${i === index && !unavailable && !inUse}`,
								disabled: model.marking ? "" : undefined,
							})
							.on("click", PageMessage.SelectedPicture({ index: i }))
							.children(h.img.attrs({ src, alt: "" })),
					),
				),
				// Below the views, so that they stay where they are when the picture comes and goes.
				inUse &&
					!model.marking && [
						h.p.key("facts").class("meta scene-facts").children(sceneFacts(inUse)),
						inUse.scene && Warnings(h, [...(inUse.scene.resized ? [resizedNote(inUse.scene.resized, "picture")] : []), ...inUse.scene.warnings]),
					],
			),
			h.section
				.class("version")
				.attr("aria-label", "Selected version")
				.children(
					version.plates && !model.marking && PlateStrip(h, version, plate?.number, (plate) => PageMessage.SelectedPlate({ plate }), true),
					// The primary first: sending when a printer takes it, else the file. Marking up has its own.
					!model.marking &&
						h.div.class("next-steps").children(
							canSend &&
								Button(h, { onPress: PageMessage.Send({ version: version.number }), props: { disabled: model.finding } })
									.class("button primary send-print")
									.children(Icon(h, "prints"), "Send to printer"),
							!canSend && stl,
							setup &&
								cadFor(setup) &&
								h.a
									.class("button")
									.attr("href", AppRoute.Adjust.href({ params: { id: design.id }, search: { v: version.number } }))
									.children(Icon(h, "adjust"), "Adjust"),
							!canSend && (setup?.engines.slicer || (printer && !isOwn)) && h.a.class("button").attr("href", prepare).children(Icon(h, "slicing"), "Slice"),
							canSend && stl,
						),
					h.p.class("version-note").children(version.note),
					h.props.kept.length > 0 &&
						h.p.class("meta").children(
							"In use",
							h.props.kept.map((v) =>
								h.a
									.key(String(v))
									.class("text-button")
									.attr("href", AppRoute.Design.href({ params: { id: design.id }, search: { v } }))
									.children("v" + v),
							),
						),
					version.credit && credit(h, version.credit),
					h.p.class("meta").children(
						plate && h.span(plate.name),
						h.span(version.plates && !plate ? `${version.plates.length} plates` : size(part.size)),
						h.span(date(version.createdAt)),
						!version.credit && version.author && h.span.class("design-author").children(`By ${version.author}`),
						h.span(KIND[design.kind]),
						h.props.origin &&
							h.a
								.class("text-button version-chat")
								.attrs({ href: AppRoute.Chat.href({ params: { id: h.props.origin.id } }), title: "The chat it was made in" })
								.children(Icon(h, "chat"), h.span(h.props.origin.title)),
						h.a
							.class("text-button source-download")
							.attrs({ href: version.source, download: "", "aria-label": "Download source" })
							.children(Icon(h, "code"), "Source"),
					),
					!plate &&
						design.versions.length > 1 &&
						Impact(h, {
							key: `${version.number}/${h.props.printed}`,
							props: { design, version, settings: h.props.settings, printed: h.props.printed, setup },
							onEmit: { Saved: ({ saved }) => PageMessage.SavedParts(saved) },
						}),
					guidesOf(design, version.number).map((guide) =>
						h.a
							.key(guide.id)
							.class("job-link")
							.attr("href", instructionsLink(design.id, guide.id))
							.children(
								Icon(h, "designs"),
								h.span
									.class("job-link-text")
									.children(
										h.strong(guide.title),
										h.span
											.class("meta")
											.children(
												`Assembly instructions · ${guide.steps.length} ${guide.steps.length === 1 ? "step" : "steps"}`,
												guide.version !== version.number && ` · made for v${guide.version}`,
											),
									),
								Icon(h, "next"),
							),
					),
					design.fits
						?.filter((f) => f.version === version.number || f.result?.version === version.number)
						.map((test) => Fit(h, { key: test.id, props: { test, current: versionOf(design).number } })),
					part.verification
						? Checks(h, {
								key: part.stl,
								props: { report: part.verification, stl: part.stl, plates: plate ? undefined : version.plates, paint: part.paint, version: version.number },
							})
						: false,
				),
		);
	},
});

/**
 * The instructions of a version: those made for it, or else the newest made for a version before it, which a design keeps
 * until its new shapes get their own.
 */
const guidesOf = (design: Design, version: number) => {
	const guides = design.instructions ?? [];
	const own = guides.filter((guide) => guide.version === version);
	return own.length ? own : guides.filter((guide) => guide.version < version).slice(0, 1);
};

const outside = <M>(h: Html.H<M>, href: string, text: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(text);
/** Someone else's model says whose it is, under which license, and whether their print profile came along. */
const credit = <M>(h: Html.H<M>, { url, title, creator, creatorUrl, license, profile }: Credit) =>
	h.div
		.class("design-credit")
		.children(
			h.p.children(outside(h, url, title), " by ", creatorUrl ? outside(h, creatorUrl, creator) : creator, " on MakerWorld"),
			h.p
				.class("meta")
				.children(
					h.span(license),
					h.span(
						profile ? `Print profile “${profile.title}” for ${profile.printer.replace(/^Bambu Lab /, "")}` : "Shape only: no print profile for your printer",
					),
				),
		);

const emptyDesigns = <M>(h: Html.H<M>) =>
	h.figure.class("empty-library").children(
		h.div
			.class("sketch-versions")
			.attr("aria-hidden", "true")
			.children(
				["v1", "v2", "v3"].map((v, i) =>
					h.span
						.key(v)
						.class("sketch-card")
						.children(i === 2 && Icon(h, "designs"), h.span.class("stencil").children(v)),
				),
			),
		h.figcaption.children(
			h.p("Clean plate so far. Your designs land here, with every version you save."),
			h.p("Open a file or a shared link. Designs stay in this browser."),
			h.a.class("button primary").attr("href", AppRoute.Open.href()).children(Icon(h, "open"), "Open a file"),
		),
	);

/** WebKit deletes what a site stored after seven days of use without a tap on that site, except for one on the Home Screen. Every browser on an iPhone is WebKit. */
const forgetsSites = () => /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent) && !isInstalled();

const gallery = <M>(h: Html.H<M>, designs: readonly Design[], canOpen: boolean) =>
	h.div.class("design-gallery").children(
		designs.length > 0 &&
			h.p
				.class("meta")
				.children(
					`Only this browser has these, until you clear its data${forgetsSites() ? " or stay away for a week" : ""}. To keep one or move it to a studio, share its file.`,
				),
		designs.length
			? h.ul.class("gallery").children(
					designs.map((design) => {
						const version = versionOf(design);
						return h.li
							.key(design.id)
							.children(
								h.a
									.attr("href", AppRoute.Design.href({ params: { id: design.id } }))
									.children(
										Picture(h, version.pictures[0]),
										h.div.children(h.div.class("gallery-name").children(design.name)),
										h.span.class("stencil gallery-version").children(`v${version.number}`),
									),
							);
					}),
				)
			: !canOpen
				? Blank(h, "designs", "No designs yet", "This page has no CAD engine, so it can't open designs.")
				: emptyDesigns(h),
	);

/** The designs saved in this browser, for the page without a studio. A studio lists its designs in their projects. */
export const designsView = StudioDef.fragment((h, setup: Setup) =>
	h.main.class("page").children(
		h.header
			.class("bar")
			.children(
				h.h1.class("tag").children("Designs"),
				h.span.class("gap"),
				cadFor(setup) && IconLink(h, { icon: "open", label: "Open a file", href: AppRoute.Open.href() }),
			),
		AsyncResult.match(h.queries.designs, {
			onInitial: () => h.ul.class("gallery").attrs({ "aria-busy": "true", "aria-label": "Loading designs" }),
			onFailure: () => Failed(h, "Couldn’t load your designs.", Message.ClickedReload()),
			onSuccess: ({ value }) => gallery(h, value, !!cadFor(setup)),
		}),
	),
);

const TITLES = { show: "Design", adjust: "Adjust", editor: "SolidCraft" };

export const designView = StudioDef.fragment(
	(
		h,
		model: StudioModel,
		view: "show" | "adjust" | "editor",
		id: string,
		{ v: version, plate }: { v?: number | undefined; plate?: number | undefined },
		setup: Setup | undefined,
		printer: boolean,
		chat?: Chat,
		inUse?: boolean,
	) => {
		const projects = setup?.connected === false ? null : AsyncResult.getOrElse(h.queries.projects, () => []);
		const parent = chat ? AppRoute.Chat({ params: { id: chat.id } }) : homeOf(projects, id);
		// While there is no design to name, or none any more.
		const header = (designs: readonly Design[] = []) =>
			PageHeader(h, { back: wayBack(model, designs, parent), of: crumbs.design(projects), title: TITLES[view] });
		const loading = () => h.main.class("page").attrs({ "aria-busy": "true", "aria-label": "Loading the design" }).children(header());
		return AsyncResult.match(h.queries.designs, {
			onInitial: loading,
			onFailure: () => h.main.class("page").children(header(), Failed(h, "Couldn’t load this design.", Message.ClickedReload())),
			onSuccess: ({ value, waiting }) => {
				const design = value.find((design) => design.id === id);
				const number = design && versionOf(design, version).number;
				const origin = design && model.chats?.find((chat) => chat.id === versionOf(design, version).chat);
				// One that was just saved is on its way.
				if ((!design && waiting) || (view !== "show" && !setup)) return loading();
				const back = wayBack(model, value, design && view !== "show" ? AppRoute.Design({ params: { id }, search: { v: number } }) : parent);
				const of = crumbs.design(projects, design, number);
				const onEmit = { Saved: (saved: { design: string; version: number }) => Message.SavedDesign(saved) };
				if (design && view === "adjust")
					return Bench(h, { key: `${id}/${number}`, props: { from: { design, version: number! }, setup: setup!, back, of }, onEmit });
				if (design && view === "editor") return Editor(h, { key: `${id}/${number}`, props: { design, version: number!, setup: setup!, back, of }, onEmit });
				const completed = printsOf(model.prints, id).filter((p) => p.state === "completed" && p.plate === undefined);
				const kept = [...new Set(completed.filter((p) => p.outcome?.inUse).map((p) => p.version))];
				const printed =
					number &&
					(kept.length ? kept.length === 1 && completed.find((p) => p.version === kept[0] && p.outcome?.inUse) : completed.find((p) => p.version <= number));
				return design
					? DesignPage(h, {
							key: id,
							props: {
								design,
								settings: model.sliceSettings,
								kept,
								printed:
									printed && printed.version !== number && (!printed.outcome || printed.outcome.inUse || printed.outcome.result === "worked")
										? printed.version
										: undefined,
								setup,
								printer,
								back,
								inUse: inUse ?? false,
								projects: AsyncResult.getOrElse(h.queries.projects, () => undefined),
								...(version !== undefined && { version }),
								...(plate !== undefined && { plate }),
								...(chat && { chat: chat.title }),
								...(origin && { origin: { id: origin.id, title: origin.title } }),
							},
							onEmit: {
								...onEmit,
								Target: ({ printer }) => Message.SelectedTarget({ printer }),
								Discussed: (discussed) => Message.ClickedDiscuss({ ...discussed, ...(chat && { chat: chat.id }) }),
								Deleted: () => Message.DeletedDesign(),
								Went: ({ version }) => Message.ClickedVersion({ request: { design: id, to: version } }),
							},
						})
					: h.main.class("page").children(header(value), Blank(h, "designs", "Design missing", "It was deleted, or the link is wrong."));
			},
		});
	},
);
