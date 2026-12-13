import type { Html } from "effect/ui/html";
import type { Chat } from "../../src/api.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, date, Icon } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

/** The prints that wait for an answer. */
export const awaiting = ({ prints, decided }: StudioModel) =>
	Object.entries(prints).flatMap(([job, print]) => (print.status === "awaiting_approval" && !decided.includes(job) ? [print] : []));

const chatLink = (h: H, model: StudioModel, { id, title, at, busy }: Chat) => {
	const isCurrent = model.route._tag === "Chat" && model.chat === id;
	return h.li.key(id).children(
		h.a
			.class("chat-link")
			.attrs({ href: AppRoute.Chat.href({ params: { id } }), title, "aria-current": isCurrent ? "page" : undefined })
			.children(
				h.span.class("chat-name").children(title),
				awaiting(model).some(({ chat }) => chat === id)
					? h.span.class("sticker").attrs({ role: "img", "aria-label": "A print needs your OK" }).children(Icon(h, "prints"), h.span("Your call"))
					: busy
						? h.span.class("rattle").attrs({ role: "img", "aria-label": "Working" })
						: h.span.class("chat-date").children(date(at)),
			),
	);
};

export const chatList = StudioDef.fragment((h, model: StudioModel) => h.ul.class("chat-list").children((model.chats ?? []).map((chat) => chatLink(h, model, chat))));

export const NewChat = (h: H) =>
	h.a.class("icon-button").attrs({ href: AppRoute.NewChat.href(), "aria-label": "New chat", title: "New chat" }).children(Icon(h, "compose"));

export const chatsView = StudioDef.fragment((h, model: StudioModel) =>
	h.main.class("page").children(
		h.header.class("bar").children(h.h1.class("tag").children("Chats"), h.span.class("gap"), NewChat(h)),
		model.chats?.length === 0
			? Blank(h, "No chats yet", "Describe a part to start one.", [h.a.class("button").attr("href", AppRoute.NewChat.href()).children("New chat")])
			: chatList(h, model),
	),
);
