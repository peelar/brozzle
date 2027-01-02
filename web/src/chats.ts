import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Chat } from "../../src/api.ts";
import { AppRoute, Message, StudioDef, type StudioModel } from "./studio.ts";
import { Icon, IconButton } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

export const awaiting = ({ prints, decided }: StudioModel) =>
	Object.entries(prints).flatMap(([job, print]) => (print.status === "awaiting_approval" && !decided.includes(job) ? [{ ...print, job }] : []));

/** How far a finger pulls a row to the left before letting go archives it. */
const PULL = 96;

/** A phone has no hover, so a chat is archived by pulling its row to the left, as in a mail app. */
const SwipeAway = Mount.makeStream("SwipeAway", {}, (row: HTMLLIElement) =>
	Stream.callback<void>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const link = row.querySelector<HTMLElement>(".chat-link")!;
				let start: { x: number; y: number } | null = null;
				let pull = 0;
				let sideways: boolean | null = null;
				const move = (x: number, animate: boolean) => {
					link.style.transition = animate ? "" : "none";
					link.style.translate = x ? `${x}px 0` : "";
					row.style.setProperty("--pull", String(Math.min(1, -x / PULL)));
					if (x) row.dataset.pulling = "";
					else delete row.dataset.pulling;
				};
				const onStart = (event: TouchEvent) => {
					const touch = event.touches[0]!;
					start = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
					sideways = null;
					pull = 0;
				};
				const onMove = (event: TouchEvent) => {
					if (!start || sideways === false) return;
					const dx = event.touches[0]!.clientX - start.x;
					const dy = event.touches[0]!.clientY - start.y;
					// The list scrolls up and down, so a row moves only once the finger has clearly gone sideways.
					if (sideways === null) {
						if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
						sideways = Math.abs(dx) > Math.abs(dy);
						if (!sideways) return;
					}
					event.preventDefault();
					pull = Math.min(0, dx);
					move(pull < -PULL ? -PULL + (pull + PULL) / 3 : pull, false);
				};
				const onEnd = () => {
					if (!sideways) return;
					if (pull <= -PULL) {
						move(-row.clientWidth, true);
						Queue.offerUnsafe(queue, undefined);
						// The row leaves the list. Should it stay, for example when the studio refused, it comes back.
						setTimeout(() => move(0, false), 400);
					} else move(0, true);
					start = null;
				};
				// A pull isn't a tap on the chat.
				const onClick = (event: MouseEvent) => {
					if (sideways) event.preventDefault();
					sideways = null;
				};
				row.addEventListener("touchstart", onStart, { passive: true });
				row.addEventListener("touchmove", onMove, { passive: false });
				row.addEventListener("touchend", onEnd);
				row.addEventListener("touchcancel", onEnd);
				row.addEventListener("click", onClick, true);
				return () => {
					row.removeEventListener("touchstart", onStart);
					row.removeEventListener("touchmove", onMove);
					row.removeEventListener("touchend", onEnd);
					row.removeEventListener("touchcancel", onEnd);
					row.removeEventListener("click", onClick, true);
				};
			}),
			(stop) => Effect.sync(stop),
		),
	),
);

/** How far a finger goes to the right across the conversation before the menu opens. */
const REACH = 48;

/** Whether what a finger touches uses a move to the right itself: it turns, scrolls back, takes text, or lies over the page. */
const keepsSwipe = (target: Element, page: HTMLElement) => {
	if (target.closest("[data-swipe-ignore], [role=dialog], input, textarea, select") || !getSelection()?.isCollapsed) return true;
	for (let element: Element | null = target; element && element !== page; element = element.parentElement) {
		// Scrolled sideways, such as a wide table. At its start there is nothing to scroll back to.
		if (element.scrollLeft > 0) return true;
		// A design that turns under the finger leaves the browser the scroll up and down at most.
		if (/^(none|pan-y)$/.test(getComputedStyle(element).touchAction)) return true;
	}
	return false;
};

/** On a phone, open the menu by swiping right. A design row can also be held to select it. */
export const SwipeToMenu = Mount.makeStream("SwipeToMenu", { args: { row: Schema.optionalKey(Schema.Boolean) } }, (page: HTMLElement, { row }) =>
	Stream.callback<"swiped" | "held">((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const narrow = matchMedia("(max-width: 899px)");
				const listening = new AbortController();
				const { signal } = listening;
				let start: { x: number; y: number } | null = null;
				let sideways = false;
				let held = false;
				let timer: ReturnType<typeof setTimeout> | undefined;
				const onStart = (event: TouchEvent) => {
					clearTimeout(timer);
					const touch = event.touches[0]!;
					sideways = false;
					held = false;
					start =
						narrow.matches && (!row || touch.clientX > 24) && event.touches.length === 1 && !keepsSwipe(event.target as Element, page)
							? { x: touch.clientX, y: touch.clientY }
							: null;
					if (row && start && !(event.target as Element).closest("button")) {
						timer = setTimeout(() => {
							held = true;
							Queue.offerUnsafe(queue, "held");
						}, 450);
					}
				};
				const onMove = (event: TouchEvent) => {
					if (!start) return;
					if (held) {
						if (event.cancelable) event.preventDefault();
						return;
					}
					const dx = event.touches[0]!.clientX - start.x;
					const dy = event.touches[0]!.clientY - start.y;
					if (Math.hypot(dx, dy) >= 8) clearTimeout(timer);
					// The first clear move decides. One that scrolls never opens the menu.
					if (!sideways) {
						if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
						sideways = dx > Math.abs(dy);
						if (!sideways) return void (start = null);
					}
					if (event.cancelable) event.preventDefault();
					if (dx < REACH) return;
					start = null;
					Queue.offerUnsafe(queue, "swiped");
				};
				const onEnd = (event: TouchEvent) => {
					// A completed hold consumes the tap that would have opened the design.
					if (held && event.cancelable) event.preventDefault();
					clearTimeout(timer);
					start = null;
					held = false;
				};
				page.addEventListener("touchstart", onStart, { passive: true, signal });
				page.addEventListener("touchmove", onMove, { passive: false, signal });
				page.addEventListener("touchend", onEnd, { passive: false, signal });
				page.addEventListener("touchcancel", onEnd, { signal });
				if (row)
					page.addEventListener(
						"contextmenu",
						(event) => {
							if (start || held) event.preventDefault();
						},
						{ signal },
					);
				return () => {
					clearTimeout(timer);
					listening.abort();
				};
			}),
			(stop) => Effect.sync(stop),
		),
	),
);

/** On a chat the agent works in, in every list of chats. */
export const busyDot = (h: H) => h.span.class("chat-busy").attrs({ role: "img", "aria-label": "On it", title: "On it" });

const chatRow = (h: H, model: StudioModel, { id, title, busy, archived }: Chat) => {
	const isCurrent = model.route._tag === "Chat" && model.chat === id;
	const action = archived ? "Unarchive" : "Archive";
	const toggle = Message.ClickedArchive({ chat: id, archived: !archived });
	const waits = awaiting(model).some(({ chat }) => chat === id);
	const status = waits ? "A print needs your OK" : busy ? "On it" : undefined;
	// The link says it too, because the archive button covers the mark under a pointer or with focus.
	const label = status ? `${title}\n${status}` : title;
	return (
		h.li
			.key(id)
			.class("chat-row")
			// A sideways pull is the row's, not the menu's, which closes with one.
			.attr("data-swipe-ignore", "x")
			.onMount(SwipeAway({}).pipe(Mount.map(() => toggle)))
			.children(
				h.span
					.class("chat-pulled")
					.attr("aria-hidden", "true")
					.children(Icon(h, archived ? "unarchive" : "archive"), action),
				h.a
					.class("chat-link")
					.attrs({ href: AppRoute.Chat.href({ params: { id } }), title: label, "aria-label": label, "aria-current": isCurrent ? "page" : undefined })
					.on("click", () => Message.ToggledMenu({ open: false }))
					.children(
						h.span.class("chat-name").children(title),
						waits ? h.span.class("approval-signal").attrs({ role: "img", "aria-label": status }).children(Icon(h, "prints")) : busy && busyDot(h),
					),
				IconButton(h, { icon: archived ? "unarchive" : "archive", label: action, onPress: toggle })
					.class("chat-archive")
					.attr("aria-label", `${action} “${title}”`),
			)
	);
};

export const chatList = StudioDef.fragment((h, model: StudioModel) => {
	const chats = model.chats ?? [];
	const archived = chats.filter((chat) => chat.archived);
	return h.div.class("chat-lists").children(
		h.ul.class("chat-list").children(chats.filter((chat) => !chat.archived).map((chat) => chatRow(h, model, chat))),
		archived.length > 0 &&
			h.button
				.class("text-button archived-toggle")
				.attrs({ type: "button", "aria-expanded": model.showArchived ? "true" : "false" })
				.on("click", Message.ToggledArchived())
				.children(Icon(h, "archive"), "Archived", h.span.class("count").children(String(archived.length))),
		model.showArchived && archived.length > 0 && h.ul.class("chat-list archived").children(archived.map((chat) => chatRow(h, model, chat))),
	);
});
