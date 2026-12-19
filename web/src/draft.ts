import { AsyncResult } from "effect/reactivity";
import type { AssistantPart } from "../../src/api.ts";
import { missingChat, withComposer } from "./chat.ts";
import { liveModel, ModelView, Parameters, Problems } from "./model-view.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, Icon, IconButton, IconLink } from "./ui.ts";

/** The last thing the agent said or does, so that a change can be asked for without leaving. */
const lastWords = ({ live, entries }: StudioModel) => {
	const asked = entries?.findLastIndex(({ type }) => type === "user") ?? -1;
	const last = entries?.slice(asked + 1).findLast((entry) => entry.type === "assistant" && entry.parts.some(({ type }) => type === "text"));
	const parts: readonly AssistantPart[] = live.draft.length > 0 ? live.draft : last?.type === "assistant" ? last.parts : [];
	const part = parts.at(-1);
	return part?.type === "call" ? part.name.replaceAll("_", " ") : part?.text;
};

export const draftView = StudioDef.fragment((h, model: StudioModel) => {
	const { chat, openDesign: design, live, changing } = model;
	const isLocked = live.busy || changing;
	const words = lastWords(model);
	return (
		missingChat(h, model) ||
		withComposer(
			h,
			model,
			AsyncResult.getOrElse(h.queries.designs, () => []),
			AsyncResult.getOrElse(h.queries.agents, () => null),
			[
				h.header
					.key("bar")
					.class("bar")
					.children(
						IconLink(h, { icon: "back", label: "All designs", href: AppRoute.Designs.href() }).class("only-wide"),
						// A phone has no list of chats next to it to go back with.
						IconLink(h, { icon: "back", label: "Back to the chat", href: AppRoute.Chat.href({ params: { id: chat! } }) }).class("only-narrow"),
						h.h1.class("tag").children(design?.name || "Open design"),
						design?.base && h.span.class("sticker").children(`from v${design.base.version}`),
					),
				design === null || design.bodies === 0
					? h.div
							.key("work")
							.class("draft-work")
							.children(Blank(h, live.busy ? "On it" : "Nothing open", live.busy ? "The shape appears here as it is built." : "Describe a part below."))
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
			],
		)
	);
});
