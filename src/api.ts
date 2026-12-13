// What the server sends the web app and gets back. Types only: both sides import this file.

/**
 * `GET /api/events?chat=<id>` is a server-sent event stream with these events, each with a JSON body. Without a chat
 * it has everything but `chat`.
 */
export type Events = {
	/** The chat the connection asked for, or null when there is no such chat. Sent at once, then on every change. */
	chat: ChatUpdate | null;
	/** Every chat, the one written to last first. Always the whole list. */
	chats: Chat[];
	/** Every print that was put up for approval, by job id. Always the whole record. */
	prints: Record<string, Print>;
	/** The designs changed: load `GET /api/designs` again. */
	designs: null;
	account: Account;
};

/** The ChatGPT sign-in. Without it the agent can't answer. */
export type Account = {
	signedIn: boolean;
	/** Set while a sign-in waits for this code to be entered at the URL. */
	code?: { url: string; value: string };
	/** Why the last sign-in failed. */
	error?: string;
};

export type Chat = {
	id: string;
	/** How its first message begins. */
	title: string;
	/** When the last message was sent, in epoch milliseconds. */
	at: number;
	/** The agent works on an answer. */
	busy: boolean;
};

export type ChatUpdate = {
	/** Entries that are new on this connection, oldest first. The first update has the whole history. */
	entries: ChatEntry[];
	/** The answer being written now. Replaced by an entry when it is complete. */
	draft: AssistantPart[];
	busy: boolean;
	/** What goes on inside the tool call that is running, when it takes long. */
	progress?: Progress;
	/** Why the last run ended without an answer. */
	failure?: string;
	/** Messages sent while the agent was busy, not read yet. */
	queued: { text: string; files: string[] }[];
};

export type Progress = {
	callId: string;
	/** Name of the tool in use, or null while it thinks. */
	step: string | null;
	/** The newest picture of the part. */
	picture: string | null;
};

/** Pictures are URLs relative to the page. */
export type ChatEntry =
	| { id: string; type: "user"; text: string; files: string[]; pictures: string[] }
	| { id: string; type: "assistant"; parts: AssistantPart[]; error?: string }
	/** The result of the `call` part with this id. */
	| { id: string; type: "result"; callId: string; text: string; isError: boolean; pictures: string[] }
	/** Something that happened without a message, such as a finished print. */
	| { id: string; type: "event"; text: string }
	/** The agent started with a clean memory from here. Only in chats from before there could be several. */
	| { id: string; type: "topic" };

export type AssistantPart =
	| { type: "text"; text: string }
	| { type: "call"; id: string; name: string; args: unknown };

export type Print = {
	/** The chat that asked for it. */
	chat: string;
	queueItemId: number;
	/** Read from Bambuddy, never from the model. */
	facts: {
		file: string;
		printer: string;
		minutes: number | null;
		grams: number | null;
		filament: string;
		layer: string;
		plate: string;
		ignoresFilamentCheck: boolean;
	};
	status: "awaiting_approval" | "starting" | "waiting" | "printing" | "done";
	note: string;
	/** Percent. */
	progress: number | null;
};

/** `GET /api/designs`, newest first. */
export type Design = {
	/** Folder name; stable. */
	id: string;
	name: string;
	kind: "one-off" | "product";
	/** Newest first. Never empty. */
	versions: DesignVersion[];
};

export type DesignVersion = {
	number: number;
	/** What changed, in a sentence. */
	note: string;
	createdAt: string;
	/** Bounding box in mm. */
	size: [number, number, number];
	/** Screenshots from several sides, the main one first. */
	pictures: string[];
	/** Downloads. */
	stl: string;
	source: string;
	/** The STL in Bambuddy's library. */
	libraryFileId: number;
};

/** `GET /api/board`, from Bambuddy's queue and print history. Designs that never reached it come from `/api/designs`. */
export type Board = {
	/** In the queue, not started. */
	planned: BoardItem[];
	printing: BoardItem[];
	/** Newest first. */
	done: BoardItem[];
};

export type BoardItem = {
	/** Queue item or archive, for example `queue-12`. */
	id: string;
	title: string;
	printer: string | null;
	state: "held" | "queued" | "printing" | "completed" | "failed" | "cancelled" | "skipped";
	/** Why it waits or failed. */
	note: string | null;
	minutes: number | null;
	grams: number | null;
	filament: string | null;
	progress: number | null;
	picture: string | null;
	/** When it was queued, or when it ended. */
	at: string;
	/** Set when the file came from a design here. */
	design: { id: string; version: number } | null;
};

/**
 * Posts answer 200, or an error status with `{ error: string }` to show the user.
 *
 * - `POST /api/messages`: multipart form with `id` (a UUID made once per message, kept when retrying), `text`, any
 *   number of `files` (STL, STEP, 3MF or images, 100 MB in all) and `chat`. Without a chat it starts one. Answers
 *   `MessageAnswer`.
 * - `POST /api/decisions`: `DecisionRequest`.
 * - `POST /api/stop`: `StopRequest`. Stops the answer being written in a chat. Prints go on.
 * - `POST /api/sign-in`: starts a ChatGPT sign-in. Its code comes as an `account` event.
 */
export type DecisionRequest = { job: string; allow: boolean };
export type StopRequest = { chat: string };
export type MessageAnswer = { chat: string };
