import { endSession, workspace } from "./account-panel.ts";
import { attempt, request as access, type Session } from "./portal-common.ts";
import type { Voice } from "./dictation.ts";
import { Duration, Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Query, Route, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type {
	AgentChoices,
	AgentPick,
	Alert,
	ArchiveRequest,
	RenameChatRequest,
	MoveChatRequest,
	DeleteChatRequest,
	Project,
	RaceView,
	Account,
	Board,
	Chat,
	ChatEntry,
	ChatUpdate,
	Connection,
	DecisionRequest,
	Deleted,
	Design,
	DirectPrinter,
	Draft as OpenDesign,
	DraftRequest,
	GoRequest,
	Engines,
	Events,
	Health,
	MessageAnswer,
	MessageReference,
	Print,
	DesignRef,
	Slice,
	StopRequest,
	Verification,
} from "../../src/api.ts";
import { copy, newId } from "./insecure.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import type { SliceSettings } from "../../src/project.ts";
import { slice } from "./slicing/slicer.ts";
import { isLocal, localDesigns } from "./store.ts";

/** The server is ours, so its JSON is typed by the contract and not checked again. */
export const wire = <T>(): Schema.Codec<T> => Schema.Any;

export const AppRoute = Route.union({
	NewChat: Route.make("/"),
	ChatStart: Route.make("/chat"),
	BrowserPrinter: Route.make("/browser-printer"),
	/** The chats are in the navigation. Their old address starts a new one. */
	Chats: Route.make("/chats"),
	Chat: Route.make("/chats/:id", { params: { id: Schema.String } }),
	/** The design that is open in a chat. */
	Draft: Route.make("/chats/:id/draft", { params: { id: Schema.String } }),
	/** `view=shopping` is the shopping list of every project, filtered by `project` and `store`. `view=deleted` has what can be restored. `q` searches the projects and what is in them. */
	Projects: Route.make("/projects", {
		search: {
			view: Schema.optional(Schema.String),
			project: Schema.optional(Schema.String),
			store: Schema.optional(Schema.String),
			q: Schema.optional(Schema.String),
		},
	}),
	/** A new chat that starts in the project. */
	ProjectChat: Route.make("/projects/:id/chat", { params: { id: Schema.String } }),
	Project: Route.make("/projects/:id", {
		params: { id: Schema.String },
		search: { view: Schema.optional(Schema.String), pin: Schema.optional(Schema.String), store: Schema.optional(Schema.String) },
	}),
	Remix: Route.make("/remix", { search: { design: Schema.optional(Schema.String), v: Schema.optional(Schema.Int) } }),
	/** The designs in this browser, without a studio. With one it opens Projects. */
	Designs: Route.make("/designs"),
	/** `chat` is the chat it was opened from, where talking about it goes back to. `plate` is the number of the plate that shows. `view=use` opens on the design like a photo, also where the agent made no scene of it. */
	Design: Route.make("/designs/:id", {
		params: { id: Schema.String },
		search: { v: Schema.optional(Schema.Int), plate: Schema.optional(Schema.Int), chat: Schema.optional(Schema.String), view: Schema.optional(Schema.String) },
	}),
	/** Parameters in 3D. */
	Adjust: Route.make("/designs/:id/adjust", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	/** How to put the bodies of a version together. */
	Instructions: Route.make("/designs/:id/instructions/:guide", { params: { id: Schema.String, guide: Schema.String } }),
	/** SolidCraft itself. */
	Editor: Route.make("/designs/:id/editor", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	/** A design from a link, in the part after the #, or from a file. */
	Open: Route.make("/open"),
	/** `design`, `v` and `plate` choose what to slice, `job` what to look at. */
	Slicing: Route.make("/slicing", {
		search: {
			design: Schema.optional(Schema.String),
			v: Schema.optional(Schema.Int),
			plate: Schema.optional(Schema.Int),
			fit: Schema.optional(Schema.String),
			job: Schema.optional(Schema.String),
		},
	}),
	/** A job shown in chat, by its approval task ID. */
	PrintJob: Route.make("/prints/jobs/:id", { params: { id: Schema.String } }),
	/** A print by its ID on the board. */
	PrintRecord: Route.make("/prints/history/:id", { params: { id: Schema.String } }),
	Prints: Route.make("/prints"),
	/** Settings' address while it had an Account tab. It opens Devices. */
	Account: Route.make("/account"),
	/** The browsers and phones signed in, and the code that signs in another. */
	Devices: Route.make("/devices"),
	/** Devices, with the code that signs in a phone or another computer already shown. */
	Connect: Route.make("/connect"),
	Memories: Route.make("/memories"),
	/** Agent keys for MCP clients. A client's own requests to /mcp go to the server. */
	Integrations: Route.make("/mcp"),
	/** ChatGPT or an API token, and the model. */
	Agents: Route.make("/agents", { search: { from: Schema.optional(Schema.Literal("welcome")) } }),
	Printer: Route.make("/printer"),
	/** The old address of Agents and Printer, mostly linked for the printer. */
	Connections: Route.make("/connections"),
	NotFound: Route.make("/*"),
});
export const Navigation = Router.navigable(AppRoute);

export type Result = Extract<ChatEntry, { type: "result" }>;
export type QueueAction =
	| {
			kind: "prepare";
			fit?: string;
			request: string;
			design: string;
			version: number;
			plate?: number;
			printer: number;
			mode: SliceSettings["mode"];
			filament: string;
			/** The filament preset. */
			preset?: string;
			supports: boolean;
			/** The spool for each color of the design. */
			spools?: { design: string | null; tray: number }[];
	  }
	| { kind: "add"; request: string; slice: string; tray?: number }
	| { kind: "review"; queueItemId: number }
	| { kind: "cancel-pause"; pause: number }
	| { kind: "resume"; printer: number }
	/** Queues the file of a print in the history again, and opens its approval card. */
	| { kind: "reprint"; record: number };

export type Column = "planned" | "done";

/** What the person opened from the + menu of the message box. */
export type ChatTool = { kind: "measure"; photo: boolean } | { kind: "markup"; design: string };

/** A slicing in this browser. The agent's come from the server as `Slice`. */
export type OwnSlice = {
	verification?: Verification;
	fit?: string;
	id: string;
	design: DesignRef;
	/** What it slices, such as "Desk hook v2". */
	title: string;
	stl: string;
	settings: SliceSettings;
	status: "slicing" | "done" | "failed";
	stage: string;
	progress: number;
	result?: { minutes: number; grams: number; layers: number; gcode: string; warnings: string[] };
	error?: string;
};

const Files = Schema.Array(Schema.instanceOf(File));

const ChatId = Schema.NullOr(Schema.String);

const References = wire<readonly MessageReference[]>();
export const referenceKey = ({ kind, id, version }: MessageReference) => `${kind}:${id}${version === undefined ? "" : `:${version}`}`;
// One object replacement character per chip, in reading order. Never sent to the studio.
export const CHIP = "\uFFFC";

/** A message that is being written. */
const Draft = Schema.Struct({
	text: Schema.String,
	caret: Schema.optional(Schema.Number),
	references: References,
	files: Files,
	/** Set once the message was tried, so that a retry isn't a second message. */
	messageId: Schema.NullOr(Schema.String),
	sending: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
});
export type Draft = typeof Draft.Type;

const Back = Schema.NullOr(Schema.Struct({ url: Schema.String, by: Schema.Number }));

const ChatAction = Schema.Literals(["rename", "move", "delete"]);
const ChatChange = { chat: Schema.String, action: ChatAction, value: Schema.String };

const DesignSelection = Schema.Struct({
	ids: Schema.Array(Schema.String),
	anchor: Schema.String,
	confirming: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
});

const StudioModel = Schema.Struct({
	designSelection: Schema.NullOr(DesignSelection),
	deletingDesigns: Schema.Boolean,
	route: AppRoute,
	/** The page this one was opened from, `by` history entries back. Null when it was opened directly. */
	back: Back,
	/** The chat that is open, or was before another view. Null for a new one. */
	chat: ChatId,
	/** Null until the first list. */
	chats: Schema.NullOr(wire<readonly Chat[]>()),
	/** The navigation is open, which a phone keeps in a drawer. */
	menu: Schema.Boolean,
	/** The archived chats show below the others. */
	showArchived: Schema.Boolean,
	settingsMenu: Schema.Boolean,
	chatMenu: Schema.Boolean,
	chatEdit: Schema.NullOr(Schema.Struct({ ...ChatChange, saving: Schema.Boolean, error: Schema.String })),
	/** The + menu of the message box is open. */
	toolsMenu: Schema.Boolean,
	/** The designs to choose from are open over the page. */
	choosingDesign: Schema.Boolean,
	/** The @ search in the message. `designs` is false when Reference opened it, because the + menu has Designs for those. */
	picker: Schema.NullOr(Schema.Struct({ start: Schema.Number, end: Schema.Number, index: Schema.Number, designs: Schema.Boolean })),
	/** The model menu of the message box is open. */
	agentMenu: Schema.Boolean,
	providerPanel: Schema.NullOr(Schema.String),
	/** The model and effort picked for a new chat, sent with its first message. */
	newAgent: wire<AgentPick>(),
	lost: Schema.Boolean,
	/** Each connection starts with the whole history, so its first update replaces what is here. */
	fresh: Schema.Boolean,
	/** The open chat doesn't exist. */
	missing: Schema.Boolean,
	/** Null until the first update. */
	entries: Schema.NullOr(wire<readonly ChatEntry[]>()),
	results: wire<Readonly<Record<string, Result>>>(),
	live: wire<Omit<ChatUpdate, "entries">>(),
	/** Open in the chat, until it is done or closed. */
	tool: Schema.NullOr(wire<ChatTool>()),
	/** Null until the first update. */
	account: Schema.NullOr(wire<Account>()),
	/** Null until the first update. */
	connection: Schema.NullOr(wire<Connection>()),
	checkingConnection: Schema.Boolean,
	printerLater: Schema.Boolean,
	mcpChosen: Schema.Boolean,
	/** A device is being signed out. */
	signingOut: Schema.Boolean,
	copied: Schema.NullOr(Schema.String),
	prints: wire<Readonly<Record<string, Print>>>(),
	/** Jobs answered on this page. The server's status lags behind the tap. */
	decided: Schema.Array(Schema.String),
	/** By chat, see `draftKey`. */
	drafts: Schema.Record(Schema.String, Draft),
	voice: wire<Voice | null>(),
	atBottom: Schema.Boolean,
	/** Something new came in while the reader was away from the end, and they haven't been back. */
	unread: Schema.Boolean,
	/** What the open chat has open. Null until the first update, and when nothing was designed there. */
	openDesign: Schema.NullOr(wire<OpenDesign>()),
	/** The races between models in the open chat. */
	races: wire<readonly RaceView[]>(),
	/** A change of the open design is on its way. */
	changing: Schema.Boolean,
	slices: wire<readonly Slice[]>(),
	/** Newest first. Kept here, so that they go on while another tab is shown. */
	ownSlices: wire<readonly OwnSlice[]>(),
	sliceSettings: wire<SliceSettings>(),
	targetPrinter: Schema.NullOr(Schema.Number),
	selectedTray: Schema.NullOr(Schema.Number),
	/** The material picked for a printer, when only an added preset is for it. */
	pickedMaterial: Schema.NullOr(Schema.String),
	/** The filament preset the person picked, instead of the studio default. */
	pickedPreset: Schema.NullOr(Schema.String),
	/** The spools the person picked for colors of the design, instead of the closest ones. */
	pickedSpools: wire<readonly { design: string | null; tray: number }[]>(),
	queueAction: Schema.NullOr(wire<QueueAction>()),
	queueError: Schema.NullOr(Schema.String),
	/** The board column a phone shows, once picked. */
	column: Schema.NullOr(wire<Column>()),
	/** The print watcher's alerts that still need a look. */
	alerts: wire<readonly Alert[]>(),
	/** The alert whose button was pressed, until the studio answers, and why the last press failed. */
	alertBusy: Schema.NullOr(Schema.String),
	alertError: Schema.NullOr(Schema.String),
});
export type StudioModel = typeof StudioModel.Type;

export type DraftChange = { parameters: Record<string, string> } | { step: "back" | "forward" };

export const Message = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute, back: Schema.optional(Back) },
	ToggledMenu: { open: Schema.Boolean },
	ToggledSettingsMenu: { open: Schema.Boolean },
	OpenedEvents: {},
	CameBack: {},
	LostEvents: {},
	FoundBuild: { build: Schema.NullOr(Schema.String) },
	ReceivedChat: { chat: ChatId, update: wire<ChatUpdate | null>() },
	ReceivedChats: { chats: wire<readonly Chat[]>() },
	ReceivedPrints: { prints: wire<Record<string, Print>>() },
	ReceivedDesigns: {},
	ReceivedProjects: {},
	ReceivedDraft: { chat: ChatId, draft: wire<OpenDesign | null>() },
	ReceivedRaces: { chat: ChatId, races: wire<readonly RaceView[]>() },
	ReceivedSlices: { slices: wire<readonly Slice[]>() },
	ChangedDraft: { change: wire<DraftChange>() },
	SettledDraft: { chat: Schema.String, error: Schema.NullOr(Schema.String) },
	SelectedPrinter: { defaults: wire<Pick<SliceSettings, "profile" | "filament">>() },
	ChangedSliceSettings: { settings: wire<Partial<SliceSettings>>() },
	SelectedTarget: { printer: Schema.Number },
	SelectedTray: { tray: Schema.Number },
	PickedMaterial: { material: Schema.String },
	PickedPreset: { preset: Schema.String },
	PickedSpool: { design: Schema.NullOr(Schema.String), tray: Schema.Number },
	RequestedQueueAction: { action: wire<QueueAction>() },
	SettledQueueAction: { error: Schema.NullOr(Schema.String) },
	SelectedSliceDesign: { design: Schema.String },
	SelectedSlicePlate: { design: Schema.String, version: Schema.Number, plate: Schema.Number },
	ClickedSlice: {
		verification: Schema.optional(wire<Verification>()),
		fit: Schema.optional(Schema.String),
		id: Schema.String,
		design: wire<DesignRef>(),
		title: Schema.String,
		stl: Schema.String,
	},
	ProgressedSlice: { id: Schema.String, change: wire<Partial<OwnSlice>>() },
	ClickedVersion: { request: wire<GoRequest>() },
	SettledVersion: { error: Schema.NullOr(Schema.String) },
	SavedDesign: { design: Schema.String, version: Schema.Number },
	/** The saved version can take over the page that shows. */
	ReadyForSaved: { design: Schema.String, version: Schema.Number },
	ReceivedAccount: { account: wire<Account>() },
	ReceivedConnection: { connection: wire<Connection>() },
	ClickedSignIn: { provider: Schema.String, another: Schema.Boolean },
	ClickedDisconnect: { provider: Schema.String },
	ClickedCopy: { text: Schema.String },
	Copied: { text: Schema.NullOr(Schema.String) },
	ClickedCheck: {},
	ClickedRetryDevices: {},
	SettledCheck: { error: Schema.NullOr(Schema.String) },
	ClickedPrinterLater: {},
	ClickedMcpSetup: {},
	/** `id` is the session of another device. Null signs this one out. */
	ClickedSignOut: { id: Schema.NullOr(Schema.String) },
	SettledSignOut: { error: Schema.NullOr(Schema.String) },
	UpdatedText: { text: Schema.String, caret: Schema.optional(Schema.Number), references: Schema.optional(References) },
	OpenedReferences: {},
	MovedReference: { index: Schema.Number },
	DismissedReferences: {},
	ClosedReferences: { choice: Schema.optional(wire<MessageReference>()) },
	Dictation: { chat: ChatId, voice: wire<Voice | null>(), text: Schema.optional(Schema.String), error: Schema.optional(Schema.String) },
	AddedFiles: { files: Files },
	RejectedFiles: {},
	RemovedFile: { index: Schema.Number },
	SubmittedMessage: { id: Schema.String, suggestion: Schema.optional(Schema.Struct({ chat: ChatId, text: Schema.String })) },
	/** `from` is the chat it was written in, `to` the one it went to. */
	SucceededSend: { from: ChatId, to: Schema.String },
	FailedSend: { from: ChatId, reason: Schema.String },
	ClickedDecision: { job: Schema.String, allow: Schema.Boolean },
	FailedDecide: { job: Schema.String, reason: Schema.String },
	ClickedStop: {},
	ClickedArchive: { chat: Schema.String, archived: Schema.Boolean },
	FailedArchive: { chat: Schema.String, archived: Schema.Boolean, reason: Schema.String },
	ToggledArchived: {},
	FailedPost: { reason: Schema.String },
	/** This browser was just signed in with a pairing link. */
	Paired: { device: Schema.String },
	ScrolledLog: { atBottom: Schema.Boolean },
	ClickedLatest: {},
	ToggledTools: { open: Schema.Boolean },
	ToggledChatMenu: { open: Schema.Boolean },
	OpenedChatEdit: ChatChange,
	ChangedChatEdit: { value: Schema.String },
	CancelledChatEdit: {},
	SubmittedChatEdit: {},
	SavedChatEdit: ChatChange,
	FailedChatEdit: { chat: Schema.String, reason: Schema.String },
	ToggledAgentMenu: { open: Schema.Boolean },
	ToggledProvider: { id: Schema.String },
	/** A model or effort picked in the message box, for the open chat from its next message on. */
	PickedAgent: { pick: wire<AgentPick>() },
	/** Picks files for the message, only pictures with `photos`. */
	ClickedAttach: { photos: Schema.Boolean },
	ToggledDesigns: { open: Schema.Boolean },
	/** Adds a design to the message, one that only this browser has as a file. */
	AddedDesign: { design: wire<Design>() },
	OpenedTool: { tool: wire<ChatTool | null>() },
	/** What a tool made goes into the message, and `tool` stays open. */
	MadeWithTool: { text: Schema.String, files: Files },
	/** Starts a message in `chat`, else in a new one, with what to attach. */
	/** Without a chat it starts a new one, in `project` when there is one. */
	ClickedDiscuss: {
		text: Schema.String,
		files: Schema.optional(Files),
		chat: Schema.optional(Schema.String),
		project: Schema.optional(Schema.String),
		pickPhotos: Schema.optional(Schema.Boolean),
	},
	ClickedNewDesign: {},
	/** The old address of the list of designs, which are in their projects now. */
	OpenedDesigns: {},
	ClickedReload: {},
	ToggledColumn: { column: wire<Column>() },
	ReceivedAlerts: { alerts: wire<readonly Alert[]>() },
	/** Pause or Looks fine on an alert of the print watcher. Only this pauses a print it saw. */
	ClickedAlert: { id: Schema.String, action: wire<"pause" | "dismiss">() },
	SettledAlert: { error: Schema.NullOr(Schema.String) },
	DeletedDesign: {},
	DeletedDesignFromList: {},
	SelectedDesignRow: { design: Schema.String, range: Schema.Boolean, order: Schema.Array(Schema.String) },
	ClearedDesignSelection: {},
	ConfirmedDesignSelection: { open: Schema.Boolean },
	DeletedDesignSelection: {},
	FinishedDesignDeletion: { remaining: Schema.Array(Schema.String), error: Schema.NullOr(Schema.String) },
});

const EMPTY: Draft = { text: "", files: [], references: [], messageId: null, sending: false, error: null };
const draftKey = (chat: string | null) => chat ?? "new";
export const draftOf = ({ drafts }: StudioModel, chat: string | null): Draft => drafts[draftKey(chat)] ?? EMPTY;
export const withDraft = ({ drafts }: StudioModel, chat: string | null, change: Partial<Draft>) => ({
	drafts: { ...drafts, [draftKey(chat)]: { ...(drafts[draftKey(chat)] ?? EMPTY), ...change } },
});
export const withoutDraft = ({ drafts }: StudioModel, chat: string | null) => {
	const { [draftKey(chat)]: _, ...rest } = drafts;
	return { drafts: rest };
};
/** What is different about a message after it was changed: it is a new one. */
export const CHANGED = { messageId: null, error: null };

export class Conflict extends Error {}

export async function post<T = object>(path: string, body: FormData | object, signal: AbortSignal | null = null): Promise<T> {
	const response = await fetch(
		`/api/${path}`,
		body instanceof FormData
			? { method: "POST", body, signal }
			: { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, signal },
	).catch(() => Promise.reject(new Error("The studio can't be reached. Check the connection and try again.")));
	const answer = (await response.json().catch(() => ({}))) as T & { error?: string };
	if (response.ok) return answer;
	throw new (response.status === 409 ? Conflict : Error)(answer.error ?? `The studio answered with an error (${response.status}).`);
}

export const request = <T = object>(path: string, body: FormData | object) =>
	Effect.tryPromise({ try: (signal) => post<T>(path, body, signal), catch: (error) => (error as Error).message });

export const QueueRequest = Command.make("QueueRequest", { args: { action: wire<QueueAction>() } }, ({ action }) => {
	const { kind, ...body } = action;
	return request<{ url?: string }>(`queue/${kind}`, body).pipe(
		Effect.tap(({ url }) =>
			Effect.sync(() => {
				if ((kind === "review" || kind === "reprint") && url && /^\/prints\/[a-f0-9-]{36}$/.test(url) && location.pathname.startsWith("/prints"))
					location.assign(url);
			}),
		),
		Effect.match({
			onSuccess: () => Message.SettledQueueAction({ error: null }),
			onFailure: (error) => Message.SettledQueueAction({ error }),
		}),
	);
});

export const AnswerAlert = Command.make("AnswerAlert", { args: { id: Schema.String, action: wire<"pause" | "dismiss">() } }, ({ id, action }) =>
	request(`alerts/${action}`, { id }).pipe(
		Effect.match({ onSuccess: () => Message.SettledAlert({ error: null }), onFailure: (error) => Message.SettledAlert({ error }) }),
	),
);

export const AttachModel = Command.make("AttachModel", { args: { stl: Schema.String, name: Schema.String } }, ({ stl, name }) =>
	Effect.tryPromise(async (signal) => new File([await (await fetch(stl, { signal })).arrayBuffer()], name, { type: "model/stl" })).pipe(
		Effect.match({
			onSuccess: (file) => Message.AddedFiles({ files: [file] }),
			onFailure: () => Message.FailedPost({ reason: "This browser couldn’t read the design." }),
		}),
	),
);

export const SendMessage = Command.make(
	"SendMessage",
	{
		args: {
			chat: ChatId,
			id: Schema.String,
			text: Schema.String,
			files: Files,
			references: References,
			agent: wire<AgentPick>(),
			/** The project a new chat starts in. */
			project: Schema.NullOr(Schema.String),
		},
	},
	({ chat, id, text, files, references, agent, project }) => {
		const form = new FormData();
		if (chat !== null) form.set("chat", chat);
		// A new chat starts with what was picked in its message box. An existing one has it already.
		else for (const [key, value] of Object.entries({ ...agent, ...(project && { project }) })) form.set(key, value);
		form.set("id", id);
		let index = 0;
		form.set(
			"text",
			text.replaceAll(CHIP, () => `@${references[index++]!.name}`),
		);
		// Times the person says or reads in the chat, such as when a print pauses, are on this device's clock.
		form.set("zone", Intl.DateTimeFormat().resolvedOptions().timeZone);
		for (const reference of references) form.append("reference", referenceKey(reference));
		for (const file of files) form.append("files", file);
		return request<MessageAnswer>("messages", form).pipe(
			Effect.match({
				onSuccess: ({ chat: to }) => Message.SucceededSend({ from: chat, to }),
				onFailure: (reason) => Message.FailedSend({ from: chat, reason }),
			}),
		);
	},
);

export const Decide = Command.make("Decide", { args: { job: Schema.String, allow: Schema.Boolean } }, (decision) =>
	request("decisions", decision satisfies DecisionRequest).pipe(
		Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedDecide({ job: decision.job, reason }) }),
	),
);

const send = (path: string, body: object) =>
	request(path, body).pipe(Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedPost({ reason }) }));
export const Stop = Command.make("Stop", { args: { chat: Schema.String } }, (stop) => send("stop", stop satisfies StopRequest));
export const EditChat = Command.make("EditChat", { args: ChatChange }, ({ chat, action, value }) => {
	const change =
		action === "rename"
			? request("chats/rename", { chat, title: value } satisfies RenameChatRequest)
			: action === "move"
				? request("chats/move", { chat, project: value || null } satisfies MoveChatRequest)
				: request("chats/delete", { chat } satisfies DeleteChatRequest);
	return change.pipe(
		Effect.match({
			onSuccess: () => Message.SavedChatEdit({ chat, action, value }),
			onFailure: (reason) => Message.FailedChatEdit({ chat, reason }),
		}),
	);
});

export const Archive = Command.make("Archive", { args: { chat: Schema.String, archived: Schema.Boolean } }, (change) =>
	request("chats/archive", change satisfies ArchiveRequest).pipe(
		Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedArchive({ ...change, reason }) }),
	),
);
export const ChooseAgent = Command.make("ChooseAgent", { args: { chat: Schema.String, pick: wire<AgentPick>() } }, ({ chat, pick }) =>
	send("chats/agent", { chat, ...pick }),
);
export const Disconnect = Command.make("Disconnect", { args: { provider: Schema.String } }, ({ provider }) => send("disconnect", { provider }));
export const SignIn = Command.make("SignIn", { args: { provider: Schema.String, another: Schema.Boolean } }, ({ provider, another }) =>
	send("sign-in", { provider, another }),
);

export const Check = Command.make("Check", { args: {} }, () =>
	request("connection", {}).pipe(
		Effect.match({ onSuccess: () => Message.SettledCheck({ error: null }), onFailure: (error) => Message.SettledCheck({ error }) }),
	),
);

export const Copy = Command.make("Copy", { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(async () => Message.Copied({ text: (await copy(text)) ? text : null })),
);

const workspaceId = typeof document === "undefined" ? "" : (document.documentElement.dataset.workspace ?? "");
const LATER = "printer-later" + workspaceId;
export const wasPrinterPutOff = () => typeof localStorage !== "undefined" && localStorage.getItem(LATER) !== null;
export const PutPrinterOff = Command.make("PutPrinterOff", { args: {} }, () => Effect.sync(() => localStorage.setItem(LATER, "")));

/** The unsent text of each chat, so that a reload, such as Retry 3D's, keeps it. Files can't be kept here. */
const DRAFTS = "drafts" + workspaceId;
type Unsent = Record<string, Pick<Draft, "text" | "references" | "messageId">>;
export const keptDrafts = (): StudioModel["drafts"] => {
	try {
		return Object.fromEntries(
			Object.entries(JSON.parse(sessionStorage.getItem(DRAFTS) ?? "{}") as Unsent).map(([chat, draft]) => [chat, { ...EMPTY, ...draft }]),
		);
	} catch {
		return {};
	}
};
export const keepDrafts = (drafts: StudioModel["drafts"]) =>
	Subscription.make(
		"drafts",
		JSON.stringify(
			Object.fromEntries(
				Object.entries(drafts).flatMap(([chat, { text, references, messageId }]) =>
					text || references.length ? [[chat, { text, references, messageId }]] : [],
				),
			) satisfies Unsent,
		),
		(unsent) =>
			Stream.fromEffectDrain(
				Effect.sync(() => {
					try {
						sessionStorage.setItem(DRAFTS, unsent);
					} catch {
						// Without storage a reload loses them.
					}
				}),
			),
	);

const MCP_CHOSEN = "mcp-chosen" + workspaceId;
export const choseMcp = () => typeof localStorage !== "undefined" && localStorage.getItem(MCP_CHOSEN) !== null;
export const RememberMcp = Command.make("RememberMcp", { args: {} }, () => Effect.sync(() => localStorage.setItem(MCP_CHOSEN, "")));

/** What the login page left after a pairing link signed this tab in. Read once, so a reload says nothing. */
export const ReadPairing = Command.make("ReadPairing", { args: {} }, () =>
	Effect.sync(() => {
		const device = sessionStorage.getItem("brozzle-paired");
		sessionStorage.removeItem("brozzle-paired");
		return device ? Message.Paired({ device }) : Component.noop;
	}),
);

export const ChangeDraft = Command.make("ChangeDraft", { args: { request: wire<DraftRequest>() } }, ({ request: body }) =>
	request("draft", body).pipe(
		Effect.match({
			onSuccess: () => Message.SettledDraft({ chat: body.chat, error: null }),
			onFailure: (error) => Message.SettledDraft({ chat: body.chat, error }),
		}),
	),
);

/** What stands behind this page. Without a studio it keeps designs in the browser and leaves the agent and prints out. */
export type Setup = { connected: boolean; engines: Engines };

const readJson = async <T>(path: string): Promise<T | undefined> => {
	const response = await fetch(path);
	if (response.status >= 500) throw new Error(String(response.status));
	// A static host answers with its own page or a 404.
	return response.ok && response.headers.get("content-type")?.includes("json") ? ((await response.json()) as T) : undefined;
};

let setup: Promise<Setup> | undefined;
export const loadSetup = () =>
	(setup ??= Promise.all([
		readJson<Health>("/api/health").then((health) => typeof health?.signedIn === "boolean"),
		readJson<Engines>("/engines/index.json").catch(() => undefined),
	])
		.then(([connected, engines = {}]) => ({ connected, engines }))
		.catch(() => {
			// The studio is out of reach for now. The connection says so, and the next one looks again.
			setup = undefined;
			return { connected: true, engines: {} };
		}));

export class Surroundings extends Query.Service<Surroundings>()("Surroundings", { success: wire<Setup>(), staleTime: Duration.infinity }) {
	static readonly layer = this.toLayer(() => Effect.promise(loadSetup));
}

export const load = <T>(path: string) =>
	Effect.tryPromise({
		try: async (signal) => {
			const response = await fetch(path, { signal });
			if (!response.ok) throw new Error(String(response.status));
			return (await response.json()) as T;
		},
		catch: () => "unavailable",
	});

export class Projects extends Query.Service<Projects>()("Projects", {
	success: wire<readonly Project[]>(),
	error: Schema.String,
	staleTime: Duration.infinity,
}) {
	static readonly layer = this.toLayer(() => load<readonly Project[]>("/api/projects"));
}

/** What can be restored. */
export class DeletedProjects extends Query.Service<DeletedProjects>()("DeletedProjects", {
	success: wire<readonly Deleted[]>(),
	error: Schema.String,
	staleTime: Duration.infinity,
}) {
	static readonly layer = this.toLayer(() => load<readonly Deleted[]>("/api/projects/deleted"));
}

/** What the connected account offers, and what chats start with. Read again whenever a message box shows, as Settings may have changed it. */
export class AgentModels extends Query.Service<AgentModels>()("AgentModels", {
	success: wire<AgentChoices>(),
	error: Schema.String,
	staleTime: "5 seconds",
}) {
	static readonly layer = this.toLayer(() => load<AgentChoices>("/api/chat-model"));
}
export class ReloadAgentModels extends Command.Service<ReloadAgentModels>()("ReloadAgentModels", { invalidates: () => [AgentModels] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

export class ReloadProjects extends Command.Service<ReloadProjects>()("ReloadProjects", { invalidates: () => [Projects, DeletedProjects] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

export class Designs extends Query.Service<Designs>()("Designs", {
	success: wire<readonly Design[]>(),
	error: Schema.String,
	staleTime: Duration.infinity,
}) {
	static readonly layer = this.toLayer(() =>
		Effect.promise(loadSetup).pipe(
			Effect.flatMap(({ connected }) => (connected ? load<readonly Design[]>("/api/designs") : Effect.succeed([]))),
			Effect.zipWith(Effect.promise(localDesigns), (studio, local) =>
				[...local, ...studio].sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt)),
			),
		),
	);
}

export const availablePrinters = () => load<readonly DirectPrinter[]>("/api/queue/printers");

export class QueuePrinters extends Query.Service<QueuePrinters>()("QueuePrinters", {
	success: wire<readonly DirectPrinter[]>(),
	error: Schema.String,
	staleTime: 0,
	refetchInterval: "10 seconds",
}) {
	static readonly layer = this.toLayer(availablePrinters);
}

/**
 * Where the studio runs, and the devices signed in to it. `mac` is a studio inside the Mac app, `here` one on the computer
 * that asks, `name` that computer's name and `address` the host other devices reach it at.
 */
export type Place = { sessions: readonly Session[]; studio: { mac: boolean; here: boolean; name: string; address: string } };

export class Whereabouts extends Query.Service<Whereabouts>()("Whereabouts", {
	success: wire<Place>(),
	error: Schema.String,
	staleTime: "2 seconds",
	// A device can pair or sign out while this one is on any page.
	refetchInterval: "5 seconds",
}) {
	static readonly layer = this.toLayer(() => load<Place>("/settings?devices"));
}

export class ReloadPlace extends Command.Service<ReloadPlace>()("ReloadPlace", { invalidates: () => [Whereabouts] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

export const SignOut = Command.make("SignOut", { args: { id: Schema.NullOr(Schema.String) } }, ({ id }) =>
	attempt(
		async (signal) => {
			await access(signal, id === null ? "/access/logout" : "/access/revoke", { id });
			if (id === null) endSession();
			return Message.SettledSignOut({ error: null });
		},
		({ reason }) => Message.SettledSignOut({ error: reason }),
	),
);

export class Prints extends Query.Service<Prints>()("Prints", {
	success: wire<Board>(),
	error: Schema.String,
	staleTime: "5 seconds",
	refetchInterval: "10 seconds",
}) {
	static readonly layer = this.toLayer(() =>
		Effect.promise(loadSetup).pipe(
			Effect.flatMap(({ connected }) => (connected ? load<Board>("/api/board") : Effect.succeed<Board>({ planned: [], printing: [], done: [] }))),
		),
	);
}

export class ReloadDesigns extends Command.Service<ReloadDesigns>()("ReloadDesigns", { invalidates: () => [Designs, Surroundings] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}
/** The page's own script, which every build names anew. A sign-in page or the dev server has none. */
const scriptOf = (html: string) => /<script[^>]* src="(\/assets\/[^"]+)"/.exec(html)?.[1];
/** Older pages can still serve a commit hash as their revision. */
export const studioBuild = (revision: string | undefined) => (revision?.startsWith("v") ? `Studio ${revision}` : null);
const revisionOf = (html: string) => /<meta name="revision" content="([^"]+)"/.exec(html)?.[1];
let known: string | undefined;
/** iOS keeps an installed app's page for days, so it asks whether the studio serves a newer one. It says so once per build. */
export const CheckBuild = Command.make("CheckBuild", { args: {} }, () =>
	Effect.tryPromise(async (signal) => {
		known ??= document.querySelector('script[src^="/assets/"]')?.getAttribute("src") ?? undefined;
		// Not "/", which is the landing page on the public site. That site serves the app only to a request for a page.
		const response = await fetch(AppRoute.Open.href(), { cache: "no-store", headers: { accept: "text/html" }, signal });
		const html = response.ok ? await response.text() : "";
		const served = scriptOf(html);
		if (!known || !served || served === known) return Component.noop;
		known = served;
		return Message.FoundBuild({ build: studioBuild(revisionOf(html)) });
	}).pipe(Effect.orElseSucceed(() => Component.noop)),
);
export class ReloadPrints extends Command.Service<ReloadPrints>()("ReloadPrints", { invalidates: () => [Prints] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

/** How long a page is hidden, in ms, before it looks for what it missed. */
const AWAY = 10_000;

export const events = (chat: string | null) =>
	Subscription.make("events", chat, (chat) =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					let source: EventSource;
					let timer: ReturnType<typeof setTimeout>;
					const reportRecovery = document.documentElement.dataset.diagnostics === "on";
					let lostAt: number | undefined;
					const send = (message: typeof Message.Type) => void Queue.offerUnsafe(queue, message);
					const on = <K extends keyof Events>(name: K, message: (data: Events[K]) => typeof Message.Type) =>
						source.addEventListener(name, ({ data }: MessageEvent<string>) => send(message(JSON.parse(data))));
					const open = () => {
						source = new EventSource(chat === null ? "/api/events" : `/api/events?${new URLSearchParams({ chat })}`);
						source.onopen = () => {
							send(Message.OpenedEvents());
							if (lostAt === undefined) return;
							const duration = Math.max(1, Math.min(900_000, Math.round(performance.now() - lostAt)));
							lostAt = undefined;
							if (!document.hidden)
								void fetch("/api/diagnostics/recovery", { method: "POST", headers: { "x-brozzle-outage-ms": String(duration) } }).catch(() => {});
						};
						source.onerror = () => {
							send(Message.LostEvents());
							if (reportRecovery && !document.hidden) lostAt ??= performance.now();
							if (document.documentElement.dataset.workspace)
								void fetch("/access")
									.then((r) => r.json())
									.then((access) => {
										// Signing out closes the event stream before the account form gets its response.
										if (!access.workspace && [AppRoute.Account, AppRoute.Devices, AppRoute.Connect].some((route) => location.pathname === route.href()))
											endSession();
										else if (access.workspace !== document.documentElement.dataset.workspace) location.reload();
									})
									.catch(() => {});
							// After an error response, such as a 502 during a deploy, the browser doesn't try again.
							if (source.readyState === EventSource.CLOSED) timer = setTimeout(open, 3000);
						};
						on("chat", (update) => Message.ReceivedChat({ chat, update }));
						on("chats", (chats) => Message.ReceivedChats({ chats }));
						on("prints", (prints) => Message.ReceivedPrints({ prints }));
						on("projects", () => Message.ReceivedProjects());
						on("designs", () => Message.ReceivedDesigns());
						on("draft", (draft) => Message.ReceivedDraft({ chat, draft }));
						on("races", (races) => Message.ReceivedRaces({ chat, races }));
						on("slices", (slices) => Message.ReceivedSlices({ slices }));
						on("connection", (connection) => Message.ReceivedConnection({ connection }));
						on("account", (account) => Message.ReceivedAccount({ account }));
						on("alerts", (alerts) => Message.ReceivedAlerts({ alerts }));
					};
					const reopen = () => {
						clearTimeout(timer);
						source.close();
						open();
					};
					// A phone cuts the connection of an app in the background, often without an error event.
					let hiddenAt = 0;
					const onVisibility = () => {
						if (document.hidden) {
							hiddenAt = Date.now();
							lostAt = undefined;
						} else if (Date.now() - hiddenAt > AWAY) reopen();
					};
					open();
					document.addEventListener("visibilitychange", onVisibility);
					return () => {
						document.removeEventListener("visibilitychange", onVisibility);
						clearTimeout(timer);
						source.close();
					};
				}),
				(close) => Effect.sync(close),
			),
		),
	);

/** Without a studio there are no events to reconnect, so a page that was away for a while says so itself. */
export const comingBack = Subscription.make("comingBack", null, () =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let hiddenAt = Date.now();
				const onVisibility = () => {
					if (document.hidden) hiddenAt = Date.now();
					else if (Date.now() - hiddenAt > AWAY) Queue.offerUnsafe(queue, Message.CameBack());
				};
				document.addEventListener("visibilitychange", onVisibility);
				return () => document.removeEventListener("visibilitychange", onVisibility);
			}),
			(close) => Effect.sync(close),
		),
	),
);

/** Says which chat is in front of the person, since the studio notifies of an answer in any other. A page that goes silent counts as gone. */
export const looking = (chat: string | null) =>
	Subscription.make("looking", chat, () =>
		Stream.callback<typeof Message.Type>(() =>
			Effect.acquireRelease(
				Effect.sync(() => {
					if (chat === null) return () => {};
					const page = newId();
					const say = (isShown: boolean) => {
						const body = JSON.stringify({ page, chat: isShown ? chat : null });
						void fetch("/api/notifications/looking", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(
							() => {},
						);
					};
					const now = () => say(!document.hidden);
					const leave = () => say(false);
					const timer = setInterval(() => document.hidden || say(true), 15_000);
					now();
					document.addEventListener("visibilitychange", now);
					window.addEventListener("pagehide", leave);
					window.addEventListener("pageshow", now);
					return () => {
						clearInterval(timer);
						document.removeEventListener("visibilitychange", now);
						window.removeEventListener("pagehide", leave);
						window.removeEventListener("pageshow", now);
						leave();
					};
				}),
				(stop) => Effect.sync(stop),
			),
		),
	);

/** Slices in this browser, one at a time. A tab change doesn't end it, since the studio holds it and not the page. */
export const slicing = ({ id, stl, settings, verification }: OwnSlice) =>
	Subscription.make("slice", [id, stl, settings.profile, settings.mode, settings.filament, settings.supports], () =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.tryPromise({
				try: async (signal) => {
					const tell = (change: Partial<OwnSlice>) => void Queue.offerUnsafe(queue, Message.ProgressedSlice({ id, change }));
					const response = await fetch(stl, { signal });
					if (!response.ok) throw new Error("Couldn’t load this design.");
					const { gcode, ...result } = await slice(
						new Uint8Array(await response.arrayBuffer()),
						settings,
						(progress, stage) => tell({ progress, stage }),
						signal,
						verification,
					);
					tell({ status: "done", progress: 100, result: { ...result, gcode: URL.createObjectURL(new Blob([gcode], { type: "text/plain" })) } });
				},
				catch: (error) => (error as Error).message,
			}).pipe(Effect.catch((error) => Effect.sync(() => void Queue.offerUnsafe(queue, Message.ProgressedSlice({ id, change: { status: "failed", error } }))))),
		),
	);

export const isNewChat = ({ _tag }: typeof AppRoute.Type) => _tag === "NewChat" || _tag === "Chats" || _tag === "ChatStart" || _tag === "ProjectChat";

export const isRunning = (prints: StudioModel["prints"]) =>
	Object.values(prints).some(({ status }) => status === "starting" || status === "waiting" || status === "printing");

/** How long a print that ended stays on the bench, unless its outcome is recorded before. */
export const FRESH = 6 * 3_600_000;
/** Whether the page shows prints now. */
export const needsBoard = ({ route, prints, account, connection }: StudioModel) => {
	// The sidebar shows a print on every page, also one started at the printer. A quiet studio isn't polled.
	if (route._tag === "Prints" || route._tag === "PrintRecord" || isRunning(prints) || connection?.printers.some(({ job }) => job)) return true;
	if (!isNewChat(route) || !account?.signedIn) return false;
	return Object.values(prints).some(
		({ status, finished }) => status === "awaiting_approval" || (finished && !finished.outcome && Date.now() - Date.parse(finished.at) < FRESH),
	);
};

/** The archived chat a toast's Undo brings back. `n` counts the presses, so a second one for the same chat is new. */
export const Undo = Schema.NullOr(Schema.Struct({ chat: Schema.String, n: Schema.Number }));

export const StudioDef = Html.component({
	name: "Studio",
	props: Schema.Struct({ route: AppRoute, undo: Undo }),
	model: StudioModel,
	message: Message,
	restore: false,
	queries: {
		setup: { query: Surroundings, args: () => ({}), restore: false },
		projects: {
			query: Projects,
			// A chat's header names its project, and a design can go to another.
			args: ({ model: { picker, route } }) =>
				picker ||
				["Projects", "Project", "ProjectChat", "Chat", "Instructions", "Remix"].includes(route._tag) ||
				((route._tag === "Design" || route._tag === "Adjust" || route._tag === "Editor") && !isLocal(route.params.id))
					? {}
					: undefined,
			restore: false,
		},
		designs: { query: Designs, args: () => ({}), restore: false },
		deleted: { query: DeletedProjects, args: ({ model }) => (model.route._tag === "Projects" ? {} : undefined), restore: false },
		agents: {
			query: AgentModels,
			args: ({ model }) => (["Chat", "NewChat", "ProjectChat", "Draft"].includes(model.route._tag) && model.account?.signedIn ? {} : undefined),
			restore: false,
		},
		targets: {
			query: QueuePrinters,
			args: ({ model }) => (model.route._tag === "Slicing" && printerCapabilities(model.connection?.step).listTargets ? {} : undefined),
			restore: false,
		},
		place: {
			query: Whereabouts,
			args: () => (workspace() ? {} : undefined),
			restore: false,
		},
		board: {
			query: Prints,
			args: ({ model }) => (needsBoard(model) ? {} : undefined),
			restore: false,
		},
	},
});
