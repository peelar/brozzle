import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AlertDialog, Button, Popover } from "effect/ui/kit";
import { KEPT_DAYS } from "../../src/pieces.ts";
import type { Design, Project } from "../../src/api.ts";
import { SwipeToMenu } from "./chats.ts";
import { orphansNote, restoreNote } from "./place-design.ts";
import { deleteLocal, isLocal } from "./store.ts";
import { Message, post, StudioDef, type StudioModel, wire } from "./studio.ts";
import { Actions, Icon } from "./ui.ts";

const DeleteMessage = UiSchema.TaggedEnum({
	Close: {},
	ConfirmedDelete: {},
	DeleteFailed: { reason: Schema.String },
	Removed: {},
});
const DeleteEvents = UiSchema.TaggedEnum({ Closed: {}, Deleted: {} });
const subject = { design: wire<Design>(), projects: wire<readonly Project[]>() };

const remove = (design: string) => (isLocal(design) ? deleteLocal(design) : post("designs/delete", { design }));

const Remove = Command.make("RemoveDesign", { args: { design: Schema.String } }, ({ design }) =>
	Effect.tryPromise({
		try: () => remove(design),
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

type Selection = StudioModel["designSelection"];

export function selectDesignRow(selection: Selection, design: string, range: boolean, order: readonly string[]): Selection {
	const from = selection ? order.indexOf(selection.anchor) : -1;
	const to = order.indexOf(design);
	const ids =
		range && from >= 0 && to >= 0
			? [...new Set([...(selection?.ids ?? []), ...order.slice(Math.min(from, to), Math.max(from, to) + 1)])]
			: selection?.ids.includes(design)
				? selection.ids.filter((id) => id !== design)
				: [...(selection?.ids ?? []), design];
	return ids.length ? { ids, anchor: range && from >= 0 ? selection!.anchor : design, confirming: false, error: null } : null;
}

export const RemoveSelectedDesigns = Command.make("RemoveSelectedDesigns", { args: { ids: Schema.Array(Schema.String) } }, ({ ids }) =>
	Effect.promise(async () => {
		const remaining = [];
		let error: string | null = null;
		// The studio already serializes deletes. Keep each result so Retry only submits designs that failed.
		for (const id of ids) {
			try {
				await remove(id);
			} catch (reason) {
				remaining.push(id);
				error ??= reason instanceof Error ? reason.message : String(reason);
			}
		}
		return Message.FinishedDesignDeletion({ remaining, error });
	}),
);

const EscapeSelection = Mount.makeStream("EscapeDesignSelection", {}, () =>
	Stream.callback<void>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const listener = (event: KeyboardEvent) => {
					if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[aria-modal="true"]')) Queue.offerUnsafe(queue, undefined);
				};
				document.addEventListener("keydown", listener);
				return listener;
			}),
			(listener) => Effect.sync(() => document.removeEventListener("keydown", listener)),
		),
	),
);

export const BulkDesignActions = StudioDef.fragment((h, { designSelection, deletingDesigns }: StudioModel) => {
	if (!designSelection) return false;
	const { ids, confirming, error } = designSelection;
	const count = ids.length;
	const local = ids.filter(isLocal).length;
	return h.div
		.class("bulk-designs")
		.onMount(EscapeSelection({}).pipe(Mount.map(() => Message.ClearedDesignSelection())))
		.children(
			h.span.attr("role", "status").children(`${count} selected`),
			Actions(
				h,
				Button(h, { onPress: Message.ConfirmedDesignSelection({ open: true }), props: { disabled: deletingDesigns } })
					.class("button danger")
					.children("Delete"),
				Button(h, { onPress: Message.ClearedDesignSelection(), props: { disabled: deletingDesigns } })
					.class("button")
					.children("Cancel"),
			),
			AlertDialog(h, {
				key: "confirm",
				props: { open: confirming },
				onEmit: {
					RequestedOpen: () => undefined,
					RequestedClose: () => Message.ConfirmedDesignSelection({ open: false }),
					Settled: () => undefined,
				},
				view: (dialog) =>
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup")).children(
								dialog.title(h.h2.class("tag")).children(`Delete ${count} ${count === 1 ? "design" : "designs"}?`),
								dialog
									.description(h.p)
									.children(
										[
											count > local &&
												`All versions and links to the selected studio designs go. Queued prints keep their files. You can restore studio designs for ${KEPT_DAYS} days from Recently deleted.`,
											local > 0 && "This browser has the only copy of each selected browser design. You can’t restore those designs.",
										]
											.filter(Boolean)
											.join(" "),
									),
								error &&
									h.p
										.class("note-error")
										.attr("role", "alert")
										.children(`Couldn’t delete ${count === 1 ? "the remaining design" : `the remaining ${count} designs`}. ${error}`),
								Actions(
									h,
									Button(h, { onPress: Message.DeletedDesignSelection(), props: { disabled: deletingDesigns } })
										.class("button danger")
										.children(deletingDesigns && h.span.class("spinner"), error ? "Retry" : "Delete"),
									dialog.initialFocus(dialog.close(h.button.class("button"))).children("Cancel"),
								),
							),
						),
					) ?? h.div.class("hidden"),
			}),
		);
});

const FocusChecked = Mount.make("FocusSelectedDesign", {}, (button: HTMLElement) =>
	Effect.sync(() => {
		if (button.getAttribute("aria-checked") === "true") button.focus({ preventScroll: true });
		return Component.noop;
	}),
);

const RowMessage = UiSchema.TaggedEnum({ Menu: { open: Schema.Boolean }, Confirm: { open: Schema.Boolean }, Removed: {}, Select: { range: Schema.Boolean } });
const RowEvents = UiSchema.TaggedEnum({ Deleted: {}, Selected: { range: Schema.Boolean } });

export const DesignRow = Html.component({
	name: "DesignRow",
	props: Schema.Struct({ ...subject, layout: Schema.Literals(["index", "project", "gallery"]), selecting: Schema.Boolean, checked: Schema.Boolean }),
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
		Select: ($, { range }) => $.evolve({ menu: false }).emit(RowEvents.Selected({ range })),
	},
	view: (h, model) => {
		const { design, projects, layout, selecting, checked } = h.props;
		return h.div
			.class("design-row", layout === "project" && "project-line project-piece", layout === "gallery" && "gallery-row")
			.onMount(
				SwipeToMenu({ row: true }).pipe(Mount.map((gesture) => (gesture === "held" ? RowMessage.Select({ range: false }) : RowMessage.Menu({ open: true })))),
			)
			.children(
				h.slots.link,
				!selecting && h.slots.edit,
				selecting
					? h.button
							.class("design-row-selection")
							.attrs({ type: "button", role: "checkbox", "aria-checked": checked ? "true" : "false", "aria-label": design.name, "data-swipe-ignore": "" })
							.onMount(FocusChecked({}))
							.on("click", ({ shift }) => RowMessage.Select({ range: shift }))
							.children(h.span.class("design-check").children(checked && Icon(h, "check")))
					: Popover(h, {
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
													Button(h, { onPress: RowMessage.Select({ range: false }) })
														.class("design-action")
														.children(Icon(h, "check"), "Select"),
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
