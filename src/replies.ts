// Tells the person of an answer in a chat they aren't looking at: on a phone, the page is gone as soon as they switch
// apps, and an answer can take many minutes. A chat that is open in front of them, on any device, stays quiet.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineExtension,
	type DocumentReader,
	type EntryRecord,
	GenerationTask,
	type Harness,
	hook,
	LiveDoc,
	type SubmissionId,
} from "@earendil-works/pi-durable";
import { ChatsDoc } from "./chats.ts";
import { notify } from "./notices.ts";
import { Refused } from "./portable.ts";
import { withoutFiles } from "./reply-files.ts";

/** How long a page counts after it last said so. It says so every 15 s, and a phone may freeze it before it says it left. */
const LOOKING_MS = 40_000;
/** The chat each open page shows, until when. */
const looking = new Map<string, { chat: string; until: number }>();

/** A page says which chat is in front of the person, or null once it is hidden or closed. */
export function look({ page, chat }: { page?: unknown; chat?: unknown }): void {
	if (typeof page !== "string" || !/^[\w-]{1,64}$/.test(page) || (chat !== null && (typeof chat !== "string" || !/^\d{1,16}$/.test(chat))))
		throw new Refused("Say which page shows which chat.");
	const now = Date.now();
	for (const [id, { until }] of looking) if (until < now) looking.delete(id);
	if (chat === null) looking.delete(page);
	else looking.set(page, { chat, until: now + LOOKING_MS });
}
const isLookedAt = (chat: string) => [...looking.values()].some((page) => page.chat === chat && page.until >= Date.now());

const LONGEST = 160;
/** The start of an answer as a notification shows it: its words on one line, without Markdown. */
export function plainStart(text: string): string {
	const words = withoutFiles(text)
		.replace(/^\s*(?:`{3,}|~{3,}).*$/gm, "")
		.replace(/^[\s|:-]+$/gm, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)+/gm, "")
		.replace(/`+|~~|(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])/gu, "")
		.replace(/\s*\|\s*/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const letters = Array.from(new Intl.Segmenter().segment(words), ({ segment }) => segment);
	return letters.length > LONGEST
		? `${letters
				.slice(0, LONGEST - 1)
				.join("")
				.trimEnd()}…`
		: words;
}

/** Notifies of something in a chat the person isn't looking at. */
export async function tell(reader: DocumentReader, conversation: ConversationId, body: string): Promise<void> {
	const id = String(conversation);
	const chat = (await reader.snapshot(ChatsDoc, context))?.chats[id];
	if (!chat || chat.external || chat.race || isLookedAt(id)) return;
	void notify({ title: chat.title, body, url: `/chats/${id}`, tag: `chat-${id}` });
}

/** The agent pauses on a card with a question, so its turn doesn't end. The same card shown again, as after a restart, tells nothing. */
export async function tellQuestion(tool: DocumentReader & { taskId: unknown; conversationId: ConversationId }, question: string): Promise<void> {
	const live = await tool.snapshot(LiveDoc, tool.conversationId, context);
	const isShown = live?.tools?.some(({ details }) => (details as { task?: string } | undefined)?.task === String(tool.taskId));
	if (!isShown) await tell(tool, tool.conversationId, question);
}

/** Tells when a message of the person's gets no answer at all. One they stopped themselves tells nothing. */
export async function tellFailure(harness: Harness, conversation: ConversationId, message: SubmissionId): Promise<void> {
	const end = await (await harness.submission(message, context))?.wait(context);
	if (end?.status === "unanswered" && !["aborted", "reset", "nothing_to_answer"].includes(end.reason))
		await tell(harness, conversation, "The agent couldn’t answer. Open the chat to see why.");
}

const isMessage = ({ kind }: EntryRecord) => kind === "studio.message";
/** What came of a wake-up or a print is the agent's to judge, with notify_user. So is a run in which it used that. */
const isNotified = ({ kind, data, model }: EntryRecord) =>
	(kind === "studio.called" && (data as { name: string }).name === "notify_user") ||
	!!model?.some((message) => message.role === "toolResult" && message.toolName === "notify_user");

export const tellReplies = defineExtension({
	name: "tell-replies",
	hooks: [
		hook(GenerationTask, {
			afterRun: async ({ first, answer, last }, api) => {
				const { items } = await api.entries({ minEntryId: first, maxEntryId: last }, 1000, undefined, context);
				if (!items.some(isMessage) || items.some(isNotified)) return undefined;
				const message = items.find(({ id }) => id === answer)?.model?.[0];
				const said = message?.role === "assistant" ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") : "";
				await tell(api, api.conversationId, plainStart(said) || "Your answer is ready.");
				return undefined;
			},
		}),
	],
});
