import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { NavigationLinks, ToastProvider } from "effect/ui/kit";
import { PRINTER } from "../../src/presets.ts";
import { awaiting, chatView, LogEnd } from "./chat.ts";
import { connectionsView } from "./connections.ts";
import { designsView, designView } from "./designs.ts";
import { draftView } from "./draft.ts";
import { OpenPage } from "./open.ts";
import { printsView } from "./prints.ts";
import { running, slicingView } from "./slicing-page.ts";
import {
	AppRoute,
	ChangeDraft,
	Check,
	Copy,
	Decide,
	DeleteDesign,
	Designs,
	draft,
	events,
	Message,
	Navigation,
	Post,
	Prints,
	PutPrinterOff,
	ReloadDesigns,
	ReloadPrints,
	type Result,
	SendMessage,
	slicing,
	StudioDef,
	Surroundings,
	wasPrinterPutOff,
} from "./studio.ts";
import { Blank, Icon, type IconName } from "./ui.ts";

export const complain = (title: string, description: string) =>
	({ _tag: "RequestedAdd", toast: { id: title, title, description, type: "error", priority: "high", timeout: 10_000 } }) as const;

/** How far one job is, or how many run at the same time. */
const share = (jobs: readonly { progress: number | null }[]) => (jobs.length > 1 ? String(jobs.length) : jobs[0] !== undefined && `${Math.round(jobs[0].progress ?? 0)}%`);

const StudioNoDeps = StudioDef.make({
	init: ($) => ({
		route: $.props.route,
		connected: false,
		fresh: true,
		entries: null,
		results: {},
		live: { draft: [], busy: false, role: "operator", queued: [] },
		account: null,
		connection: null,
		checkingConnection: false,
		printerLater: wasPrinterPutOff(),
		copied: null,
		prints: {},
		decided: [],
		...draft(""),
		files: [],
		sending: false,
		atBottom: true,
		confirmingTopic: false,
		column: null,
		openDesign: null,
		changing: false,
		slices: [],
		ownSlices: [],
		sliceSettings: { profile: PRINTER, mode: "standard", filament: "PLA", supports: false },
	}),
	update: {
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
		ReceivedDraft: ($, { draft }) => $.evolve({ openDesign: draft }),
		ReceivedSlices: ($, { slices }) => $.evolve({ slices }),
		ChangedDraft: ($, { change }) => {
			const { openDesign, changing, live } = $.model;
			if (!openDesign || changing || live.busy) return $.model;
			return $.evolve({ changing: true }).run(ChangeDraft.make({ request: { revision: openDesign.revision, ...change } }));
		},
		SettledDraft: ($, { error }) => {
			const next = $.evolve({ changing: false });
			return error === null ? next : next.send(ToastProvider, complain("The design stays as it was", error));
		},
		SavedDesign: ($, { design, version }) =>
			$.run(ReloadDesigns.make(), Navigation.Design.replace({ params: { id: design }, search: { v: version } }).pipe(Command.asNoop)),
		ClickedDelete: ($, { design }) => $.run(DeleteDesign.make({ design }), Navigation.Designs.replace().pipe(Command.asNoop)),

		ChangedSliceSettings: ($, { settings }) => $.evolve({ sliceSettings: (now) => ({ ...now, ...settings }) }),
		SelectedSliceDesign: ($, { design }) => $.run(Navigation.Slicing.replace({ search: { design } }).pipe(Command.asNoop)),
		ClickedSlice: ($, { id, design, version, name, stl }) =>
			$.evolve({
				ownSlices: (slices) => [{ id, design: { id: design, version }, name, stl, settings: $.model.sliceSettings, status: "slicing", stage: "Waiting", progress: 0 }, ...slices],
			}).run(Navigation.Slicing.push({ search: { job: id } }).pipe(Command.asNoop)),
		ProgressedSlice: ($, { id, change }) => $.evolve({ ownSlices: (slices) => slices.map((slice) => (slice.id === id ? { ...slice, ...change } : slice)) }),

		ReceivedAccount: ($, { account }) => $.evolve({ account }),
		ReceivedConnection: ($, { connection }) => $.evolve({ connection }),
		ClickedSignIn: ($) => $.run(Post.make({ path: "sign-in", body: {} })),
		ClickedCopy: ($, { text }) => $.run(Copy.make({ text })),
		Copied: ($, { text }) => $.evolve({ copied: text }),
		ClickedCheck: ($) => ($.model.checkingConnection ? $.model : $.evolve({ checkingConnection: true }).run(Check.make())),
		SettledCheck: ($, { error }) => {
			const next = $.evolve({ checkingConnection: false });
			return error === null ? next : next.send(ToastProvider, complain("That didn't work", error));
		},
		ClickedPrinterLater: ($) => $.evolve({ printerLater: true }).run(PutPrinterOff.make().pipe(Command.asNoop)),

		UpdatedText: ($, { text }) => $.evolve(draft(text)),
		AddedFiles: ($, { files }) => $.evolve(draft($.model.text, { files: [...$.model.files, ...files] })),
		RejectedFiles: ($) => $.evolve({ sendError: "Only STL, STEP, 3MF and JPEG, PNG or WebP pictures fit here." }),
		RemovedFile: ($, { index }) => $.evolve(draft($.model.text, { files: $.model.files.filter((_, i) => i !== index) })),
		SubmittedMessage: ($, message) => {
			const { text, files, sending, account } = $.model;
			if (sending || account?.signedIn === false || (!text.trim() && files.length === 0)) return $.model;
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
	subscriptions: ({ model, queries }) => {
		const own = model.ownSlices.findLast(({ status }) => status === "slicing");
		return [
			Router.subscription(AppRoute, model.route, (route) => Message.ChangedRoute({ route })),
			// Asked for before the answer about the studio is here, which would only delay the chat.
			AsyncResult.getOrElse(queries.setup, () => undefined)?.connected !== false && events,
			own && slicing(own),
		];
	},
	view: (h, model) => {
		const setup = AsyncResult.getOrElse(h.queries.setup, () => undefined);
		const isAlone = setup?.connected === false;
		const printer = model.connection !== null && model.connection.step !== "unconfigured";
		const waiting = awaiting(model);
		const sliced = running(model);
		const printing = Object.values(model.prints).filter(({ status }) => status === "printing");
		const isDesigning = model.live.busy && model.live.role === "designer" && sliced.length === 0 && (model.openDesign?.bodies ?? 0) > 0;
		const { _tag: here } = model.route;
		const isDesigns = ["Designs", "Design", "Adjust", "Editor", "Draft", "Open"].includes(here) || (isAlone && here === "Chat");
		type Tab = { href: string; icon: IconName; label: string; active: boolean; badge: string | false; about: string };
		const tabs: (Tab | false)[] = [
			!isAlone && { href: AppRoute.Chat.href(), icon: "chat", label: "Chat", active: here === "Chat", badge: waiting > 0 && String(waiting), about: "waiting for your OK" },
			{ href: AppRoute.Designs.href(), icon: "designs", label: "Designs", active: isDesigns, badge: isDesigning && "Live", about: "the agent is at work" },
			{ href: AppRoute.Slicing.href(), icon: "slicing", label: "Slicing", active: here === "Slicing", badge: share(sliced), about: "sliced" },
			!isAlone && { href: AppRoute.Prints.href(), icon: "prints", label: "Prints", active: here === "Prints", badge: share(printing), about: "printed" },
		];
		return h.div.class("shell").children(
			h.div.class("side").children(
				h.p.class("wordmark tag").children(Icon(h, "nozzle"), "Brozzle"),
				NavigationLinks(h, {
					view: (links) =>
						links.root(h.nav.attr("aria-label", "Views")).children(
							links.list(h.ul).children(
								tabs.filter((tab) => tab !== false).map(({ href, icon, label, active, badge, about }) =>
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
			),
			waiting > 0 &&
				model.route._tag !== "Chat" &&
				h.a.class("notice").attr("href", AppRoute.Chat.href()).children(
					Icon(h, "prints"),
					waiting === 1 ? "A print needs your OK" : `${waiting} prints need your OK`,
					Icon(h, "next"),
				),
			AppRoute.match(model.route, {
				Chat: () => (isAlone ? designsView(h, model, setup) : chatView(h, model)),
				Designs: () => designsView(h, model, setup),
				Design: ({ params, search }) => designView(h, "show", params.id, search.v, setup, printer),
				Adjust: ({ params, search }) => designView(h, "adjust", params.id, search.v, setup, printer),
				Editor: ({ params, search }) => designView(h, "editor", params.id, search.v, setup, printer),
				Draft: () => draftView(h, model),
				Open: () =>
					setup ? OpenPage(h, { props: { setup }, onEmit: { Saved: (saved) => Message.SavedDesign(saved) } }) : h.main.class("page").attr("aria-busy", "true"),
				Slicing: ({ search }) => (setup ? slicingView(h, model, setup, printer, search) : h.main.class("page").attr("aria-busy", "true")),
				Prints: () => printsView(h, model),
				Connections: () => connectionsView(h, model, setup),
				NotFound: () => h.main.class("page").children(Blank(h, "Dead end", "This page doesn’t exist.")),
			}),
		);
	},
});

export const Studio = StudioNoDeps.pipe(
	Component.provide(Layer.mergeAll(Surroundings.layer, Designs.layer, Prints.layer, ReloadDesigns.layer, ReloadPrints.layer)),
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
