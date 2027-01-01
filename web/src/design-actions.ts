import { Effect, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AlertDialog, Button, Popover } from "effect/ui/kit";
import type { Design, Project } from "../../src/api.ts";
import { SwipeToMenu } from "./chats.ts";
import { orphansNote, restoreNote } from "./place-design.ts";
import { deleteLocal, isLocal } from "./store.ts";
import { post, wire } from "./studio.ts";
import { Actions, Icon } from "./ui.ts";

const DeleteMessage = UiSchema.TaggedEnum({
	Close: {},
	ConfirmedDelete: {},
	DeleteFailed: { reason: Schema.String },
	Removed: {},
});
const DeleteEvents = UiSchema.TaggedEnum({ Closed: {}, Deleted: {} });
const subject = { design: wire<Design>(), projects: wire<readonly Project[]>() };

const Remove = Command.make("RemoveDesign", { args: { design: Schema.String } }, ({ design }) =>
	Effect.tryPromise({
		try: () => (isLocal(design) ? deleteLocal(design) : post("designs/delete", { design })),
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: () => DeleteMessage.Removed(), onFailure: (reason) => DeleteMessage.DeleteFailed({ reason }) })),
);

export const DeleteDesignDialog = Html.component({
	name: "DeleteDesignDialog",
	props: Schema.Struct({ ...subject, open: Schema.Boolean }),
	model: Schema.Struct({ removing: Schema.Boolean, deleteError: Schema.NullOr(Schema.String) }),
	message: DeleteMessage,
	events: DeleteEvents,
	restore: false,
}).make({
	init: () => ({ removing: false, deleteError: null }),
	update: {
		Close: ($) => ($.model.removing ? $.model : $.evolve({ deleteError: null }).emit(DeleteEvents.Closed())),
		ConfirmedDelete: ($) => ($.model.removing ? $.model : $.evolve({ removing: true, deleteError: null }).run(Remove.make({ design: $.props.design.id }))),
		DeleteFailed: ($, { reason }) => $.evolve({ removing: false, deleteError: reason }),
		Removed: ($) => $.evolve({ removing: false }).emit(DeleteEvents.Deleted()),
	},
	view: (h, model) => {
		const { design } = h.props;
		return AlertDialog(h, {
			key: "delete",
			props: { open: h.props.open },
			onEmit: {
				RequestedOpen: () => undefined,
				RequestedClose: () => DeleteMessage.Close(),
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
									isLocal(design.id)
										? "This browser has the only copy. You can’t restore it."
										: `${design.versions.length === 1 ? "Its one version goes" : `All ${design.versions.length} versions go`}, and links to it stop working. Prints already queued keep their own file.${orphansNote(h.props.projects ?? [], design.id)} ${restoreNote}`,
								),
							model.deleteError && h.p.class("note-error").attr("role", "alert").children(model.deleteError),
							Actions(
								h,
								Button(h, { onPress: DeleteMessage.ConfirmedDelete(), props: { disabled: model.removing } })
									.class("button danger")
									.children(model.removing && h.span.class("spinner"), "Delete"),
								dialog.initialFocus(dialog.close(h.button.class("button"))).children("Cancel"),
							),
						),
					),
				) ?? h.div.class("hidden"),
		});
	},
});

const RowMessage = UiSchema.TaggedEnum({ Menu: { open: Schema.Boolean }, Confirm: { open: Schema.Boolean }, Removed: {} });
const RowEvents = UiSchema.TaggedEnum({ Deleted: {} });

export const DesignRow = Html.component({
	name: "DesignRow",
	props: Schema.Struct({ ...subject, layout: Schema.Literals(["index", "project", "gallery"]) }),
	model: Schema.Struct({ menu: Schema.Boolean, confirming: Schema.Boolean }),
	message: RowMessage,
	events: RowEvents,
	slots: ["link", "edit"],
	restore: false,
}).make({
	init: () => ({ menu: false, confirming: false }),
	update: {
		Menu: ($, { open }) => $.evolve({ menu: open }),
		Confirm: ($, { open }) => $.evolve({ menu: false, confirming: open }),
		Removed: ($) => $.evolve({ confirming: false }).emit(RowEvents.Deleted()),
	},
	view: (h, model) => {
		const { design, projects, layout } = h.props;
		return h.div
			.class("design-row", layout === "project" && "project-line project-piece", layout === "gallery" && "gallery-row")
			.onMount(SwipeToMenu({ row: true }).pipe(Mount.map(() => RowMessage.Menu({ open: true }))))
			.children(
				h.slots.link,
				h.slots.edit,
				Popover(h, {
					key: "actions",
					props: { open: model.menu, align: "end", sideOffset: 4 },
					onEmit: {
						RequestedOpen: () => RowMessage.Menu({ open: true }),
						RequestedClose: () => RowMessage.Menu({ open: false }),
						Settled: () => undefined,
					},
					view: (popup) =>
						h.div
							.class("design-row-actions")
							.attr("data-swipe-ignore", "")
							.children(
								popup.trigger({ element: h.button.class("icon-button").attr("aria-label", `Actions for ${design.name}`) }).children(Icon(h, "more")),
								popup.portal(h.div)?.children(
									popup.positioner(h.div).children(
										popup.popup(h.div.class("design-actions")).children(
											popup.title(h.h2.class("hidden")).children(design.name),
											Button(h, { onPress: RowMessage.Confirm({ open: true }) })
												.class("design-action danger")
												.children(Icon(h, "trash"), "Delete"),
										),
									),
								),
							),
				}),
				DeleteDesignDialog(h, {
					props: { design, projects, open: model.confirming },
					onEmit: { Closed: () => RowMessage.Confirm({ open: false }), Deleted: () => RowMessage.Removed() },
				}),
			);
	},
});
