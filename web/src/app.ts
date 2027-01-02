import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";
import { Drawer, NavigationLinks, Toaster, ToasterRelay, ToastProvider } from "effect/ui/kit";
import type { AssistantPart, ChatEntry } from "../../src/api.ts";
import { PRINTER } from "../../src/presets.ts";
import { cleanText, MAX_CHAT_TITLE } from "../../src/portable.ts";
import { FILAMENT_NAMES } from "../../src/project.ts";
import { browserDefaults, RememberPrinter } from "./browser-printer.ts";
import { cadFor } from "./cad.ts";
import { chatEntry } from "./chat-entry.ts";
import { ATTACHABLE, chatView, LogEnd, PHOTOS, MessageBox, ActiveReference, printJobView, suggestedReplies } from "./chat.ts";
import { InlineBox } from "./inline-message.ts";
import { awaiting, chatList } from "./chats.ts";
import { isLocal } from "./store.ts";
import { settingsLink, settingsView } from "./settings.ts";
import { workspace } from "./account-panel.ts";
import { isDesktopAgent } from "./portal-common.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { firstRun, printerStep, signIn } from "./connections.ts";
import { BulkDesignActions, RemoveSelectedDesigns, selectDesignRow } from "./design-actions.ts";
import { designsView, designView } from "./designs.ts";
import { draftView } from "./draft.ts";
import { instructionsView } from "./instructions.ts";
import { OpenPage } from "./open.ts";
import { printName, printerStatus, statusLabel } from "./printing.ts";
import { remixPage } from "./remix.ts";
import { projectsView } from "./projects.ts";
import { printRecordView, printsView } from "./prints.ts";
import { slicingView } from "./slicing-page.ts";
import {
	AgentModels,
	AppRoute,
	Archive,
	EditChat,
	AttachModel,
	ChooseAgent,
	ReloadAgentModels,
	CHANGED,
	CHIP,
	ChangeDraft,
	Check,
	choseMcp,
	Copy,
	Decide,
	Designs,
	draftOf,
	events,
	isNewChat,
	needsBoard,
	keepDrafts,
	looking,
	comingBack,
	keptDrafts,
	Message,
	Navigation,
	Prints,
	QueuePrinters,
	Whereabouts,
	Undo,
	ReloadPlace,
	SignOut,
	QueueRequest,
	AnswerAlert,
	PutPrinterOff,
	RememberMcp,
	ReadPairing,
	DeletedProjects,
	Projects,
	ReloadProjects,
	CheckBuild,
	ReloadDesigns,
	ReloadPrints,
	type Result,
	SendMessage,
	SignIn,
	Disconnect,
	slicing,
	Stop,
	StudioDef,
	type StudioModel,
	Surroundings,
	wasPrinterPutOff,
	withDraft,
	withoutDraft,
} from "./studio.ts";
import { expire, post } from "./toasts.ts";
import { follow, homeOf, ReturnToDesign, wayBack, wayFrom } from "./trail.ts";
import { GoToVersion, versionOf } from "./versions.ts";
import { Blank, Icon, type IconName, Wordmark } from "./ui.ts";

const officialDesktopDownload = "https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip";
const desktopDownload = (() => {
	try {
		const url = new URL(import.meta.env.VITE_DESKTOP_DOWNLOAD_URL ?? officialDesktopDownload);
		if (url.protocol === "https:" && !url.username && !url.password) return url.href;
	} catch {
		// An invalid override leaves the download link hidden.
	}
})();

export const complain = (title: string, description: string) => post({ id: title, title, description, type: "error", priority: "high" });

/** How far one job is, or how many run at the same time. Nothing while the printer doesn't say how far it is. */
const share = (jobs: readonly { progress: number | null }[]) => (jobs.length > 1 ? String(jobs.length) : jobs[0]?.progress != null && `${jobs[0].progress}%`);
/** A chat before anything of it has come in. A new one has nothing to wait for. */
const openChat = (chat: string | null) => ({
	chat,
	missing: false,
	fresh: true,
	entries: chat === null ? [] : null,
	results: {},
	live: { draft: [], busy: false, queued: [] },
	tool: null,
	openDesign: null,
	races: [],
	changing: false,
	atBottom: true,
	unread: false,
});
/** How many characters the agent has written, the answer being written included. */
const written = (entries: readonly ChatEntry[], draft: readonly AssistantPart[]) =>
	[...entries.flatMap((entry) => (entry.type === "assistant" ? entry.parts : [])), ...draft].reduce(
		(length, part) => length + (part.type === "text" ? part.text.length : 0),
		0,
	);
/** The chat a route shows. Undefined for the other views, which leave it open. */
const chatOf = (route: typeof AppRoute.Type) => (route._tag === "Chat" || route._tag === "Draft" ? route.params.id : isNewChat(route) ? null : undefined);

const deadEnd = <M>(h: Html.H<M>) =>
	h.main
		.class("page")
		.children(
			h.header.class("bar").children(h.h1.class("tag").children("Dead end")),
			Blank(h, "file", "Page missing", "It was deleted, or the link is wrong."),
		);
const inCloud = () => typeof document !== "undefined" && !!document.documentElement.dataset.library;
const inDesktop = () => isDesktopAgent(globalThis.navigator?.userAgent);

declare global {
	interface Window {
		brozzleDesktop?: { version: string; changeStudio?: boolean; releaseChannel?: boolean };
	}
}

const downloadUrl = () => (inDesktop() ? undefined : desktopDownload);
/** The install script fetches the official release, so a build pointed at another one offers only its download. */
const installCommand = () =>
	downloadUrl() === officialDesktopDownload ? "curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/desktop/install.sh | sh" : undefined;

const OpenProjects = Mount.make("OpenProjects", {}, () => Effect.succeed(Message.OpenedDesigns()));

/** The views and the chats. With room they stand next to the page, and on a phone they are in the menu. */
const navigation = StudioDef.fragment((h, model: StudioModel, place: "rail" | "menu") => {
	const { _tag: here } = model.route;
	const linked = workspace();
	const devices = AsyncResult.getOrElse(h.queries.place, () => undefined);
	const macConnected = devices && (devices.studio.mac || devices.sessions.some(({ userAgent }) => isDesktopAgent(userAgent)));
	const download = (!linked || (devices && !macConnected)) && downloadUrl();
	// The same board as on the home and Printing pages, so that they agree.
	const board = needsBoard(model) ? AsyncResult.getOrElse(h.queries.board, () => null) : null;
	const status = model.alerts.some(({ state }) => state === "open") ? "attention" : printerStatus(model.connection);
	const isProjects = ["Projects", "Project", "ProjectChat", "Open", "Designs", "Design", "Instructions", "Remix", "Adjust", "Editor", "Draft"].includes(here);
	type View = {
		href: string;
		icon: IconName;
		label: string;
		active: boolean;
		badge?: string | false;
		status?: ReturnType<typeof printerStatus>;
	};
	const views: (View | false)[] = [
		// The menu has a button for it.
		place === "rail" && { href: AppRoute.NewChat.href(), icon: "compose", label: "New chat", active: isNewChat(model.route) && here !== "ProjectChat" },
		{ href: AppRoute.Projects.href(), icon: "open", label: "Projects", active: isProjects },
		{
			href: AppRoute.Prints.href(),
			icon: "prints",
			label: "Printing",
			active: here === "Slicing" || here === "Prints" || here === "PrintRecord" || here === "PrintJob",
			badge: share(board?.printing ?? []),
			status: status === "connected" ? undefined : status,
		},
	];
	return [
		NavigationLinks(h, {
			key: "views",
			view: (links) =>
				links.root(h.nav.attr("aria-label", "Views")).children(
					links.list(h.ul).children(
						views
							.filter((view) => view !== false)
							.map(({ href, icon, label, active, badge, status }) =>
								links.item(h.li.key(label)).children(
									links
										.link({
											element: h.a.attrs({ href, "aria-description": status && statusLabel[status] }).on("click", () => Message.ToggledMenu({ open: false })),
											active,
										})
										.children(
											Icon(h, icon),
											h.span.class("label").children(label),
											status &&
												h.span
													.class("printer-status")
													.attrs({
														"data-state": status,
														"aria-hidden": "true",
														title: statusLabel[status],
													})
													.children(status === "attention" && "!"),
											badge && h.span.class("badge").children(badge, h.span.class("hidden").children(" printed")),
										),
								),
							),
					),
				),
		}),
		(model.chats?.length ?? 0) > 0 &&
			h.nav.key("chats").class("side-chats").attr("aria-label", "Chats").children(h.h2.class("eyebrow").children("Chats"), chatList(h, model)),
		// Offer the first pairing here. Further devices can be added in Settings.
		place === "rail" &&
			devices?.sessions.length === 1 &&
			h.a.key("connect").class("connect-device").attr("href", AppRoute.Connect.href()).children(Icon(h, "devices"), "Connect a device"),
		place === "rail" &&
			h.footer.children(
				settingsLink(h, model, "rail"),
				download &&
					h.a.class("mac-download").attrs({ href: download, target: "_blank", rel: "noopener noreferrer" }).children(Icon(h, "download"), "Download for Mac"),
			),
	];
});

/** The one way around on a phone. A page below another one has its way back in the same place instead. */
const menu = StudioDef.fragment((h, model: StudioModel) => {
	const visibleChat = chatOf(model.route);
	const hasOtherWork = model.chats?.some(({ id, busy }) => busy && id !== visibleChat);
	const isPrinting = Object.values(model.prints).some(({ status }) => status === "printing") || printerStatus(model.connection) === "printing";
	const activity = isPrinting ? "a print is running" : hasOtherWork ? "a chat is active" : undefined;
	const close = () => Message.ToggledMenu({ open: false });
	return Drawer(h, {
		props: { open: model.menu, swipeDirection: "left" },
		onEmit: {
			RequestedOpen: () => Message.ToggledMenu({ open: true }),
			RequestedClose: close,
			Settled: () => undefined,
			Snapped: () => undefined,
		},
		view: (drawer) =>
			h.div
				.class("menu-place")
				.children(
					drawer
						.trigger(h.button.class("icon-button menu-button").attrs({ "aria-label": activity ? `Menu, ${activity}` : "Menu", title: "Menu" }))
						.children(Icon(h, "menu"), activity && h.span.class("menu-dot")),
					drawer
						.portal(h.div)
						?.children(
							drawer.backdrop(h.div.class("backdrop")),
							drawer
								.viewport(h.div.class("menu-viewport"))
								.children(
									drawer
										.popup(h.div.class("side menu"))
										.children(
											h.header.children(
												drawer.title(h.h2.class("hidden")).children("Menu"),
												Wordmark(h, AppRoute.NewChat.href()).on("click", close),
												drawer.close(h.button.class("icon-button").attrs({ "aria-label": "Close the menu", title: "Close" })).children(Icon(h, "close")),
											),
											h.div.class("menu-scroll").children(navigation(h, model, "menu")),
											h.footer.children(
												h.a.class("button primary").attr("href", AppRoute.NewChat.href()).on("click", close).children(Icon(h, "compose"), "New chat"),
												settingsLink(h, model, "menu").on("click", close),
											),
										),
								),
						),
				),
	});
});

const StudioNoDeps = StudioDef.make({
	init: ($) => {
		const defaults = inCloud() ? browserDefaults() : undefined;
		return $.set({
			route: $.props.route,
			designSelection: null,
			deletingDesigns: false,
			back: wayFrom($.props.route),
			...openChat(chatOf($.props.route) ?? null),
			chats: null,
			menu: false,
			showArchived: false,
			settingsMenu: false,
			toolsMenu: false,
			choosingDesign: false,
			picker: null,
			chatMenu: false,
			chatEdit: null,
			agentMenu: false,
			providerPanel: null,
			newAgent: {},
			lost: false,
			account: null,
			connection: null,
			checkingConnection: false,
			printerLater: wasPrinterPutOff(),
			mcpChosen: choseMcp(),
			signingOut: false,
			copied: null,
			prints: {},
			decided: [],
			drafts: keptDrafts(),
			voice: null,
			column: null,
			slices: [],
			ownSlices: [],
			targetPrinter: null,
			selectedTray: null,
			pickedMaterial: null,
			pickedPreset: null,
			pickedSpools: [],
			queueAction: null,
			queueError: null,
			alerts: [],
			alertBusy: null,
			alertError: null,
			sliceSettings: { profile: PRINTER, mode: "standard", filament: "PLA", supports: false, ...defaults },
		}).run(ReadPairing.make());
	},
	onPropsChange: ({ undo }, previous) => (undo && undo !== previous.undo ? Message.ClickedArchive({ chat: undo.chat, archived: false }) : undefined),
	update: {
		ChangedRoute: ($, { route, back = null }) => {
			const chat = chatOf(route);
			return $.evolve({
				route,
				back,
				designSelection: null,
				menu: false,
				settingsMenu: false,
				toolsMenu: false,
				choosingDesign: false,
				picker: null,
				chatMenu: false,
				chatEdit: null,
				agentMenu: false,
				providerPanel: null,
				voice: null,
				queueError: null,
				selectedTray: null,
				pickedPreset: null,
				pickedSpools: [],
				...(chat !== undefined && chat !== $.model.chat && openChat(chat)),
			});
		},
		ToggledMenu: ($, { open }) => $.evolve({ menu: open, settingsMenu: false }),
		ToggledSettingsMenu: ($, { open }) => $.evolve({ settingsMenu: open }),
		OpenedEvents: ($) => $.evolve({ lost: false, fresh: true }).run(ReloadDesigns.make(), CheckBuild.make({})),
		CameBack: ($) => $.run(CheckBuild.make({})),
		FoundBuild: ($, { build }) =>
			$.send(
				ToastProvider,
				post({ id: BUILD, title: "Brozzle updated", description: build ? `${build}, fresh off the plate.` : "Fresh off the plate.", type: "success" }),
			),
		LostEvents: ($) => $.evolve({ lost: true }),
		ReceivedChat: ($, { chat, update }) => {
			if (chat !== $.model.chat) return $.model;
			if (update === null) return $.evolve({ missing: true });
			const { entries, ...live } = update;
			const { atBottom, entries: seen } = $.model;
			// Nothing is news in the history a chat opens with. After a reconnect, what was missed is.
			const unread =
				$.model.unread ||
				(!atBottom &&
					seen !== null &&
					((!!live.ask && live.ask.task !== $.model.live.ask?.task) ||
						written($.model.fresh ? entries : [...seen, ...entries], live.draft) > written(seen, $.model.live.draft)));
			if (!$.model.fresh && !entries.length) return $.evolve({ live, unread });
			const before = $.model.fresh ? [] : ($.model.entries ?? []);
			const results = entries.filter((entry): entry is Result => entry.type === "result");
			const previous = $.model.fresh ? {} : $.model.results;
			return $.evolve({
				fresh: false,
				live,
				unread,
				entries: [...before, ...entries],
				results: results.length ? { ...previous, ...Object.fromEntries(results.map((result) => [result.callId, result])) } : previous,
			});
		},
		ReceivedChats: ($, { chats }) => $.evolve({ chats }),
		ReceivedPrints: ($, { prints }) => {
			const { chat, atBottom } = $.model;
			const asked = awaiting($.model);
			// A card that asks to print is news too.
			const isNewCard = awaiting({ ...$.model, prints }).some((print) => print.chat === chat && !asked.some(({ job }) => job === print.job));
			return $.evolve({ prints, unread: $.model.unread || (!atBottom && isNewCard) }).run(ReloadPrints.make());
		},
		ReceivedProjects: ($) => $.run(ReloadProjects.make()),
		ReceivedDesigns: ($) => $.run(ReloadDesigns.make()),
		ReceivedDraft: ($, { chat, draft }) => (chat === $.model.chat ? $.evolve({ openDesign: draft }) : $.model),
		ReceivedRaces: ($, { chat, races }) => (chat === $.model.chat ? $.evolve({ races }) : $.model),
		ReceivedSlices: ($, { slices }) => $.evolve({ slices }),
		ReceivedAlerts: ($, { alerts }) => $.evolve({ alerts }),
		ClickedAlert: ($, { id, action }) => ($.model.alertBusy ? $.model : $.evolve({ alertBusy: id, alertError: null }).run(AnswerAlert.make({ id, action }))),
		SettledAlert: ($, { error }) => $.evolve({ alertBusy: null, alertError: error }),
		ChangedDraft: ($, { change }) => {
			const { chat, openDesign, changing, live } = $.model;
			if (chat === null || !openDesign || changing || live.busy) return $.model;
			return $.evolve({ changing: true }).run(ChangeDraft.make({ request: { chat, revision: openDesign.revision, ...change } }));
		},
		SettledDraft: ($, { chat, error }) => {
			const next = chat === $.model.chat ? $.evolve({ changing: false }) : $;
			return error === null ? next : next.send(ToastProvider, complain("The design stays as it was", error));
		},
		ClickedVersion: ($, { request }) => $.run(GoToVersion.make({ request })),
		SettledVersion: ($, { error }) => {
			const next = $.run(ReloadDesigns.make());
			return error === null ? next : next.send(ToastProvider, complain("The main version stays as it was", error));
		},
		SavedDesign: ($, { design, version }) => $.run(ReloadDesigns.make(), ReturnToDesign.make({ design, version })),
		ReadyForSaved: ($, { design, version }) => {
			const { route } = $.model;
			// Its page keeps the chat it was opened from.
			const chat = route._tag === "Design" && route.params.id === design ? route.search.chat : undefined;
			return $.run(Navigation.Design.replace({ params: { id: design }, search: { v: version, ...(chat !== undefined && { chat }) } }).pipe(Command.asNoop));
		},
		SelectedDesignRow: ($, { design, range, order }) =>
			$.model.deletingDesigns ? $.model : $.evolve({ designSelection: selectDesignRow($.model.designSelection, design, range, order) }),
		ClearedDesignSelection: ($) => ($.model.deletingDesigns ? $.model : $.evolve({ designSelection: null })),
		ConfirmedDesignSelection: ($, { open }) => {
			const { designSelection, deletingDesigns } = $.model;
			return designSelection && !deletingDesigns ? $.evolve({ designSelection: { ...designSelection, confirming: open, error: null } }) : $.model;
		},
		DeletedDesignSelection: ($) => {
			const { designSelection, deletingDesigns } = $.model;
			return designSelection?.confirming && !deletingDesigns
				? $.evolve({ deletingDesigns: true }).run(RemoveSelectedDesigns.make({ ids: designSelection.ids }))
				: $.model;
		},
		FinishedDesignDeletion: ($, { remaining, error }) => {
			const { designSelection } = $.model;
			const next = $.evolve({
				deletingDesigns: false,
				designSelection: designSelection && remaining.length ? { ...designSelection, ids: remaining, error } : null,
			}).run(ReloadDesigns.make(), ReloadProjects.make());
			return error && !designSelection ? next.send(ToastProvider, complain("Some designs couldn’t be deleted", error)) : next;
		},
		DeletedDesignFromList: ($) => $.run(ReloadDesigns.make(), ReloadProjects.make()),
		DeletedDesign: ($) => $.run(ReloadDesigns.make(), Navigation.Designs.replace().pipe(Command.asNoop)),

		SelectedPrinter: ($, { defaults }) =>
			$.evolve({ sliceSettings: (now) => ({ ...now, ...defaults }) }).run(RememberPrinter.make({ defaults }).pipe(Command.asNoop)),
		ChangedSliceSettings: ($, { settings }) => $.evolve({ sliceSettings: (now) => ({ ...now, ...settings }) }),
		SelectedTarget: ($, { printer }) => $.evolve({ targetPrinter: printer, pickedMaterial: null, pickedPreset: null, pickedSpools: [], queueError: null }),
		SelectedTray: ($, { tray }) => $.evolve({ selectedTray: tray, queueError: null }),
		PickedMaterial: ($, { material }) => {
			const filament = FILAMENT_NAMES.find((name) => name === material);
			// The browser slices the usual materials only, and keeps the last one of those.
			return $.evolve({ pickedMaterial: material, ...(filament && { sliceSettings: (now) => ({ ...now, filament }) }) });
		},
		PickedPreset: ($, { preset }) => $.evolve({ pickedPreset: preset }),
		PickedSpool: ($, { design, tray }) => $.evolve({ pickedSpools: (now) => [...now.filter((spool) => spool.design !== design), { design, tray }] }),
		RequestedQueueAction: ($, { action }) => {
			if ($.model.queueAction) return $.model;
			const next = $.evolve({ queueAction: action, queueError: null }).run(QueueRequest.make({ action }));
			return action.kind === "prepare" ? next.run(Navigation.Slicing.push({ search: { job: action.request } }).pipe(Command.asNoop)) : next;
		},
		SettledQueueAction: ($, { error }) => {
			const { queueAction: action, route } = $.model;
			const next = $.evolve({ queueAction: null, queueError: error });
			if (!error && (action?.kind === "cancel-pause" || action?.kind === "resume")) return next.run(ReloadPrints.make());
			if (!error && action?.kind === "add") {
				const updated = next.evolve({ column: "planned" }).run(ReloadPrints.make());
				return route._tag === "Slicing" && route.search.job === action.slice ? updated.run(Navigation.Prints.push().pipe(Command.asNoop)) : updated;
			}
			return next;
		},
		SelectedSliceDesign: ($, { design }) => $.run(Navigation.Slicing.replace({ search: { design } }).pipe(Command.asNoop)),
		SelectedSlicePlate: ($, { design, version, plate }) => $.run(Navigation.Slicing.replace({ search: { design, v: version, plate } }).pipe(Command.asNoop)),
		ClickedSlice: ($, { id, design, title, stl, fit, verification }) =>
			$.evolve({
				targetPrinter: null,
				ownSlices: (slices) => [
					{
						id,
						...(fit && { fit }),
						...(verification && { verification }),
						design,
						title,
						stl,
						settings: $.model.sliceSettings,
						status: "slicing",
						stage: "Waiting",
						progress: 0,
					},
					...slices,
				],
			}).run(Navigation.Slicing.push({ search: { job: id } }).pipe(Command.asNoop)),
		ProgressedSlice: ($, { id, change }) => $.evolve({ ownSlices: (slices) => slices.map((slice) => (slice.id === id ? { ...slice, ...change } : slice)) }),

		ReceivedAccount: ($, { account }) => {
			const before = $.model.account;
			const keyOf = (state: typeof account) =>
				`${state.signedIn}:${state.providers
					.filter((provider) => provider.connected)
					.map((provider) => provider.id)
					.join(",")}`;
			// Connecting or disconnecting a provider changes the offered models.
			const isOther = before !== null && keyOf(before) !== keyOf(account);
			const attention = account.providers.find((p) => {
				const previous = before?.providers.find(({ id }) => id === p.id);
				return (p.link && p.link !== previous?.link) || (p.error && p.error !== previous?.error) || (p.legacy && !previous?.legacy);
			});
			const next = $.evolve({ account, providerPanel: attention?.id ?? (isOther ? null : $.model.providerPanel) });
			const { route } = $.model;
			const ready =
				route._tag === "Agents" && route.search.from === "welcome" && before?.signedIn === false && account.signedIn
					? next.run(ReloadAgentModels.make(), Navigation.NewChat.replace().pipe(Command.asNoop))
					: isOther
						? next.run(ReloadAgentModels.make())
						: next;
			// Only this browser saw the sign-in link. The provider status, not the callback POST, confirms the connection.
			const completed = account.providers.find((p) => p.connected && !p.link && !p.error && before?.providers.some((old) => old.id === p.id && old.link));
			return completed ? ready.send(ToastProvider, post({ id: `connected-${completed.id}`, title: `${completed.name} connected`, type: "success" })) : ready;
		},
		ToggledProvider: ($, { id }) => $.evolve({ providerPanel: $.model.providerPanel === id ? null : id }),
		// How a print goes is on the board too.
		ReceivedConnection: ($, { connection }) => $.evolve({ connection }).run(ReloadPrints.make()),
		ClickedSignIn: ($, { provider, another }) => $.run(SignIn.make({ provider, another })),
		ClickedDisconnect: ($, { provider }) => $.run(Disconnect.make({ provider })),
		ClickedCopy: ($, { text }) => $.run(Copy.make({ text })),
		Copied: ($, { text }) => $.evolve({ copied: text }),
		ClickedCheck: ($) => ($.model.checkingConnection ? $.model : $.evolve({ checkingConnection: true }).run(Check.make())),
		SettledCheck: ($, { error }) => {
			const next = $.evolve({ checkingConnection: false });
			return error === null ? next : next.send(ToastProvider, complain("That didn't work", error));
		},
		ClickedPrinterLater: ($) => $.evolve({ printerLater: true }).run(PutPrinterOff.make().pipe(Command.asNoop)),
		ClickedMcpSetup: ($) => $.evolve({ mcpChosen: true }).run(RememberMcp.make().pipe(Command.asNoop), Navigation.Integrations.push().pipe(Command.asNoop)),
		ClickedRetryDevices: ($) => $.run(ReloadPlace.make()),
		ClickedSignOut: ($, { id }) => ($.model.signingOut ? $.model : $.evolve({ signingOut: true }).run(SignOut.make({ id }))),
		SettledSignOut: ($, { error }) => {
			const next = $.evolve({ signingOut: false }).run(ReloadPlace.make());
			return error === null ? next : next.send(ToastProvider, complain("That didn't work", error));
		},

		Dictation: ($, { chat, voice, text, error }) => {
			if (chat !== $.model.chat) return $.model;
			const draft = draftOf($.model, chat);
			const change = text ? { ...CHANGED, text: [draft.text.trimEnd(), text].filter(Boolean).join(" ") } : { error: error ?? null };
			return $.evolve({ voice, ...withDraft($.model, chat, change) });
		},
		UpdatedText: ($, { text, caret, references }) => {
			const { chat, picker } = $.model;
			const before = draftOf($.model, chat).text;
			if (!references) text = text.replaceAll(CHIP, "");
			const end = caret ?? 0;
			const start = text.lastIndexOf("@", end - 1);
			const opens =
				start >= 0 &&
				start < end &&
				(!start || /\s/.test(text[start - 1]!) || text[start - 1] === CHIP) &&
				!text.slice(start, end).includes(CHIP) &&
				!text.slice(start, end).includes("\n") &&
				(picker?.start === start ? before.slice(picker.end) === text.slice(end) : before.slice(0, start + 1) !== text.slice(0, start + 1));
			const next = $.evolve({
				...withDraft($.model, chat, { ...CHANGED, text, references: references ?? [] }),
				picker: opens ? { start, end, index: 0, designs: picker?.start !== start || picker.designs } : null,
			});
			if (references?.length === 0)
				return next.run(
					HtmlCommand.Focus.make({ ref: MessageBox }).pipe(Command.asNoop),
					HtmlCommand.Select.make({ ref: MessageBox, options: { start: end } }).pipe(Command.asNoop),
				);
			return next;
		},
		OpenedReferences: ($) => {
			const { chat } = $.model;
			const { text: previous, references } = draftOf($.model, chat);
			const text = previous + (/\S$/.test(previous) ? " @" : "@");
			return $.evolve({
				...withDraft($.model, chat, { ...CHANGED, text, caret: text.length }),
				toolsMenu: false,
				picker: { start: text.length - 1, end: text.length, index: 0, designs: false },
			}).run(HtmlCommand.Focus.make({ ref: references.length ? InlineBox : MessageBox }).pipe(Command.asNoop));
		},
		MovedReference: ($, { index }) =>
			$.evolve({ picker: { ...$.model.picker!, index } }).run(HtmlCommand.ScrollIntoView.make({ ref: ActiveReference }).pipe(Command.asNoop)),
		// Escape keeps a literal @ mention. Selecting a result or clearing the search removes the query.
		DismissedReferences: ($) => $.evolve({ picker: null }),
		ClosedReferences: ($, { choice }) => {
			const { chat, picker } = $.model;
			if (!picker) return $.model;
			const { text, references } = draftOf($.model, chat);
			const prefix = text.slice(0, picker.start);
			const index = prefix.split(CHIP).length - 1;
			return $.evolve({
				picker: null,
				...withDraft($.model, chat, {
					...CHANGED,
					text: prefix + (choice ? CHIP : "") + text.slice(picker.end),
					caret: prefix.length + (choice ? 1 : 0),
					references: choice ? references.toSpliced(index, 0, choice) : references,
				}),
			}).run(HtmlCommand.Focus.make({ ref: choice || references.length ? InlineBox : MessageBox }).pipe(Command.asNoop));
		},
		AddedFiles: ($, { files }) => $.evolve(withDraft($.model, $.model.chat, { ...CHANGED, files: [...draftOf($.model, $.model.chat).files, ...files] })),
		RejectedFiles: ($) => $.evolve(withDraft($.model, $.model.chat, { error: "Attach STL, STEP, 3MF, JPEG, PNG, WebP, TXT, MD, CSV or JSON." })),
		RemovedFile: ($, { index }) =>
			$.evolve(withDraft($.model, $.model.chat, { ...CHANGED, files: draftOf($.model, $.model.chat).files.filter((_, i) => i !== index) })),
		SubmittedMessage: ($, { id, suggestion }) => {
			const { chat } = $.model;
			if (suggestion && (suggestion.chat !== chat || !suggestedReplies($.model).includes(suggestion.text))) return $.model;
			const draft = draftOf($.model, chat);
			const { files, references, sending } = draft;
			const text = suggestion?.text ?? draft.text;
			if ($.model.picker || $.model.voice || sending || $.model.account?.signedIn === false || (!text.trim() && !files.length && !references.length))
				return $.model;
			if (files.reduce((size, file) => size + file.size, 0) > 100 * 1024 * 1024) {
				return $.evolve(withDraft($.model, chat, { error: "The files are larger than 100 MB together." }));
			}
			const messageId = draft.messageId ?? id;
			return $.evolve(withDraft($.model, chat, { text, sending: true, messageId, error: null })).run(
				SendMessage.make({
					chat,
					id: messageId,
					text: text.trim(),
					files,
					references,
					agent: $.model.newAgent,
					project: $.model.route._tag === "ProjectChat" ? $.model.route.params.id : null,
				}),
				HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop),
			);
		},
		SucceededSend: ($, { from, to }) => {
			const { model } = $;
			const isStarted = from === null && model.chat === null;
			const next = $.evolve({
				...withoutDraft(model, from),
				...(isStarted && openChat(to)),
				// The chat keeps it now.
				...(from === null && { newAgent: {} }),
				// The cards of prints that ended leave with the next message.
				decided: model.decided.filter((job) => model.prints[job]?.status !== "done" || model.prints[job].chat !== to),
			});
			return isStarted && isNewChat(model.route) ? next.run(Navigation.Chat.replace({ params: { id: to } }).pipe(Command.asNoop)) : next;
		},
		FailedSend: ($, { from, reason }) => $.evolve(withDraft($.model, from, { sending: false, error: reason })),

		ClickedDecision: ($, { job, allow }) =>
			$.model.decided.includes(job) ? $.model : $.evolve({ decided: (jobs) => [...jobs, job] }).run(Decide.make({ job, allow })),
		FailedDecide: ($, { job, reason }) =>
			$.evolve({ decided: (jobs) => jobs.filter((other) => other !== job) }).send(ToastProvider, complain("Your answer didn't get through", reason)),

		ClickedStop: ($) => ($.model.chat === null ? $.model : $.run(Stop.make({ chat: $.model.chat }))),
		OpenedChatEdit: ($, { chat, action, value }) => $.evolve({ chatMenu: false, chatEdit: { chat, action, value, saving: false, error: "" } }),
		ChangedChatEdit: ($, { value }) => $.evolve({ chatEdit: (edit) => edit && { ...edit, value, error: "" } }),
		CancelledChatEdit: ($) => ($.model.chatEdit?.saving ? $.model : $.evolve({ chatEdit: null })),
		SubmittedChatEdit: ($) => {
			const edit = $.model.chatEdit;
			if (!edit || edit.saving) return $.model;
			const { chat, action, value } = edit;
			return $.evolve({ chatEdit: { ...edit, saving: true, error: "" } }).run(
				EditChat.make({ chat, action, value: action === "rename" ? cleanText(value, MAX_CHAT_TITLE) : value }),
			);
		},
		FailedChatEdit: ($, { chat, reason }) => $.evolve({ chatEdit: (edit) => (edit?.chat === chat ? { ...edit, saving: false, error: reason } : edit) }),
		SavedChatEdit: ($, { chat, action, value }) => {
			const next = $.evolve({ chatEdit: (edit) => (edit?.chat === chat ? null : edit) });
			if (action === "move") return next.run(ReloadProjects.make());
			if (action === "rename")
				return next.evolve({ chats: (chats) => chats?.map((other) => (other.id === chat ? { ...other, title: value } : other)) ?? null });
			const remaining = $.model.chats?.filter((other) => other.id !== chat) ?? [];
			const removed = next
				.evolve({ ...withoutDraft($.model, chat), chats: remaining, showArchived: $.model.showArchived && remaining.some((other) => other.archived) })
				.run(ReloadProjects.make());
			return chatOf($.model.route) === chat ? removed.run(Navigation.NewChat.replace().pipe(Command.asNoop)) : removed;
		},
		ClickedArchive: ($, { chat, archived }) => {
			const { chats, route } = $.model;
			const shown = (chats ?? []).filter((other) => !other.archived);
			const next = $.evolve({ chatMenu: false, chats: (chats ?? []).map((other) => (other.id === chat ? { ...other, archived } : other)) }).run(
				Archive.make({ chat, archived }),
			);
			// With the last one back, the next one archived doesn't show the archived ones at once.
			if (!archived) return chats?.some((other) => other.archived && other.id !== chat) ? next : next.evolve({ showArchived: false });
			const toasted = next.send(
				ToastProvider,
				post({ id: ARCHIVED + chat, title: "Chat archived", description: chats?.find(({ id }) => id === chat)?.title, type: "archived" }),
			);
			if ((route._tag !== "Chat" && route._tag !== "Draft") || route.params.id !== chat) return toasted;
			// The one below takes its place, as in a mail app.
			const at = shown.findIndex(({ id }) => id === chat);
			const to = shown[at + 1] ?? shown[at - 1];
			return toasted.run((to ? Navigation.Chat.replace({ params: { id: to.id } }) : Navigation.NewChat.replace()).pipe(Command.asNoop));
		},
		FailedArchive: ($, { chat, archived, reason }) =>
			$.evolve({ chats: (chats) => chats?.map((other) => (other.id === chat ? { ...other, archived: !archived } : other)) ?? null }).send(
				ToastProvider,
				complain(archived ? "The chat wasn't archived" : "The chat stays archived", reason),
			),
		ToggledArchived: ($) => $.evolve({ showArchived: (shown) => !shown }),
		FailedPost: ($, { reason }) => $.send(ToastProvider, complain("That didn't work", reason)),
		Paired: ($, { device }) =>
			$.send(
				ToastProvider,
				post({
					id: "paired",
					title: device === "phone" ? "Phone connected" : "Browser connected",
					description: `This ${device} is connected to your studio.`,
					type: "success",
				}),
			),

		ScrolledLog: ($, { atBottom }) => $.evolve({ atBottom, unread: !atBottom && $.model.unread }),
		ClickedLatest: ($) => $.run(HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop)),
		ToggledTools: ($, { open }) => $.evolve({ toolsMenu: open }),
		ToggledChatMenu: ($, { open }) => $.evolve({ chatMenu: open }),
		ToggledAgentMenu: ($, { open }) => $.evolve({ agentMenu: open }),
		PickedAgent: ($, { pick }) => {
			const { chat, chats, newAgent } = $.model;
			if (chat === null) return $.evolve({ agentMenu: false, newAgent: { ...newAgent, ...pick } });
			// Shown at once. The studio's list follows, and a refusal says why in a toast.
			const agent = { ...chats?.find(({ id }) => id === chat)?.agent, ...pick };
			return $.evolve({ agentMenu: false, chats: chats?.map((other) => (other.id === chat ? { ...other, agent } : other)) ?? null }).run(
				ChooseAgent.make({ chat, pick }),
			);
		},
		ClickedAttach: ($, { photos }) =>
			$.evolve({ toolsMenu: false }).run(
				HtmlFiles.pick(({ files }) => (files.length > 0 ? Message.AddedFiles({ files }) : Component.noop), {
					accept: photos ? PHOTOS : ATTACHABLE,
					multiple: true,
				}),
			),
		ToggledDesigns: ($, { open }) => $.evolve({ choosingDesign: open, toolsMenu: false }),
		AddedDesign: ($, { design }) => {
			const next = $.evolve({ choosingDesign: false });
			const { number, stl } = versionOf(design);
			// The studio can't look it up, so it gets the model itself.
			if (isLocal(design.id)) return next.run(AttachModel.make({ stl, name: `${design.name} v${number}.stl` }));
			const { chat } = $.model;
			const { text, references } = draftOf($.model, chat);
			return next
				.evolve(
					withDraft($.model, chat, {
						...CHANGED,
						text: text + (/\S$/.test(text) ? " " : "") + CHIP,
						references: [...references, { kind: "design", id: design.id, name: design.name, version: number }],
					}),
				)
				.run(HtmlCommand.Focus.make({ ref: InlineBox }).pipe(Command.asNoop));
		},
		OpenedTool: ($, { tool }) => {
			const next = $.evolve({ tool, toolsMenu: false, choosingDesign: false });
			const { route } = $.model;
			// It opens in the chat, which the page of the open design doesn't show.
			if (tool && route._tag === "Draft") return next.run(Navigation.Chat.push({ params: { id: route.params.id } }).pipe(Command.asNoop));
			return next.run(HtmlCommand.ScrollIntoView.make({ ref: LogEnd }).pipe(Command.asNoop));
		},
		MadeWithTool: ($, { text, files }) => {
			const { chat } = $.model;
			const draft = draftOf($.model, chat);
			return $.evolve({
				tool: null,
				...withDraft($.model, chat, { ...CHANGED, text: [draft.text.trim(), text].filter(Boolean).join("\n\n"), files: [...draft.files, ...files] }),
			});
		},

		ClickedDiscuss: ($, { text, files = [], chat = null, project, pickPhotos }) => {
			if (pickPhotos)
				return $.run(
					HtmlFiles.pick(({ files }) => (files.length ? Message.ClickedDiscuss({ text, chat: chat ?? undefined, project, files }) : Component.noop), {
						accept: PHOTOS,
						multiple: true,
					}),
				);
			const draft = draftOf($.model, chat);
			const next = $.evolve(
				withDraft($.model, chat, { ...CHANGED, text: [draft.text.trim(), text].filter(Boolean).join("\n\n"), files: [...draft.files, ...files] }),
			);
			if ($.model.route._tag === "Chat" && $.model.chat === chat) return next;
			const to =
				chat !== null
					? Navigation.Chat.push({ params: { id: chat } })
					: project
						? Navigation.ProjectChat.push({ params: { id: project } })
						: Navigation.NewChat.push();
			return next.run(to.pipe(Command.asNoop));
		},
		OpenedDesigns: ($) => $.run(Navigation.Projects.replace({ search: {} }).pipe(Command.asNoop)),
		ClickedNewDesign: ($) =>
			$.evolve(withDraft($.model, null, { ...CHANGED, text: draftOf($.model, null).text || "Design " })).run(Navigation.NewChat.push().pipe(Command.asNoop)),
		ClickedReload: ($) => $.run(ReloadDesigns.make(), ReloadPrints.make(), ReloadProjects.make()),
		ToggledColumn: ($, { column }) => $.evolve({ column }),
	},
	subscriptions: ({ model, queries }) => {
		const own = model.ownSlices.findLast(({ status }) => status === "slicing");
		return [
			Router.subscription(AppRoute, model.route, (route, location) => Message.ChangedRoute({ route, back: follow(location) })),
			// A static host can answer the event stream request with HTML. Wait for the studio check.
			AsyncResult.getOrElse(queries.setup, () => undefined)?.connected === true && events(model.chat),
			AsyncResult.getOrElse(queries.setup, () => undefined)?.connected === false && comingBack,
			looking(AsyncResult.getOrElse(queries.setup, () => undefined)?.connected === true ? (chatOf(model.route) ?? null) : null),
			own && slicing(own),
			keepDrafts(model.drafts),
		];
	},
	view: (h, model) => {
		const setup = AsyncResult.getOrElse(h.queries.setup, () => undefined);
		const isAlone = setup?.connected === false;
		const printer = model.connection !== null && !printerCapabilities(model.connection.step).setup;
		const waiting = awaiting(model);
		const { _tag: here } = model.route;
		if (
			here === "NewChat" &&
			(inDesktop() || (typeof document !== "undefined" && document.documentElement.dataset.workspace)) &&
			!isAlone &&
			!model.lost &&
			!waiting.length
		) {
			const { account } = model;
			const onboarding = firstRun(model, h.queries.designs);
			if (!account || onboarding === undefined) return h.main.attr("aria-busy", "true");
			if (onboarding) {
				return h.main
					.class("onboarding")
					.children(
						h.div
							.class("studio-choice")
							.children(
								h.header.children(Wordmark(h, AppRoute.NewChat.href())),
								h.section.children(
									!account.signedIn
										? [
												h.p.class("eyebrow").children("Step 1 of 2"),
												h.h1("Welcome to Brozzle"),
												!account.providers.some((p) => p.link) && h.p("Use your paid ChatGPT plan to design parts in chat."),
												signIn(h, account, true),
											]
										: printerStep(h, true),
								),
							),
					);
			}
		}
		if (here === "ChatStart" && !setup?.connected) {
			return setup || inCloud() ? chatEntry(h, downloadUrl(), installCommand(), AppRoute.Open.href()) : h.main.attr("aria-busy", "true");
		}
		const open = () =>
			setup
				? OpenPage(h, {
						props: {
							setup,
							back: wayBack(
								model,
								AsyncResult.getOrElse(h.queries.designs, () => []),
								homeOf(setup.connected ? [] : null),
							),
						},
						onEmit: { Saved: (saved) => Message.SavedDesign(saved) },
					})
				: h.main.class("page").attr("aria-busy", "true");
		const slicingPage = (search: Parameters<typeof slicingView>[3]) =>
			setup ? slicingView(h, model, setup, search) : h.main.class("page").attr("aria-busy", "true");
		if (isAlone) {
			// Without a studio, the page opens a design from a file or a link, to look at, adjust, slice and download, and lists those saved in this browser.
			return h.div.class("shell viewer").children(
				h.header.class("side viewer-bar").children(
					Wordmark(h, AppRoute.Open.href(), "Brozzle, open a design"),
					h.span.class("gap"),
					h.a
						.class("saved")
						.attrs({ href: AppRoute.Designs.href(), "aria-current": model.route._tag === "Designs" ? "page" : undefined })
						.children("Designs"),
					inCloud() && settingsLink(h, model),
					h.a.class("get-app").attr("href", AppRoute.ChatStart.href()).children(Icon(h, "download"), "Get Brozzle"),
				),
				(() => {
					const { route } = model;
					switch (route._tag) {
						case "Designs":
							return designsView(h, setup, model.designSelection);
						case "Design":
							return designView(h, model, "show", route.params.id, route.search, setup, false);
						case "Adjust":
							return designView(h, model, "adjust", route.params.id, route.search, setup, false);
						case "Editor":
							return designView(h, model, "editor", route.params.id, route.search, setup, false);
						case "Slicing":
							return slicingPage(route.search);
						case "BrowserPrinter":
						case "Printer":
						case "Connections":
							return settingsView(h, model, setup, "Printer");
						case "NotFound":
							return deadEnd(h);
						default:
							return open();
					}
				})(),
				BulkDesignActions(h, model),
			);
		}
		// The cards are in the chat itself, not on its other views. Those of the open chat go first.
		const elsewhere = waiting.filter(({ chat }) => here !== "Chat" || chat !== model.chat);
		const next = elsewhere.find(({ chat }) => chat === model.chat) ?? elsewhere[0];
		const pending =
			isNewChat(model.route) && next && elsewhere.length === 1
				? AsyncResult.getOrElse(h.queries.board, () => null)?.planned.find(({ id }) => id === `queue-${next.queueItemId}`)
				: undefined;
		const subject = pending
			? printName(
					pending,
					AsyncResult.getOrElse(h.queries.designs, () => []),
				)
			: undefined;
		const notice = elsewhere.length === 1 ? "A print needs your OK" : `${elsewhere.length} prints need your OK`;
		return h.div.class("shell").children(
			h.div.class("side rail").children(Wordmark(h, AppRoute.NewChat.href()), navigation(h, model, "rail")),
			next &&
				h.a
					.class("notice")
					.attr("rel", next.agent ? "external" : "")
					.attr("href", next.agent ? `/prints/${next.review}` : AppRoute.Chat.href({ params: { id: next.chat } }))
					.children(Icon(h, "prints"), subject ? h.span.children(h.strong(subject), " needs your OK") : notice, Icon(h, "next")),
			menu(h, model),
			AppRoute.match(model.route, {
				NewChat: () => chatView(h, model),
				Chats: () => chatView(h, model),
				BrowserPrinter: () => settingsView(h, model, setup, "Printer"),
				ChatStart: () => chatView(h, model),
				Chat: () => chatView(h, model),
				ProjectChat: () => chatView(h, model),
				Projects: ({ search }) => projectsView(h, model, undefined, search, !!(setup && cadFor(setup))),
				Project: ({ params, search }) => projectsView(h, model, params.id, search),
				Remix: ({ search }) => remixPage(h, model, setup?.connected, search.design, search.v),
				Designs: () => {
					// Until it is known whether there is a studio.
					const waiting = h.main.class("page").attr("aria-busy", "true");
					return setup ? waiting.key("found").onMount(OpenProjects()) : waiting;
				},
				Design: ({ params, search }) =>
					designView(
						h,
						model,
						"show",
						params.id,
						search,
						setup,
						printer,
						model.chats?.find(({ id }) => id === search.chat),
						search.view === "use",
					),
				Adjust: ({ params, search }) => designView(h, model, "adjust", params.id, search, setup, printer),
				Editor: ({ params, search }) => designView(h, model, "editor", params.id, search, setup, printer),
				Instructions: ({ params }) => instructionsView(h, model, params.id, params.guide),
				Draft: () => draftView(h, model),
				Open: open,
				Slicing: ({ search }) => slicingPage(search),
				Prints: () => (setup ? printsView(h, model) : h.main.class("page").attr("aria-busy", "true")),
				PrintJob: ({ params }) => printJobView(h, model, params.id),
				PrintRecord: ({ params }) => (setup ? printRecordView(h, model, params.id) : h.main.class("page").attr("aria-busy", "true")),
				Account: () => settingsView(h, model, setup, "Devices", AppRoute.Devices.href()),
				Devices: () => settingsView(h, model, setup, "Devices"),
				Connect: () => settingsView(h, model, setup, "Devices", AppRoute.Connect.href()),
				Agents: () => settingsView(h, model, setup, "Agents"),
				Printer: () => settingsView(h, model, setup, "Printer"),
				Connections: () => settingsView(h, model, setup, "Printer"),
				Memories: () => settingsView(h, model, setup, "Memories"),
				Integrations: () => settingsView(h, model, setup, "Integrations"),
				NotFound: () => deadEnd(h),
			}),
			BulkDesignActions(h, model),
		);
	},
});

export const Studio = StudioNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			Projects.layer,
			DeletedProjects.layer,
			ReloadProjects.layer,
			Surroundings.layer,
			Designs.layer,
			QueuePrinters.layer,
			Prints.layer,
			Whereabouts.layer,
			ReloadPlace.layer,
			ReloadDesigns.layer,
			ReloadPrints.layer,
			AgentModels.layer,
			ReloadAgentModels.layer,
		),
	),
);

/** An archived chat's toast, by the chat's id after it. */
const ARCHIVED = "archived:";
/** The toast about a newer build. It stays until it is answered. */
const BUILD = "build";

const AppMessage = UiSchema.TaggedEnum({ ClickedUndoArchive: { chat: Schema.String }, ClickedReload: {} });
const Reload = Command.make("Reload", { args: {} }, () => Effect.sync(() => location.reload()).pipe(Effect.as(Component.noop)));

/** The toasts wrap the studio because a component can only send to a provider above it. Their actions go to the studio as props. */
export const App = Html.component({
	name: "App",
	props: Schema.Struct({ route: AppRoute }),
	model: Schema.Struct({ undo: Undo }),
	message: AppMessage,
})
	.make({
		init: () => ({ undo: null }),
		update: {
			ClickedUndoArchive: ($, { chat }) => $.evolve({ undo: { chat, n: ($.model.undo?.n ?? 0) + 1 } }),
			ClickedReload: ($) => $.run(Reload.make({})),
		},
		view: (h, model) =>
			ToastProvider(h, {
				props: { swipeDirections: ["down", "right"], timeout: 0 },
				view: (toasts) =>
					h.div.class("contents").children(
						ToasterRelay(h, {}),
						Studio(h, { props: { route: h.props.route, undo: model.undo } }),
						toasts.viewport(h.div.class("toasts")).children(
							toasts.toasts.map((toast) => {
								const card = h.div.class("toast");
								const element = toast.transitionStatus === "ending" || toast.id === BUILD ? card : card.onMount(expire(toast));
								return toasts.root({ element, toast }).children(
									h.span.class("toast-mark").children(Icon(h, toast.type === "archived" ? "archive" : toast.type === "success" ? "check" : "alert")),
									h.div(
										toasts.title({ element: h.strong, toast }).children(toast.title),
										toasts.description({ element: h.p, toast }).children(toast.description),
									),
									toast.id.startsWith(ARCHIVED) &&
										toasts
											.close({
												element: h.button.class("text-button").on("click", () => AppMessage.ClickedUndoArchive({ chat: toast.id.slice(ARCHIVED.length) })),
												toast,
											})
											.children("Undo"),
									toast.id === BUILD && h.button.class("text-button").attr("type", "button").on("click", AppMessage.ClickedReload()).children("Reload"),
									toasts.close({ element: h.button.class("icon-button").attr("aria-label", "Dismiss"), toast }).children(Icon(h, "close")),
								);
							}),
						),
					),
			}),
	})
	.pipe(Component.provide(Toaster.layer));
