import { Layer, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { NavigationLinks, ToastProvider } from "effect/ui/kit";
import { awaiting, chatView, LogEnd } from "./chat.ts";
import { designsView, designView } from "./designs.ts";
import { printsView } from "./prints.ts";
import { AppRoute, Decide, Designs, draft, events, Message, Navigation, Post, Prints, ReloadDesigns, ReloadPrints, type Result, SendMessage, StudioDef } from "./studio.ts";
import { Blank, Icon } from "./ui.ts";
import { initialTheme, SetTheme, themes } from "./themes.ts";

export const complain = (title: string, description: string) =>
	({ _tag: "RequestedAdd", toast: { id: title, title, description, type: "error", priority: "high", timeout: 10_000 } }) as const;

const StudioNoDeps = StudioDef.make({
	init: ($) => ({
		route: $.props.route,
		theme: initialTheme(),
		connected: false,
		fresh: true,
		entries: null,
		results: {},
		live: { draft: [], busy: false, role: "operator", queued: [] },
		account: { signedIn: true },
		prints: {},
		decided: [],
		...draft(""),
		files: [],
		sending: false,
		atBottom: true,
		confirmingTopic: false,
		column: null,
	}),
	update: {
		PickedTheme: ($, { theme }) => $.evolve({ theme }).run(SetTheme.make({ theme })),
		ChangedRoute: ($, { route }) => $.evolve({ route }),
		OpenedEvents: ($) => $.evolve({ connected: true, fresh: true }).run(ReloadDesigns.make()),
		LostEvents: ($) => $.evolve({ connected: false }),
		ReceivedChat: ($, { update: { entries, ...live } }) => {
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
		ReceivedPrints: ($, { prints }) => $.evolve({ prints }).run(ReloadPrints.make()),
		ReceivedDesigns: ($) => $.run(ReloadDesigns.make()),
		ReceivedAccount: ($, { account }) => $.evolve({ account }),
		ClickedSignIn: ($) => $.run(Post.make({ path: "sign-in", body: {} })),

		UpdatedText: ($, { text }) => $.evolve(draft(text)),
		AddedFiles: ($, { files }) => $.evolve(draft($.model.text, { files: [...$.model.files, ...files] })),
		RejectedFiles: ($) => $.evolve({ sendError: "Only STL, STEP, 3MF and JPEG, PNG or WebP pictures fit here." }),
		RemovedFile: ($, { index }) => $.evolve(draft($.model.text, { files: $.model.files.filter((_, i) => i !== index) })),
		SubmittedMessage: ($, message) => {
			const { text, files, sending, account } = $.model;
			if (sending || !account.signedIn || (!text.trim() && files.length === 0)) return $.model;
			if (files.reduce((size, file) => size + file.size, 0) > 100 * 1024 * 1024) {
				return $.evolve({ sendError: "The files are larger than 100 MB together." });
			}
			const id = $.model.messageId ?? message.id;
			return $.evolve({ sending: true, messageId: id, sendError: null }).run(
				SendMessage.make({ id, text: text.trim(), files }),
				HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop),
			);
		},
		// The cards of prints that ended leave with the next message.
		SucceededSend: ($) =>
			$.evolve({ ...draft(""), files: [], sending: false, decided: (jobs) => jobs.filter((job) => $.model.prints[job]?.status !== "done") }),
		FailedSend: ($, { reason }) => $.evolve({ sending: false, sendError: reason }),

		ClickedDecision: ($, { job, allow }) =>
			$.model.decided.includes(job) ? $.model : $.evolve({ decided: (jobs) => [...jobs, job] }).run(Decide.make({ job, allow })),
		FailedDecide: ($, { job, reason }) =>
			$.evolve({ decided: (jobs) => jobs.filter((other) => other !== job) }).send(ToastProvider, complain("Your answer didn't get through", reason)),

		ToggledRole: ($, { role }) => $.run(Post.make({ path: "role", body: { role } })),
		ClickedStop: ($) => $.run(Post.make({ path: "stop", body: {} })),
		RequestedTopicDialog: ($, { open }) => $.evolve({ confirmingTopic: open }),
		ConfirmedTopic: ($) => $.evolve({ confirmingTopic: false }).run(Post.make({ path: "new-topic", body: {} })),
		FailedPost: ($, { reason }) => $.send(ToastProvider, complain("That didn't work", reason)),

		ScrolledLog: ($, { atBottom }) => $.evolve({ atBottom }),
		ClickedLatest: ($) => $.run(HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop)),

		ClickedDiscuss: ($, { text }) =>
			$.evolve(draft([$.model.text.trim(), text].filter(Boolean).join("\n\n"))).run(Navigation.Chat.push().pipe(Command.asNoop)),
		ClickedNewDesign: ($) => {
			const step = $.evolve(draft($.model.text || "Design ")).run(Navigation.Chat.push().pipe(Command.asNoop));
			return $.model.live.role === "designer" ? step : step.run(Post.make({ path: "role", body: { role: "designer" } }));
		},
		ClickedReload: ($) => $.run(ReloadDesigns.make(), ReloadPrints.make()),
		ToggledColumn: ($, { column }) => $.evolve({ column }),
	},
	subscriptions: ({ model }) => [Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })), events],
	view: (h, model) => {
		const waiting = awaiting(model);
		const running = Object.values(model.prints).find(({ status }) => status === "printing");
		const tabs = [
			{ href: AppRoute.Chat.href(), icon: "chat", label: "Chat", active: model.route._tag === "Chat", badge: waiting > 0 && String(waiting), about: "waiting for your OK" },
			{ href: AppRoute.Designs.href(), icon: "designs", label: "Designs", active: model.route._tag.startsWith("Design"), badge: false, about: "" },
			{ href: AppRoute.Prints.href(), icon: "prints", label: "Prints", active: model.route._tag === "Prints", badge: typeof running?.progress === "number" && `${Math.round(running.progress)}%`, about: "printed" },
		] as const;
		return h.div.class("shell").children(
			h.div.class("side").children(
				h.p.class("wordmark tag").children(Icon(h, "nozzle"), "Brozzle"),
				NavigationLinks(h, {
					view: (links) =>
						links.root(h.nav.attr("aria-label", "Views")).children(
							links.list(h.ul).children(
								tabs.map(({ href, icon, label, active, badge, about }) =>
									links.item(h.li.key(label)).children(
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
				h.label.class("theme-picker").children(
					Icon(h, "palette"),
					h.span.class("hidden").children("Theme"),
					h.select.value(model.theme).on("change", ({ value }) => {
						const theme = themes.find((name) => name === value);
						return theme && Message.PickedTheme({ theme });
					}).children(themes.map((name) => h.option.key(name).attr("value", name).children(name))),
				),
			),
			waiting > 0 &&
				model.route._tag !== "Chat" &&
				h.a.class("notice").attr("href", AppRoute.Chat.href()).children(
					Icon(h, "prints"),
					waiting === 1 ? "A print needs your OK" : `${waiting} prints need your OK`,
					Icon(h, "next"),
				),
			AppRoute.match(model.route, {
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
