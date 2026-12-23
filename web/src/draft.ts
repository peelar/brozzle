import { AsyncResult } from "effect/reactivity";
import { missingChat, withComposer } from "./chat.ts";
import { liveModel, ModelView, Parameters, Problems } from "./model-view.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { crumbs, PageHeader, wayBack } from "./trail.ts";
import { Blank, Icon, IconButton } from "./ui.ts";

/** The last thing the agent said, so that a change can be asked for without leaving. */
const lastWords = ({ live, entries }: StudioModel) => {
	const asked = entries?.findLastIndex(({ type }) => type === "user") ?? -1;
	const said = (entries?.slice(asked + 1) ?? []).flatMap((entry) => (entry.type === "assistant" ? entry.parts : []));
	return [...said, ...live.draft].flatMap((part) => (part.type === "text" && part.text.trim() ? [part.text] : [])).at(-1);
};

export const draftView = StudioDef.fragment((h, model: StudioModel) => {
	const { chat, openDesign: design, live, changing } = model;
	const isLocked = live.busy || changing;
	const words = lastWords(model);
	return (
		missingChat(h, model) ||
		withComposer(h, model, [
			PageHeader(
				h,
				{
					back: wayBack(
						model,
						AsyncResult.getOrElse(h.queries.designs, () => []),
						AppRoute.Chat({ params: { id: chat! } }),
					),
					of: crumbs.chat(chat!, model.chats),
					title: design?.name || "Open design",
					name: !!design?.name,
				},
				[design?.base && h.span.class("sticker").children(`from v${design.base.version}`)],
			),
			design === null || design.bodies === 0
				? h.div
						.key("work")
						.class("draft-work")
						.children(
							Blank(h, "designs", live.busy ? "On it" : "Nothing open", live.busy ? "The shape appears here as it is built." : "Describe a part below."),
						)
				: h.div
						.key(`work-${chat}`)
						.class("draft-work bench-work")
						.children(
							ModelView(h, { ...liveModel(chat!, design), busy: changing }, [
								IconButton(h, {
									icon: "undo",
									label: "Undo",
									disabled: isLocked || !design.undo,
									onPress: Message.ChangedDraft({ change: { step: "undo" } }),
								}),
								IconButton(h, {
									icon: "redo",
									label: "Redo",
									disabled: isLocked || !design.redo,
									onPress: Message.ChangedDraft({ change: { step: "redo" } }),
								}),
							]),
							h.div.class("bench-side").children(
								(live.busy || words) &&
									h.a
										.class("draft-words")
										.attr("href", AppRoute.Chat.href({ params: { id: chat! } }))
										.children(live.busy ? h.span.class("rattle").attr("aria-hidden", "true") : Icon(h, "chat"), h.span(words ?? "At work")),
								Problems(h, design.problems),
								Parameters(h, design.parameters, { disabled: isLocked, onChange: (parameters) => Message.ChangedDraft({ change: { parameters } }) }),
							),
						),
		])
	);
});
