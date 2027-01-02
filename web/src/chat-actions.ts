import { AlertDialog, Button, Dialog, Popover } from "effect/ui/kit";
import type { Chat, Project } from "../../src/api.ts";
import { MAX_CHAT_TITLE } from "../../src/portable.ts";
import { Message, StudioDef, type StudioModel } from "./studio.ts";
import { Actions, Icon } from "./ui.ts";

export const chatActions = StudioDef.fragment((h, model: StudioModel, chat: Chat, projects: readonly Project[]) => {
	const { id, title, archived } = chat;
	const current = projects.filter((project) => project.chats.includes(id));
	const edit = model.chatEdit;
	const open = (action: "rename" | "move" | "delete", value = "") => Message.OpenedChatEdit({ chat: id, action, value });
	const menu = Popover(h, {
		key: "chat-actions",
		props: { open: model.chatMenu, id: "chat-actions", triggerId: "chat-actions-trigger", align: "end", sideOffset: 4 },
		onEmit: {
			RequestedOpen: () => Message.ToggledChatMenu({ open: true }),
			RequestedClose: () => Message.ToggledChatMenu({ open: false }),
			Settled: () => undefined,
		},
		view: (popup) =>
			h.div.children(
				popup.trigger({ element: h.button.class("icon-button").attrs({ id: "chat-actions-trigger", "aria-label": "Chat actions" }) }).children(Icon(h, "more")),
				popup.portal(h.div)?.children(
					popup.positioner(h.div).children(
						popup.popup(h.div.class("design-actions")).children(
							popup.title(h.h2.class("hidden")).children(title),
							Button(h, { onPress: open("rename", title) })
								.class("design-action")
								.children(Icon(h, "edit"), "Rename"),
							projects.length > 0 &&
								Button(h, { onPress: open("move", current[0]?.id) })
									.class("design-action")
									.children(Icon(h, "open"), "Move to project"),
							Button(h, { onPress: Message.ClickedArchive({ chat: id, archived: !archived }) })
								.class("design-action")
								.children(Icon(h, archived ? "unarchive" : "archive"), archived ? "Unarchive" : "Archive"),
							Button(h, { onPress: open("delete") })
								.class("design-action danger")
								.children(Icon(h, "trash"), "Delete"),
						),
					),
				),
			),
	});
	if (!edit) return menu;
	const { action, value, saving, error } = edit;
	const onEmit = { RequestedOpen: () => undefined, RequestedClose: () => Message.CancelledChatEdit(), Settled: () => undefined };
	const problem = error && h.p.class("note-error").attr("role", "alert").children(error);
	const cancel = h.button.class("button").attr("type", "button").disabled(saving).on("click", Message.CancelledChatEdit()).children("Cancel");
	if (action === "delete")
		return [
			menu,
			AlertDialog(h, {
				key: "delete-chat",
				props: { open: true },
				onEmit,
				view: (dialog) =>
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup")).children(
								dialog.title(h.h2.class("tag")).children("Delete chat?"),
								dialog.description(h.p).children(`You can’t restore “${title}” or its draft. Saved designs and print history stay.`),
								problem,
								Actions(
									h,
									Button(h, { onPress: Message.SubmittedChatEdit(), props: { disabled: saving } })
										.class("button danger")
										.children(saving && h.span.class("spinner"), "Delete"),
									dialog.initialFocus(cancel),
								),
							),
						),
					) ?? h.div.class("hidden"),
			}),
		];
	const rename = action === "rename";
	const leaving = current.filter((project) => project.id !== value).map((project) => project.name);
	const unchanged = rename ? !value.trim() || value.trim() === title : !leaving.length && (current[0]?.id ?? "") === value;
	return [
		menu,
		Dialog(h, {
			key: action,
			props: { open: true },
			onEmit,
			view: (dialog) =>
				dialog.portal(h.div)?.children(
					dialog.backdrop(h.div.class("backdrop")),
					dialog.viewport(h.div.class("viewport")).children(
						dialog.popup(h.div.class("popup")).children(
							dialog.title(h.h2.class("tag")).children(rename ? "Rename chat" : "Move to project"),
							h.form
								.class("fields")
								.on("submit", () => Message.SubmittedChatEdit())
								.children(
									rename
										? h.label.class("field").children(
												"Chat name",
												dialog.initialFocus(
													h.input
														.attrs({ maxlength: String(MAX_CHAT_TITLE), required: "" })
														.value(value)
														.disabled(saving)
														.on("input", ({ value }) => Message.ChangedChatEdit({ value })),
												),
											)
										: h.label.class("field").children(
												"Project",
												h.select
													.value(value)
													.disabled(saving)
													.on("change", ({ value }) => Message.ChangedChatEdit({ value }))
													.children(
														h.option.attr("value", "").children("No project"),
														projects.map((project) => h.option.key(project.id).attr("value", project.id).children(project.name)),
													),
											),
									!rename &&
										dialog
											.description(h.p)
											.children(
												leaving.length ? `This chat will leave ${new Intl.ListFormat("en").format(leaving)}. ` : "",
												"Saved designs stay in their projects.",
											),
									problem,
									Actions(
										h,
										Button(h, { props: { type: "submit", disabled: saving || unchanged } })
											.class("button primary")
											.children(saving && h.span.class("spinner"), rename ? "Save" : "Move"),
										cancel,
									),
								),
						),
					),
				) ?? h.div.class("hidden"),
		}),
	];
});
