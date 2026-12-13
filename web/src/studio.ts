import { Duration, Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Query, Route, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Account, Board, ChatEntry, ChatUpdate, Connection, DecisionRequest, Design, Draft, DraftRequest, Engines, Events, Health, Print, Slice } from "../../src/api.ts";
import type { SliceSettings } from "./slicing/project.ts";
import { slice } from "./slicing/slicer.ts";
import { deleteLocal, localDesigns } from "./store.ts";

/** The server is ours, so its JSON is typed by the contract and not checked again. */
export const wire = <T>(): Schema.Codec<T> => Schema.Any;

export const AppRoute = Route.union({
	Chat: Route.make("/"),
	Designs: Route.make("/designs"),
	Design: Route.make("/designs/:id", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	/** Parameters in 3D. */
	Adjust: Route.make("/designs/:id/adjust", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	/** SolidCraft itself. */
	Editor: Route.make("/designs/:id/editor", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	/** What the agent has open. */
	Draft: Route.make("/draft"),
	/** A design from a link, in the part after the #, or from a file. */
	Open: Route.make("/open"),
	/** `design` and `v` choose what to slice, `job` what to look at. */
	Slicing: Route.make("/slicing", { search: { design: Schema.optional(Schema.String), v: Schema.optional(Schema.Int), job: Schema.optional(Schema.String) } }),
	Prints: Route.make("/prints"),
	/** ChatGPT and the printer. */
	Connections: Route.make("/connections"),
	NotFound: Route.make("/*"),
});
export const Navigation = Router.navigable(AppRoute);

export type Result = Extract<ChatEntry, { type: "result" }>;
export type Column = "designing" | "planned" | "printing" | "done";

/** A slicing in this browser. The agent's come from the server as `Slice`. */
export type OwnSlice = {
	id: string;
	design: { id: string; version: number };
	name: string;
	stl: string;
	settings: SliceSettings;
	status: "slicing" | "done" | "failed";
	stage: string;
	progress: number;
	result?: { minutes: number; grams: number; layers: number; gcode: string; warnings: string[] };
	error?: string;
};

const Files = Schema.Array(Schema.instanceOf(File));

const StudioModel = Schema.Struct({
	route: AppRoute,
	connected: Schema.Boolean,
	/** Each connection starts with the whole history, so its first update replaces what is here. */
	fresh: Schema.Boolean,
	/** Null until the first update. */
	entries: Schema.NullOr(wire<readonly ChatEntry[]>()),
	results: wire<Readonly<Record<string, Result>>>(),
	live: wire<Omit<ChatUpdate, "entries">>(),
	/** Null until the first update. */
	account: Schema.NullOr(wire<Account>()),
	/** Null until the first update. */
	connection: Schema.NullOr(wire<Connection>()),
	checkingConnection: Schema.Boolean,
	/** The person wants to set up the printer later. */
	printerLater: Schema.Boolean,
	/** The text that was copied last. */
	copied: Schema.NullOr(Schema.String),
	prints: wire<Readonly<Record<string, Print>>>(),
	/** Jobs answered on this page. The server's status lags behind the tap. */
	decided: Schema.Array(Schema.String),
	text: Schema.String,
	files: Files,
	/** Set once a message was tried, so that a retry isn't a second message. */
	messageId: Schema.NullOr(Schema.String),
	sending: Schema.Boolean,
	sendError: Schema.NullOr(Schema.String),
	atBottom: Schema.Boolean,
	confirmingTopic: Schema.Boolean,
	/** Null until the first update, and without a studio. */
	openDesign: Schema.NullOr(wire<Draft>()),
	/** A change of the open design is on its way. */
	changing: Schema.Boolean,
	slices: wire<readonly Slice[]>(),
	/** Newest first. Kept here, so that they go on while another tab is shown. */
	ownSlices: wire<readonly OwnSlice[]>(),
	sliceSettings: wire<SliceSettings>(),
	/** The board column a phone shows, once picked. */
	column: Schema.NullOr(wire<Column>()),
});
export type StudioModel = typeof StudioModel.Type;

export type DraftChange = { parameters: Record<string, string> } | { step: "undo" | "redo" };

export const Message = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute },
	OpenedEvents: {},
	LostEvents: {},
	ReceivedChat: { update: wire<ChatUpdate>() },
	ReceivedPrints: { prints: wire<Record<string, Print>>() },
	ReceivedDesigns: {},
	ReceivedDraft: { draft: wire<Draft>() },
	ReceivedSlices: { slices: wire<readonly Slice[]>() },
	ChangedDraft: { change: wire<DraftChange>() },
	SettledDraft: { error: Schema.NullOr(Schema.String) },
	ChangedSliceSettings: { settings: wire<Partial<SliceSettings>>() },
	SelectedSliceDesign: { design: Schema.String },
	ClickedSlice: { id: Schema.String, design: Schema.String, version: Schema.Number, name: Schema.String, stl: Schema.String },
	ProgressedSlice: { id: Schema.String, change: wire<Partial<OwnSlice>>() },
	SavedDesign: { design: Schema.String, version: Schema.Number },
	ReceivedAccount: { account: wire<Account>() },
	ReceivedConnection: { connection: wire<Connection>() },
	ClickedSignIn: {},
	ClickedCopy: { text: Schema.String },
	Copied: { text: Schema.NullOr(Schema.String) },
	ClickedCheck: {},
	SettledCheck: { error: Schema.NullOr(Schema.String) },
	ClickedPrinterLater: {},
	UpdatedText: { text: Schema.String },
	AddedFiles: { files: Files },
	RejectedFiles: {},
	RemovedFile: { index: Schema.Number },
	SubmittedMessage: { id: Schema.String },
	SucceededSend: {},
	FailedSend: { reason: Schema.String },
	ClickedDecision: { job: Schema.String, allow: Schema.Boolean },
	FailedDecide: { job: Schema.String, reason: Schema.String },
	ToggledRole: { role: wire<ChatUpdate["role"]>() },
	ClickedStop: {},
	RequestedTopicDialog: { open: Schema.Boolean },
	ConfirmedTopic: {},
	FailedPost: { reason: Schema.String },
	ScrolledLog: { atBottom: Schema.Boolean },
	ClickedLatest: {},
	ClickedDiscuss: { text: Schema.String },
	ClickedNewDesign: {},
	ClickedReload: {},
	ToggledColumn: { column: wire<Column>() },
	ClickedDelete: { design: Schema.String },
});

export const draft = (text: string, rest: Partial<StudioModel> = {}) => ({ text, messageId: null, sendError: null, ...rest });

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

const request = (path: string, body: FormData | object) =>
	Effect.tryPromise({ try: (signal) => post(path, body, signal), catch: (error) => (error as Error).message }).pipe(Effect.asVoid);

export const SendMessage = Command.make(
	"SendMessage",
	{ args: { id: Schema.String, text: Schema.String, files: Files } },
	({ id, text, files }) => {
		const form = new FormData();
		form.set("id", id);
		form.set("text", text);
		for (const file of files) form.append("files", file);
		return request("messages", form).pipe(
			Effect.match({ onSuccess: () => Message.SucceededSend(), onFailure: (reason) => Message.FailedSend({ reason }) }),
		);
	},
);

export const Decide = Command.make("Decide", { args: { job: Schema.String, allow: Schema.Boolean } }, (decision) =>
	request("decisions", decision satisfies DecisionRequest).pipe(
		Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedDecide({ job: decision.job, reason }) }),
	),
);

export const Post = Command.make(
	"Post",
	{ args: { path: Schema.Literals(["role", "stop", "new-topic", "sign-in"]), body: wire<object>() } },
	({ path, body }) =>
		request(path, body).pipe(
			Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedPost({ reason }) }),
		),
);

export const Check = Command.make("Check", { args: {} }, () =>
	request("connection", {}).pipe(Effect.match({ onSuccess: () => Message.SettledCheck({ error: null }), onFailure: (error) => Message.SettledCheck({ error }) })),
);

/** The clipboard API needs HTTPS, which a studio at home may not have. */
async function copy(text: string): Promise<boolean> {
	if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
	const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
	field.style.position = "fixed";
	const focused = document.activeElement;
	document.body.append(field);
	field.select();
	const isCopied = document.execCommand("copy");
	field.remove();
	if (focused instanceof HTMLElement) focused.focus();
	return isCopied;
}

export const Copy = Command.make("Copy", { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(async () => Message.Copied({ text: (await copy(text)) ? text : null })),
);

const LATER = "printer-later";
export const wasPrinterPutOff = () => typeof localStorage !== "undefined" && localStorage.getItem(LATER) !== null;
export const PutPrinterOff = Command.make("PutPrinterOff", { args: {} }, () => Effect.sync(() => localStorage.setItem(LATER, "")));

export const ChangeDraft = Command.make("ChangeDraft", { args: { request: wire<DraftRequest>() } }, ({ request: body }) =>
	request("draft", body).pipe(Effect.match({ onSuccess: () => Message.SettledDraft({ error: null }), onFailure: (error) => Message.SettledDraft({ error }) })),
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

const load = <T>(path: string) =>
	Effect.tryPromise({
		try: async (signal) => {
			const response = await fetch(`/api/${path}`, { signal });
			if (!response.ok) throw new Error(String(response.status));
			return (await response.json()) as T;
		},
		catch: () => "unavailable",
	});

export class Designs extends Query.Service<Designs>()("Designs", {
	success: wire<readonly Design[]>(),
	error: Schema.String,
	staleTime: Duration.infinity,
}) {
	static readonly layer = this.toLayer(() =>
		Effect.promise(loadSetup).pipe(
			Effect.flatMap(({ connected }) => (connected ? load<readonly Design[]>("designs") : Effect.succeed([]))),
			Effect.zipWith(Effect.promise(localDesigns), (studio, local) => [...local, ...studio].sort((a, b) => b.versions[0]!.createdAt.localeCompare(a.versions[0]!.createdAt))),
		),
	);
}

export class Prints extends Query.Service<Prints>()("Prints", {
	success: wire<Board>(),
	error: Schema.String,
	staleTime: "5 seconds",
	refetchInterval: "10 seconds",
}) {
	static readonly layer = this.toLayer(() => load<Board>("board"));
}

export class ReloadDesigns extends Command.Service<ReloadDesigns>()("ReloadDesigns", { invalidates: () => [Designs, Surroundings] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}
export class ReloadPrints extends Command.Service<ReloadPrints>()("ReloadPrints", { invalidates: () => [Prints] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

export const events = Subscription.make(
	"events",
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let source: EventSource;
				let timer: ReturnType<typeof setTimeout>;
				const send = (message: typeof Message.Type) => void Queue.offerUnsafe(queue, message);
				const on = <K extends keyof Events>(name: K, message: (data: Events[K]) => typeof Message.Type) =>
					source.addEventListener(name, ({ data }: MessageEvent<string>) => send(message(JSON.parse(data))));
				const open = () => {
					source = new EventSource("/api/events");
					source.onopen = () => send(Message.OpenedEvents());
					source.onerror = () => {
						send(Message.LostEvents());
						// After an error response, such as a 502 during a deploy, the browser doesn't try again.
						if (source.readyState === EventSource.CLOSED) timer = setTimeout(open, 3000);
					};
					on("chat", (update) => Message.ReceivedChat({ update }));
					on("prints", (prints) => Message.ReceivedPrints({ prints }));
					on("designs", () => Message.ReceivedDesigns());
					on("draft", (draft) => Message.ReceivedDraft({ draft }));
					on("slices", (slices) => Message.ReceivedSlices({ slices }));
					on("connection", (connection) => Message.ReceivedConnection({ connection }));
					on("account", (account) => Message.ReceivedAccount({ account }));
				};
				const reopen = () => {
					clearTimeout(timer);
					source.close();
					open();
				};
				// A phone cuts the connection of an app in the background, often without an error event.
				let hiddenAt = 0;
				const onVisibility = () => {
					if (document.hidden) hiddenAt = Date.now();
					else if (Date.now() - hiddenAt > 10_000) reopen();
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

/** Slices in this browser, one at a time. A tab change doesn't end it, since the studio holds it and not the page. */
export const slicing = ({ id, stl, settings }: OwnSlice) =>
	Subscription.make("slice", [id, stl, settings.profile, settings.mode, settings.filament, settings.supports], () =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.tryPromise({
				try: async (signal) => {
					const tell = (change: Partial<OwnSlice>) => void Queue.offerUnsafe(queue, Message.ProgressedSlice({ id, change }));
					const response = await fetch(stl, { signal });
					if (!response.ok) throw new Error("The design couldn't be loaded.");
					const { gcode, ...result } = await slice(new Uint8Array(await response.arrayBuffer()), settings, (progress, stage) => tell({ progress, stage }), signal);
					tell({ status: "done", progress: 100, result: { ...result, gcode: URL.createObjectURL(new Blob([gcode], { type: "text/plain" })) } });
				},
				catch: (error) => (error as Error).message,
			}).pipe(Effect.catch((error) => Effect.sync(() => void Queue.offerUnsafe(queue, Message.ProgressedSlice({ id, change: { status: "failed", error } }))))),
		),
	);

export const DeleteDesign = Command.make("DeleteDesign", { args: { design: Schema.String } }, ({ design }) =>
	Effect.tryPromise({ try: () => deleteLocal(design), catch: (error) => (error as Error).message }).pipe(
		Effect.match({ onSuccess: () => Message.ReceivedDesigns(), onFailure: (reason) => Message.FailedPost({ reason }) }),
	),
);

export const isRunning = (prints: StudioModel["prints"]) =>
	Object.values(prints).some(({ status }) => status === "starting" || status === "waiting" || status === "printing");

export const StudioDef = Html.component({
	name: "Studio",
	props: Schema.Struct({ route: AppRoute }),
	model: StudioModel,
	message: Message,
	restore: false,
	queries: {
		setup: { query: Surroundings, args: () => ({}), restore: false },
		designs: { query: Designs, args: () => ({}), restore: false },
		board: {
			query: Prints,
			args: ({ model }) => (model.route._tag === "Prints" || isRunning(model.prints) ? {} : undefined),
			restore: false,
		},
	},
});
