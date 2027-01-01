import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog, ToggleGroup } from "effect/ui/kit";
import type { Design, PlateArea, SavedVersion, SaveRequest } from "../../src/api.ts";
import { areasOf, splitPlates, together } from "../../src/plates.ts";
import { type DesignSource, makeShare, portable } from "../../src/portable.ts";
import type { Model } from "./cad.ts";
import { pictureOf } from "./model-view.ts";
import { shareFile, shareLink } from "./share.ts";
import { stlCorners } from "../../src/project.ts";
import { isLocal, saveLocal, StaleLocal } from "./store.ts";
import { Conflict, post, wire } from "./studio.ts";
import { Actions, Icon } from "./ui.ts";
import { copy, newId } from "./insecure.ts";

/** What is being worked on. Without an id it isn't saved anywhere yet. `newest` was the design's newest version when it was opened. */
export type Origin = {
	id: string | null;
	version: number | null;
	newest: number | null;
	name: string;
	kind: Design["kind"];
	note: string;
	plates?: readonly PlateArea[] | undefined;
};
export type Current = () => Promise<Pick<Model, "source" | "stl" | "paint">>;

type Place = "studio" | "browser";

const bytesOf = async (picture: Blob | null) => picture && new Uint8Array(await picture.arrayBuffer());
const sizeOf = (stl: Uint8Array): [number, number, number] => {
	const corners = stlCorners(stl);
	return [0, 1, 2].map((axis) => {
		let [low, high] = [Infinity, -Infinity];
		for (let at = axis; at < corners.length; at += 3) [low, high] = [Math.min(low, corners[at]!), Math.max(high, corners[at]!)];
		return Number((high - low).toFixed(1));
	}) as [number, number, number];
};

const DialogMessage = UiSchema.TaggedEnum({
	Requested: { open: Schema.Boolean },
	UpdatedName: { text: Schema.String },
	UpdatedNote: { text: Schema.String },
	SelectedPlace: { place: wire<Place>() },
	Submitted: { request: Schema.String, anyway: Schema.Boolean },
	Succeeded: { saved: wire<SavedVersion>() },
	Failed: { reason: Schema.String, stale: Schema.Boolean },
});
export const SaveEvents = UiSchema.TaggedEnum({ Saved: { saved: wire<SavedVersion>() } });

type Job = { current: Current; origin: Origin; place: Place; name: string; note: string; request: string; anyway: boolean };

async function save({ current, origin, place, name, note, request, anyway }: Job): Promise<SavedVersion> {
	const { source, stl, paint } = await current();
	const isSamePlace = origin.id !== null && isLocal(origin.id) === (place === "browser");
	const target = {
		design: isSamePlace ? origin.id : null,
		base: isSamePlace ? origin.version : null,
		newest: isSamePlace ? origin.newest : null,
		anyway,
		name,
		kind: origin.kind,
		note,
	};
	if (place === "studio")
		return post<SavedVersion>("designs", {
			...target,
			newest: target.newest ?? 0,
			request,
			source: portable(source),
			plates: areasOf(origin.plates),
		} satisfies SaveRequest);
	const plates = [];
	// One at a time: each picture takes a 3D view of its own.
	for (const { mesh, ...plate } of splitPlates(stl, origin.plates ?? [], paint))
		plates.push({ ...plate, stl: mesh, picture: await bytesOf(await pictureOf(mesh, plate.paint)) });
	const whole = together(
		stl,
		plates.map(({ area }) => area),
	);
	return saveLocal({
		...target,
		source,
		stl,
		size: sizeOf(stl),
		...(paint && { paint }),
		picture: await bytesOf(await pictureOf(whole.stl, paint)),
		...(plates.length && { plates }),
	});
}

const Save = Command.make("Save", { args: { job: wire<Job>() } }, ({ job }) =>
	Effect.tryPromise({ try: () => save(job), catch: (error) => error as Error }).pipe(
		Effect.match({
			onSuccess: (saved) => DialogMessage.Succeeded({ saved }),
			onFailure: (error) => DialogMessage.Failed({ reason: error.message, stale: error instanceof Conflict || error instanceof StaleLocal }),
		}),
	),
);

export const SaveDialog = Html.component({
	name: "SaveDialog",
	props: Schema.Struct({
		origin: wire<Origin>(),
		current: wire<Current>(),
		studio: Schema.Boolean,
		disabled: Schema.Boolean,
		asCopy: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		open: Schema.Boolean,
		name: Schema.String,
		note: Schema.String,
		place: wire<Place>(),
		saving: Schema.Boolean,
		/** Made once per save, so that a retry isn't a second version. */
		request: Schema.NullOr(Schema.String),
		error: Schema.NullOr(Schema.Struct({ reason: Schema.String, stale: Schema.Boolean })),
	}),
	message: DialogMessage,
	events: SaveEvents,
	restore: false,
}).make({
	init: ({ props: { origin, studio } }) => ({
		open: false,
		name: origin.name,
		note: origin.id === null ? origin.note : "",
		place: studio && !(origin.id !== null && isLocal(origin.id)) ? ("studio" as const) : ("browser" as const),
		saving: false,
		request: null,
		error: null,
	}),
	update: {
		Requested: ($, { open }) => ($.model.saving ? $.model : $.evolve({ open, error: null })),
		UpdatedName: ($, { text }) => $.evolve({ name: text, request: null, error: null }),
		UpdatedNote: ($, { text }) => $.evolve({ note: text, request: null, error: null }),
		SelectedPlace: ($, { place }) => $.evolve({ place, request: null, error: null }),
		Submitted: ($, { request, anyway }) => {
			const { name, note, place, saving } = $.model;
			if (saving || !name.trim()) return $.model;
			const id = $.model.request ?? request;
			const { origin, current } = $.props;
			return $.evolve({ saving: true, request: id, error: null }).run(
				Save.make({ job: { current, origin, place, name: name.trim(), note: note.trim() || "Changed by hand.", request: id, anyway } }),
			);
		},
		Succeeded: ($, { saved }) => $.evolve({ open: false, saving: false, request: null, note: "" }).emit(SaveEvents.Saved({ saved })),
		Failed: ($, error) => $.evolve({ saving: false, error }),
	},
	view: (h, { open, name, note, place, saving, error }) => {
		const submit = (anyway: boolean) => DialogMessage.Submitted({ request: newId(), anyway });
		return Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => DialogMessage.Requested({ open: true }),
				RequestedClose: () => DialogMessage.Requested({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.div.children(
					dialog
						.trigger(h.button.class(h.props.asCopy ? "text-button" : "button primary save-button").attr("disabled", h.props.disabled ? "" : undefined))
						.children(Icon(h, "save"), h.props.asCopy ? "Save as a new design" : "Save"),
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup")).children(
								dialog.title(h.h2.class("tag")).children(h.props.asCopy ? "Save a new design" : "Save a version"),
								h.form
									.class("fields")
									.on("submit", () => submit(error?.stale ?? false))
									.children(
										h.label.children(
											"Name",
											h.input
												.attrs({ required: "", maxlength: "80", autocomplete: "off" })
												.value(name)
												.on("input", ({ value }) => DialogMessage.UpdatedName({ text: value })),
										),
										h.label.children(
											"What changed",
											h.input
												.attrs({ maxlength: "200", autocomplete: "off", placeholder: "Wider opening" })
												.value(note)
												.on("input", ({ value }) => DialogMessage.UpdatedNote({ text: value })),
										),
										h.props.studio &&
											ToggleGroup(h, {
												props: { value: [place], items: [{ value: "studio" }, { value: "browser" }] },
												onEmit: ({ value: [value] }) => (value === "studio" || value === "browser" ? DialogMessage.SelectedPlace({ place: value }) : undefined),
												view: (group) =>
													group
														.root(h.div.class("choice").attr("aria-label", "Keep it in"))
														.children(
															group.item({ element: h.button.key("studio"), value: "studio" }).children("Studio"),
															group.item({ element: h.button.key("browser"), value: "browser" }).children("This browser"),
														),
											}),
										error && h.p.class("note-error").attr("role", "alert").children(error.reason),
										Actions(
											h,
											Button(h, { props: { type: "submit", disabled: saving || !name.trim() } })
												.class("button primary")
												.children(saving && h.span.class("spinner"), error?.stale ? "Save mine on top" : "Save"),
											dialog.close(h.button.class("button")).children("Cancel"),
										),
									),
							),
						),
					),
				),
		});
	},
});

type Source = () => Promise<DesignSource>;

const ShareMessage = UiSchema.TaggedEnum({
	Ready: { link: Schema.NullOr(Schema.String), file: Schema.instanceOf(File), url: Schema.String },
	Failed: { reason: Schema.String },
	ClickedCopy: {},
	Copied: { ok: Schema.Boolean },
});

const MakeShare = Command.make("MakeShare", { args: { origin: wire<Origin>(), source: wire<Source>() } }, ({ origin: { name, kind, note, plates }, source }) =>
	Effect.tryPromise({
		try: async () => {
			const share = makeShare(name, kind, note, await source(), plates);
			const file = shareFile(share);
			return { link: (await shareLink(share, "/open")) ?? null, file, url: URL.createObjectURL(file) };
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (ready) => ShareMessage.Ready(ready), onFailure: (reason) => ShareMessage.Failed({ reason }) })),
);
const Copy = Command.make("Copy", { args: { text: Schema.String } }, ({ text }) => Effect.promise(async () => ShareMessage.Copied({ ok: await copy(text) })));

/** The design itself goes into the link or file, so nobody needs this studio to open it. It is packed when it shows. */
export const ShareCopy = Html.component({
	name: "ShareCopy",
	props: Schema.Struct({ origin: wire<Origin>(), source: wire<Source>() }),
	model: Schema.Struct({
		ready: Schema.NullOr(Schema.Struct({ link: Schema.NullOr(Schema.String), name: Schema.String, url: Schema.String })),
		error: Schema.NullOr(Schema.String),
		copied: Schema.NullOr(Schema.Boolean),
	}),
	message: ShareMessage,
	restore: false,
}).make({
	init: ($) => $.set({ ready: null, error: null, copied: null }).run(MakeShare.make({ origin: $.props.origin, source: $.props.source })),
	update: {
		Ready: ($, { link, file, url }) => $.evolve({ ready: { link, name: file.name, url } }),
		Failed: ($, { reason }) => $.evolve({ error: reason }),
		ClickedCopy: ($) => ($.model.ready?.link ? $.run(Copy.make({ text: $.model.ready.link })) : $.model),
		Copied: ($, { ok }) => $.evolve({ copied: ok }),
	},
	view: (h, { ready, error, copied }) =>
		h.div.class("share-copy").children(
			h.p("Whoever gets it can change the design. It holds the shape, its name and note, and nothing about you or the studio."),
			error && h.p.class("note-error").attr("role", "alert").children(error),
			ready && ready.link === null && h.p("This design is too large for a link. Send the file."),
			// Where copying fails, the link can be selected here.
			ready?.link && copied === false && h.textarea.class("link").attrs({ readonly: "", rows: "4", "aria-label": "Link" }).value(ready.link),
			!ready && !error
				? h.span.class("spinner").attrs({ role: "status", "aria-label": "Packing the design" })
				: Actions(
						h,
						ready?.link &&
							Button(h, { onPress: ShareMessage.ClickedCopy() })
								.class("button primary")
								.children(Icon(h, copied ? "check" : "share"), copied ? "Copied" : "Copy link"),
						ready &&
							h.a
								.class("button", !ready.link && "primary")
								.attrs({ href: ready.url, download: ready.name })
								.children(Icon(h, "download"), "File"),
					),
		),
});

export const ShareEvents = UiSchema.TaggedEnum({ Closed: {} });
const ShareDialogMessage = UiSchema.TaggedEnum({ Requested: { open: Schema.Boolean } });

/** A copy of the design to send. Opened by its owner, it starts open, has no button of its own and says when it closes. */
export const ShareDialog = Html.component({
	name: "ShareDialog",
	props: Schema.Struct({ origin: wire<Origin>(), source: wire<Source>(), opened: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({ open: Schema.Boolean }),
	message: ShareDialogMessage,
	events: ShareEvents,
	restore: false,
}).make({
	init: ($) => ({ open: !!$.props.opened }),
	update: {
		Requested: ($, { open }) => {
			const next = $.evolve({ open });
			return !open && $.props.opened ? next.emit(ShareEvents.Closed()) : next;
		},
	},
	view: (h, { open }) =>
		Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => ShareDialogMessage.Requested({ open: true }),
				RequestedClose: () => ShareDialogMessage.Requested({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.div.children(
					!h.props.opened && dialog.trigger(h.button.class("icon-button").attrs({ "aria-label": "Share", title: "Share" })).children(Icon(h, "share")),
					dialog
						.portal(h.div)
						?.children(
							dialog.backdrop(h.div.class("backdrop")),
							dialog
								.viewport(h.div.class("viewport"))
								.children(
									dialog
										.popup(h.div.class("popup"))
										.children(
											dialog.title(h.h2.class("tag")).children("Share"),
											ShareCopy(h, { props: { origin: h.props.origin, source: h.props.source } }),
											dialog.close(h.button.class("icon-button popup-close").attr("aria-label", "Close")).children(Icon(h, "close")),
										),
								),
						),
				),
		}),
});
