import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type AgentChange,
	configure,
	type Conversation,
	type ConversationId,
	defineDoc,
	type Harness,
	type InputSubmissionDraft,
	type SubmissionId,
	type TaskGraph,
} from "@earendil-works/pi-durable";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { Chat } from "./api.ts";

type Stored = Pick<Chat, "title" | "at"> & {
	/** The message that started it. */
	messageId: string | null;
	external?: boolean;
	author?: string;
	archived?: boolean;
	/** The time zone of the browser the last message came from, for clock times the person says or reads. */
	zone?: string;
};

/** The chats by id, which is the id of their conversation. The designer's conversations are not chats. */
export const ChatsDoc = defineDoc<{ chats: Record<string, Stored>; chatModel?: string; designerModel?: string }>({
	kind: "studio.chats",
	version: 1,
	scope: "session",
	initial: () => ({ chats: {} }),
	checkpointWhen: () => false,
});

const MAX_TITLE = 100;
/** One plain line: no Markdown, quotes or closing punctuation, whoever wrote it. */
export function cleanTitle(text: string) {
	const line = text
		.split("\n")
		.map((line) => line.trim())
		.find((line) => /[\p{L}\p{N}]/u.test(line));
	return (line ?? "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "")
		.replace(/`+|~~|(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])/gu, "")
		.replace(/\s+/g, " ")
		.replace(/^(?:title|name)\s*:\s*/i, "")
		.replace(/^["'“”‘’«»„\s]+/, "")
		.replace(/["'“”‘’«»„\s.,:;!?…]+$/, "")
		.slice(0, MAX_TITLE);
}
export const titleOf = ({ text, files }: { text: string; files: readonly string[] }) => cleanTitle(text) || cleanTitle(files.join(", "));

const NAMING = `Name this chat with a 3D-printing studio in two to five words, such as Air Cube enclosure or Phone stand, in the user's language. Reply with the name alone: no Markdown, quotes or final punctuation.`;
const textOf = (content: unknown) =>
	typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") : "";

/**
 * Once the first answer is done, the chat model names the chat in a few words. Until then, and when it can't, the
 * title stays the start of the first message. Never fails, so the chat never waits for it.
 */
export async function nameChat(harness: Harness, models: Models, model: Model<Api> | undefined, chat: Conversation, first: SubmissionId) {
	try {
		if (!model) return;
		await (await harness.submission(first, context))?.wait(context);
		const { items } = await chat.entries({ order: "ascending" }, 50, undefined, context);
		const said = items
			.flatMap((entry) => entry.model ?? [])
			.flatMap(({ role, content }) => ((role === "user" || role === "assistant") && textOf(content).trim() ? [`${role}: ${textOf(content)}`] : []))
			.join("\n\n")
			.slice(0, 4000);
		const answer = await models.completeSimple(
			model,
			{ systemPrompt: NAMING, messages: [{ role: "user", content: said, timestamp: Date.now() }] },
			{ maxTokens: 24, signal: AbortSignal.timeout(30_000) },
		);
		const title = answer.stopReason === "stop" ? cleanTitle(textOf(answer.content)) : "";
		if (!title) return;
		await harness.commit(async (tx) => {
			const stored = (await tx.doc(ChatsDoc)).chats[String(chat.id)];
			if (stored) stored.title = title;
		}, context);
	} catch (error) {
		console.warn("Couldn't name a chat:", error);
	}
}

const conversationOf = (id: string) => Number(id) as ConversationId;

export function listChats(stored: Readonly<Record<string, Stored>>, { tasks }: TaskGraph): Chat[] {
	const busy = new Set(Object.values(tasks).flatMap(({ background, conversationId }) => (background ? [] : [String(conversationId)])));
	return (
		Object.entries(stored)
			.filter(([, chat]) => !chat.external)
			// Chats from before titles were cleaned keep their Markdown in storage.
			.map(([id, { title, at, archived }]) => ({ id, title: cleanTitle(title) || title, at, busy: busy.has(id), archived: !!archived }))
			.sort((a, b) => b.at - a.at)
	);
}

export function createChats(harness: Harness, agent: (chatModel?: string) => AgentChange) {
	return {
		/** Nothing for a conversation that is not a chat. */
		async find(id: string): Promise<Conversation | undefined> {
			const { chats } = (await harness.snapshot(ChatsDoc, context))!;
			return Object.hasOwn(chats, id) && !chats[id].external ? harness.conversation(conversationOf(id), context) : undefined;
		},

		/** A first message that is sent again finds the chat it started. */
		async start(messageId: string, title: string, external = false, author?: string): Promise<Conversation> {
			const id = await harness.commit(async (tx) => {
				const { chats, chatModel } = await tx.doc(ChatsDoc);
				const started = Object.keys(chats).find((id) => chats[id]!.messageId === messageId && !!chats[id]!.external === external);
				if (started) {
					if (author !== undefined && chats[started]!.author !== author) chats[started]!.author = author;
					return conversationOf(started);
				}
				const { id } = await tx.createConversation({ ownership: { kind: "ownerless" } });
				await configure(tx, id, agent(chatModel));
				chats[String(id)] = { title, at: Date.now(), messageId, ...(author !== undefined ? { author } : {}), ...(external ? { external } : {}) };
				return id;
			}, context);
			return (await harness.conversation(id, context))!;
		},

		/** Writing in an archived chat brings it back. `zone` is the time zone of the browser it came from. */
		send(chat: Conversation, input: InputSubmissionDraft, zone?: string): Promise<SubmissionId> {
			return chat.commit(async (tx) => {
				const stored = (await tx.doc(ChatsDoc)).chats[String(chat.id)]!;
				stored.at = Date.now();
				delete stored.archived;
				if (zone) stored.zone = zone;
				return chat.admit(tx, input);
			}, context);
		},

		/** Only hides it: its messages, designs and any work still running stay. */
		async archive(chat: Conversation, archived: boolean): Promise<void> {
			await chat.commit(async (tx) => {
				const stored = (await tx.doc(ChatsDoc)).chats[String(chat.id)]!;
				if (archived) stored.archived = true;
				else delete stored.archived;
			}, context);
		},

		/** Brings every chat to the current settings, such as another model. "" goes back to the default. The designer reads its model when it starts. */
		async configure(choice: { chatModel?: string; designerModel?: string } = {}): Promise<void> {
			await harness.commit(async (tx) => {
				const stored = await tx.doc(ChatsDoc);
				for (const key of ["chatModel", "designerModel"] as const) {
					if (choice[key] === "") delete stored[key];
					else if (choice[key] !== undefined) stored[key] = choice[key];
				}
				const settings = agent(stored.chatModel);
				for (const id of Object.keys(stored.chats)) await configure(tx, conversationOf(id), settings);
			}, context);
		},
	};
}
