import type { Html } from "effect/ui/html";
import type { Chat } from "../../src/api.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { Icon } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

/** The prints that wait for an answer. */
export const awaiting = ({ prints, decided }: StudioModel) =>
	Object.entries(prints).flatMap(([job, print]) => (print.status === "awaiting_approval" && !decided.includes(job) ? [{ ...print, job }] : []));

const chatLink = (h: H, model: StudioModel, { id, title, busy }: Chat) => {
	const isCurrent = model.route._tag === "Chat" && model.chat === id;
	return h.li.key(id).children(
		h.a
			.class("chat-link")
			.attrs({ href: AppRoute.Chat.href({ params: { id } }), title, "aria-current": isCurrent ? "page" : undefined })
			.on("click", () => Message.ToggledMenu({ open: false }))
			.children(
				h.span.class("chat-name").children(title),
				awaiting(model).some(({ chat }) => chat === id)
					? h.span.class("sticker").attrs({ role: "img", "aria-label": "A print needs your OK" }).children(Icon(h, "prints"))
					: busy && h.span.class("rattle").attrs({ role: "img", "aria-label": "Working" }),
			),
	);
};

export const chatList = StudioDef.fragment((h, model: StudioModel) =>
	h.ul.class("chat-list").children((model.chats ?? []).map((chat) => chatLink(h, model, chat))),
);
