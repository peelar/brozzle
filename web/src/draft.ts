import { AsyncResult } from "effect/reactivity";
import { missingChat, withComposer } from "./chat.ts";
import { liveModel, ModelView, Parameters, Problems } from "./model-view.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { crumbs, PageHeader, wayBack } from "./trail.ts";
import { Blank, Icon, IconButton } from "./ui.ts";
import { backFrom, forwardFrom } from "../../src/history.ts";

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
	// Back goes through the steps that aren't saved, then through the saved versions. Forward returns the same way.
	const { base, unsaved = true, undo = 0, redo = 0 } = design ?? {};
	const saved = AsyncResult.getOrElse(h.queries.designs, () => []).find(({ id }) => id === base?.id);
	const canBack = (unsaved && undo > 0) || (saved && base && (unsaved || backFrom(saved, base.version) !== undefined));
	const canForward = redo > 0 || (saved && base && !unsaved && forwardFrom(saved, base.version) !== undefined);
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
				[design?.base && h.span.class("status-text").children(`${design.unsaved === false ? "" : "from "}v${design.base.version}`)],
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
									label: "Back",
									disabled: isLocked || !canBack,
									onPress: Message.ChangedDraft({ change: { step: "back" } }),
								}),
								IconButton(h, {
									icon: "redo",
									label: "Forward",
									disabled: isLocked || !canForward,
									onPress: Message.ChangedDraft({ change: { step: "forward" } }),
								}),
							]),
							h.div.class("bench-side").children(
								(live.busy || words) &&
									h.a
										.class("draft-words")
										.attr("href", AppRoute.Chat.href({ params: { id: chat! } }))
										.children(live.busy ? h.span.class("rattle").attr("aria-hidden", "true") : Icon(h, "chat"), h.span(words ?? "On it")),
								Problems(h, design.problems),
								Parameters(h, design.parameters, { disabled: isLocked, onChange: (parameters) => Message.ChangedDraft({ change: { parameters } }) }),
							),
						),
		])
	);
});
