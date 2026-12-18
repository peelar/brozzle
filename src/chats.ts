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
import type { Chat } from "./api.ts";

type Stored = Pick<Chat, "title" | "at"> & {
	/** The message that started it. */
	messageId: string | null;
	external?: boolean;
	author?: string;
	archived?: boolean;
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
export const titleOf = ({ text, files }: { text: string; files: readonly string[] }) =>
	(text || files.join(", ")).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);

const conversationOf = (id: string) => Number(id) as ConversationId;

export function listChats(stored: Readonly<Record<string, Stored>>, { tasks }: TaskGraph): Chat[] {
	const busy = new Set(Object.values(tasks).flatMap(({ background, conversationId }) => (background ? [] : [String(conversationId)])));
	return Object.entries(stored)
		.filter(([, chat]) => !chat.external)
		.map(([id, { title, at, archived }]) => ({ id, title, at, busy: busy.has(id), archived: !!archived }))
		.sort((a, b) => b.at - a.at);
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

		/** Writing in an archived chat brings it back. */
		send(chat: Conversation, input: InputSubmissionDraft): Promise<SubmissionId> {
			return chat.commit(async (tx) => {
				const stored = (await tx.doc(ChatsDoc)).chats[String(chat.id)]!;
				stored.at = Date.now();
				delete stored.archived;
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
