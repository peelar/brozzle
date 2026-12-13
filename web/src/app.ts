import { Layer, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { NavigationLinks, ToastProvider } from "effect/ui/kit";
import { chatView, LogEnd } from "./chat.ts";
import { awaiting, chatList, chatsView } from "./chats.ts";
import { designsView, designView } from "./designs.ts";
import { printsView } from "./prints.ts";
import { AppRoute, CHANGED, Decide, Designs, draftOf, events, Message, Navigation, Prints, ReloadDesigns, ReloadPrints, type Result, SendMessage, SignIn, Stop, StudioDef, withDraft, withoutDraft } from "./studio.ts";
import { Blank, Icon } from "./ui.ts";

export const complain = (title: string, description: string) =>
	({ _tag: "RequestedAdd", toast: { id: title, title, description, type: "error", priority: "high", timeout: 10_000 } }) as const;

/** A chat before anything of it has come in. A new one has nothing to wait for. */
const openChat = (chat: string | null) => ({
	chat,
	missing: false,
	fresh: true,
	entries: chat === null ? [] : null,
	results: {},
	live: { draft: [], busy: false, queued: [] },
	atBottom: true,
});
/** The chat a route shows. Undefined for the other views, which leave it open. */
const chatOf = (route: typeof AppRoute.Type) => (route._tag === "Chat" ? route.params.id : route._tag === "NewChat" ? null : undefined);

const StudioNoDeps = StudioDef.make({
	init: ($) => ({
		route: $.props.route,
		...openChat(chatOf($.props.route) ?? null),
		chats: null,
		lost: false,
		account: { signedIn: true },
		prints: {},
		decided: [],
		drafts: {},
		column: null,
	}),
	update: {
		ChangedRoute: ($, { route }) => {
			const chat = chatOf(route);
			return $.evolve({ route, ...(chat !== undefined && chat !== $.model.chat && openChat(chat)) });
		},
		OpenedEvents: ($) => $.evolve({ lost: false, fresh: true }).run(ReloadDesigns.make()),
		LostEvents: ($) => $.evolve({ lost: true }),
		ReceivedChat: ($, { chat, update }) => {
			if (chat !== $.model.chat) return $.model;
			if (update === null) return $.evolve({ missing: true });
			const { entries, ...live } = update;
			const before = $.model.fresh ? [] : ($.model.entries ?? []);
			const results = entries.filter((entry): entry is Result => entry.type === "result");
			return $.evolve({
				fresh: false,
				live,
				entries: [...before, ...entries],
				results: {
					...($.model.fresh ? {} : $.model.results),
					...Object.fromEntries(results.map((result) => [result.callId, result])),
				},
			});
		},
		ReceivedChats: ($, { chats }) => $.evolve({ chats }),
		ReceivedPrints: ($, { prints }) => $.evolve({ prints }).run(ReloadPrints.make()),
		ReceivedDesigns: ($) => $.run(ReloadDesigns.make()),
		ReceivedAccount: ($, { account }) => $.evolve({ account }),
		ClickedSignIn: ($) => $.run(SignIn.make()),

		UpdatedText: ($, { text }) => $.evolve(withDraft($.model, $.model.chat, { ...CHANGED, text })),
		AddedFiles: ($, { files }) =>
			$.evolve(withDraft($.model, $.model.chat, { ...CHANGED, files: [...draftOf($.model, $.model.chat).files, ...files] })),
		RejectedFiles: ($) => $.evolve(withDraft($.model, $.model.chat, { error: "Only STL, STEP, 3MF and JPEG, PNG or WebP pictures fit here." })),
		RemovedFile: ($, { index }) =>
			$.evolve(withDraft($.model, $.model.chat, { ...CHANGED, files: draftOf($.model, $.model.chat).files.filter((_, i) => i !== index) })),
		SubmittedMessage: ($, message) => {
			const { chat } = $.model;
			const { text, files, sending, messageId } = draftOf($.model, chat);
			if (sending || !$.model.account.signedIn || (!text.trim() && files.length === 0)) return $.model;
			if (files.reduce((size, file) => size + file.size, 0) > 100 * 1024 * 1024) {
				return $.evolve(withDraft($.model, chat, { error: "The files are larger than 100 MB together." }));
			}
			const id = messageId ?? message.id;
			return $.evolve(withDraft($.model, chat, { sending: true, messageId: id, error: null })).run(
				SendMessage.make({ chat, id, text: text.trim(), files }),
				HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop),
			);
		},
		SucceededSend: ($, { from, to }) => {
			const { model } = $;
			// The new chat that was open is this one now.
			const isStarted = from === null && model.chat === null;
			const next = $.evolve({
				...withoutDraft(model, from),
				...(isStarted && openChat(to)),
				// The cards of prints that ended leave with the next message.
				decided: model.decided.filter((job) => model.prints[job]?.status !== "done" || model.prints[job].chat !== to),
			});
			return isStarted && model.route._tag === "NewChat" ? next.run(Navigation.Chat.replace({ params: { id: to } }).pipe(Command.asNoop)) : next;
		},
		FailedSend: ($, { from, reason }) => $.evolve(withDraft($.model, from, { sending: false, error: reason })),

		ClickedDecision: ($, { job, allow }) =>
			$.model.decided.includes(job) ? $.model : $.evolve({ decided: (jobs) => [...jobs, job] }).run(Decide.make({ job, allow })),
		FailedDecide: ($, { job, reason }) =>
			$.evolve({ decided: (jobs) => jobs.filter((other) => other !== job) }).send(ToastProvider, complain("Your answer didn't get through", reason)),

		ClickedStop: ($) => ($.model.chat === null ? $.model : $.run(Stop.make({ chat: $.model.chat }))),
		FailedPost: ($, { reason }) => $.send(ToastProvider, complain("That didn't work", reason)),

		ScrolledLog: ($, { atBottom }) => $.evolve({ atBottom }),
		ClickedLatest: ($) => $.run(HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop)),

		ClickedDiscuss: ($, { text }) =>
			$.evolve(withDraft($.model, null, { ...CHANGED, text: [draftOf($.model, null).text.trim(), text].filter(Boolean).join("\n\n") })).run(
				Navigation.NewChat.push().pipe(Command.asNoop),
			),
		ClickedNewDesign: ($) =>
			$.evolve(withDraft($.model, null, { ...CHANGED, text: draftOf($.model, null).text || "Design " })).run(Navigation.NewChat.push().pipe(Command.asNoop)),
		ClickedReload: ($) => $.run(ReloadDesigns.make(), ReloadPrints.make()),
		ToggledColumn: ($, { column }) => $.evolve({ column }),
	},
	subscriptions: ({ model }) => [Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })), events(model.chat)],
	view: (h, model) => {
		const waiting = awaiting(model);
		const shown = chatOf(model.route);
		const elsewhere = waiting.filter(({ chat }) => chat !== shown);
		const running = Object.values(model.prints).find(({ status }) => status === "printing");
		const tabs = [
			// A phone goes back to the open chat. With more room the chats have a list of their own, so this starts one.
			{
				href: model.chat === null ? AppRoute.NewChat.href() : AppRoute.Chat.href({ params: { id: model.chat } }),
				icon: "chat",
				label: "Chat",
				only: "only-narrow",
				active: shown !== undefined || model.route._tag === "Chats",
				badge: waiting.length > 0 && String(waiting.length),
				about: "waiting for your OK",
			},
			{ href: AppRoute.NewChat.href(), icon: "compose", label: "New chat", only: "only-wide", active: model.route._tag === "NewChat", badge: false, about: "" },
			{ href: AppRoute.Designs.href(), icon: "designs", label: "Designs", only: "", active: model.route._tag.startsWith("Design"), badge: false, about: "" },
			{ href: AppRoute.Prints.href(), icon: "prints", label: "Prints", only: "", active: model.route._tag === "Prints", badge: typeof running?.progress === "number" && `${Math.round(running.progress)}%`, about: "printed" },
		] as const;
		return h.div.class("shell").children(
			h.div.class("side").children(
				h.p.class("wordmark").children("Brozzle"),
				NavigationLinks(h, {
					view: (links) =>
						links.root(h.nav.attr("aria-label", "Views")).children(
							links.list(h.ul).children(
								tabs.map(({ href, icon, label, only, active, badge, about }) =>
									links.item(h.li.key(label).class(only)).children(
										links.link({ element: h.a.attr("href", href), active }).children(
											Icon(h, icon),
											h.span.class("label").children(label),
											badge && h.span.class("badge").children(badge, h.span.class("hidden").children(` ${about}`)),
										),
									),
								),
							),
						),
				}),
				(model.chats?.length ?? 0) > 0 &&
					h.nav.class("side-chats").attr("aria-label", "Chats").children(h.h2.class("eyebrow").children("Chats"), chatList(h, model)),
			),
			elsewhere.length > 0 &&
				model.route._tag !== "Chats" &&
				h.a.class("notice").attr("href", AppRoute.Chat.href({ params: { id: elsewhere[0]!.chat } })).children(
					Icon(h, "prints"),
					elsewhere.length === 1 ? "A print needs your OK" : `${elsewhere.length} prints need your OK`,
					Icon(h, "next"),
				),
			AppRoute.match(model.route, {
				NewChat: () => chatView(h, model),
				Chats: () => chatsView(h, model),
				Chat: () => chatView(h, model),
				Designs: () => designsView(h),
				Design: ({ params, search }) => designView(h, params.id, search.v),
				Prints: () => printsView(h, model),
				NotFound: () => h.main.class("page").children(Blank(h, "Dead end", "This page doesn’t exist.")),
			}),
		);
	},
});

export const Studio = StudioNoDeps.pipe(
	Component.provide(Layer.mergeAll(Designs.layer, Prints.layer, ReloadDesigns.layer, ReloadPrints.layer)),
);

/** The toasts wrap the studio because a component can only send to a provider above it. */
export const App = Html.component({
	name: "App",
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Null,
	message: Schema.Never,
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		ToastProvider(h, {
			props: { swipeDirections: ["up", "right"] },
			view: (toasts) =>
				h.div.class("contents").children(
					Studio(h, { props: { route: h.props.route } }),
					toasts.viewport(h.div.class("toasts")).children(
						toasts.toasts.map((toast) =>
							toasts.root({ element: h.div.class("toast"), toast }).children(
								h.div(
									toasts.title({ element: h.strong, toast }).children(toast.title),
									toasts.description({ element: h.p, toast }).children(toast.description),
								),
								toasts.close({ element: h.button.class("icon-button").attr("aria-label", "Dismiss"), toast }).children(Icon(h, "close")),
							),
						),
					),
				),
		}),
});
