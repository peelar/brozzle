import { Duration, Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Query, Route, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Account, Board, Chat, ChatEntry, ChatUpdate, DecisionRequest, Design, Events, MessageAnswer, Print, StopRequest } from "../../src/api.ts";

/** The server is ours, so its JSON is typed by the contract and not checked again. */
export const wire = <T>(): Schema.Codec<T> => Schema.Any;

export const AppRoute = Route.union({
	NewChat: Route.make("/"),
	Chats: Route.make("/chats"),
	Chat: Route.make("/chats/:id", { params: { id: Schema.String } }),
	Designs: Route.make("/designs"),
	Design: Route.make("/designs/:id", { params: { id: Schema.String }, search: { v: Schema.optional(Schema.Int) } }),
	Prints: Route.make("/prints"),
	NotFound: Route.make("/*"),
});
export const Navigation = Router.navigable(AppRoute);

export type Result = Extract<ChatEntry, { type: "result" }>;
export type Column = "designing" | "planned" | "printing" | "done";

const Files = Schema.Array(Schema.instanceOf(File));

const ChatId = Schema.NullOr(Schema.String);

/** A message that is being written. */
const Draft = Schema.Struct({
	text: Schema.String,
	files: Files,
	/** Set once the message was tried, so that a retry isn't a second message. */
	messageId: Schema.NullOr(Schema.String),
	sending: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
});
export type Draft = typeof Draft.Type;

const StudioModel = Schema.Struct({
	route: AppRoute,
	/** The chat that is open, or was before another view. Null for a new one. */
	chat: ChatId,
	/** Null until the first list. */
	chats: Schema.NullOr(wire<readonly Chat[]>()),
	/** The connection broke off. */
	lost: Schema.Boolean,
	/** Each connection starts with the whole history, so its first update replaces what is here. */
	fresh: Schema.Boolean,
	/** The open chat doesn't exist. */
	missing: Schema.Boolean,
	/** Null until the first update. */
	entries: Schema.NullOr(wire<readonly ChatEntry[]>()),
	results: wire<Readonly<Record<string, Result>>>(),
	live: wire<Omit<ChatUpdate, "entries">>(),
	account: wire<Account>(),
	prints: wire<Readonly<Record<string, Print>>>(),
	/** Jobs answered on this page. The server's status lags behind the tap. */
	decided: Schema.Array(Schema.String),
	/** By chat, see `draftKey`. */
	drafts: Schema.Record(Schema.String, Draft),
	atBottom: Schema.Boolean,
	/** The board column a phone shows, once picked. */
	column: Schema.NullOr(wire<Column>()),
});
export type StudioModel = typeof StudioModel.Type;

export const Message = UiSchema.TaggedEnum({
	ChangedRoute: { route: AppRoute },
	OpenedEvents: {},
	LostEvents: {},
	ReceivedChat: { chat: ChatId, update: wire<ChatUpdate | null>() },
	ReceivedChats: { chats: wire<readonly Chat[]>() },
	ReceivedPrints: { prints: wire<Record<string, Print>>() },
	ReceivedDesigns: {},
	ReceivedAccount: { account: wire<Account>() },
	ClickedSignIn: {},
	UpdatedText: { text: Schema.String },
	AddedFiles: { files: Files },
	RejectedFiles: {},
	RemovedFile: { index: Schema.Number },
	SubmittedMessage: { id: Schema.String },
	/** `from` is the chat it was written in, `to` the one it went to. */
	SucceededSend: { from: ChatId, to: Schema.String },
	FailedSend: { from: ChatId, reason: Schema.String },
	ClickedDecision: { job: Schema.String, allow: Schema.Boolean },
	FailedDecide: { job: Schema.String, reason: Schema.String },
	ClickedStop: {},
	FailedPost: { reason: Schema.String },
	ScrolledLog: { atBottom: Schema.Boolean },
	ClickedLatest: {},
	ClickedDiscuss: { text: Schema.String },
	ClickedNewDesign: {},
	ClickedReload: {},
	ToggledColumn: { column: wire<Column>() },
});

const EMPTY: Draft = { text: "", files: [], messageId: null, sending: false, error: null };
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

const request = <T = unknown>(path: string, body: FormData | object) =>
	Effect.tryPromise({
		try: async (signal) => {
			const response = await fetch(
				`/api/${path}`,
				body instanceof FormData
					? { method: "POST", body, signal }
					: { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, signal },
			).catch(() => Promise.reject(new Error("The studio can't be reached. Check the connection and try again.")));
			if (response.ok) return (await response.json()) as T;
			const { error } = (await response.json().catch(() => ({}))) as { error?: string };
			throw new Error(error ?? `The studio answered with an error (${response.status}).`);
		},
		catch: (error) => (error as Error).message,
	});

export const SendMessage = Command.make(
	"SendMessage",
	{ args: { chat: ChatId, id: Schema.String, text: Schema.String, files: Files } },
	({ chat, id, text, files }) => {
		const form = new FormData();
		if (chat !== null) form.set("chat", chat);
		form.set("id", id);
		form.set("text", text);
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

const post = (path: string, body: object) =>
	request(path, body).pipe(Effect.match({ onSuccess: () => Component.noop, onFailure: (reason) => Message.FailedPost({ reason }) }));
export const Stop = Command.make("Stop", { args: { chat: Schema.String } }, (stop) => post("stop", stop satisfies StopRequest));
export const SignIn = Command.make("SignIn", {}, () => post("sign-in", {}));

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
	static readonly layer = this.toLayer(() => load<readonly Design[]>("designs"));
}

export class Prints extends Query.Service<Prints>()("Prints", {
	success: wire<Board>(),
	error: Schema.String,
	staleTime: "5 seconds",
	refetchInterval: "10 seconds",
}) {
	static readonly layer = this.toLayer(() => load<Board>("board"));
}

export class ReloadDesigns extends Command.Service<ReloadDesigns>()("ReloadDesigns", { invalidates: () => [Designs] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}
export class ReloadPrints extends Command.Service<ReloadPrints>()("ReloadPrints", { invalidates: () => [Prints] }) {
	static readonly layer = this.toLayer(() => Effect.void);
}

/** The studio as it changes, with one of its chats. */
export const events = (chat: string | null) => Subscription.make("events", chat, (chat) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let source: EventSource;
				let timer: ReturnType<typeof setTimeout>;
				const send = (message: typeof Message.Type) => void Queue.offerUnsafe(queue, message);
				const on = <K extends keyof Events>(name: K, message: (data: Events[K]) => typeof Message.Type) =>
					source.addEventListener(name, ({ data }: MessageEvent<string>) => send(message(JSON.parse(data))));
				const open = () => {
					source = new EventSource(chat === null ? "/api/events" : `/api/events?${new URLSearchParams({ chat })}`);
					source.onopen = () => send(Message.OpenedEvents());
					source.onerror = () => {
						send(Message.LostEvents());
						// After an error response, such as a 502 during a deploy, the browser doesn't try again.
						if (source.readyState === EventSource.CLOSED) timer = setTimeout(open, 3000);
					};
					on("chat", (update) => Message.ReceivedChat({ chat, update }));
					on("chats", (chats) => Message.ReceivedChats({ chats }));
					on("prints", (prints) => Message.ReceivedPrints({ prints }));
					on("designs", () => Message.ReceivedDesigns());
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

export const isRunning = (prints: StudioModel["prints"]) =>
	Object.values(prints).some(({ status }) => status === "starting" || status === "waiting" || status === "printing");

export const StudioDef = Html.component({
	name: "Studio",
	props: Schema.Struct({ route: AppRoute }),
	model: StudioModel,
	message: Message,
	restore: false,
	queries: {
		designs: { query: Designs, args: () => ({}), restore: false },
		board: {
			query: Prints,
			args: ({ model }) => (model.route._tag === "Prints" || isRunning(model.prints) ? {} : undefined),
			restore: false,
		},
	},
});
