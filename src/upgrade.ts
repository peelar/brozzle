import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type ConversationId, type Cursor, defineDoc, type Harness, LiveDoc, ROOT_CONVERSATION_ID as ROOT } from "@earendil-works/pi-durable";
import type { Effort, Print } from "./api.ts";
import { type AgentDefaults, ChatsDoc, titleOf } from "./chats.ts";
import { CLAUDE } from "./claude.ts";
import type { SaveDetails } from "./draft.ts";
import { CODES_BY_NOTE } from "./library.ts";
import { savedBy } from "./modeling.ts";
import { PrintsDoc } from "./print-job.ts";

/** Where the prints were while there was one chat. */
const OldPrintsDoc = defineDoc<{ prints: Record<string, Omit<Print, "chat">> }>({
	kind: "studio.prints",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ prints: {} }),
	checkpointWhen: () => false,
});

/** Gives the prints that ended before there were codes theirs. */
export async function codePrints(harness: Harness): Promise<void> {
	const uncoded = ({ status, note, code }: Print) => status === "done" && !code && CODES_BY_NOTE.has(note);
	if (!Object.values((await harness.snapshot(PrintsDoc, context))!.prints).some(uncoded)) return;
	await harness.commit(async (tx) => {
		for (const print of Object.values((await tx.doc(PrintsDoc)).prints)) if (uncoded(print)) print.code = CODES_BY_NOTE.get(print.note)!;
	}, context);
}

/**
 * Once: chats take over the model that designed, since they now design themselves. A chat's own pick stays, as does
 * Claude Code, which always designed itself.
 */
export async function joinModels(harness: Harness): Promise<void> {
	if ((await harness.snapshot(ChatsDoc, context))!.joinedModels) return;
	await harness.commit(async (tx) => {
		type Designer = { designerProvider?: string; designerModel?: string; designerEffort?: Effort };
		const doc: AgentDefaults & Designer & { joinedModels?: true } = await tx.doc(ChatsDoc);
		doc.joinedModels = true;
		const { designerProvider, designerModel, designerEffort } = doc;
		for (const key of ["designerProvider", "designerModel", "designerEffort"] as const) delete doc[key];
		if (doc.chatProvider === CLAUDE) return;
		for (const key of ["chatProvider", "chatModel", "chatEffort"] as const) delete doc[key];
		if (designerProvider) doc.chatProvider = designerProvider;
		if (designerModel) doc.chatModel = designerModel;
		if (designerEffort) doc.chatEffort = designerEffort;
	}, context);
}

/**
 * Ends the questions of a tool there once was, ask_choice, that still wait for a pick. No page can answer them any more.
 * The question stays in the chat, and what the person writes next answers it.
 */
export async function endChoices(harness: Harness): Promise<void> {
	for (const id of Object.keys((await harness.snapshot(ChatsDoc, context))!.chats)) {
		const chat = await harness.conversation(Number(id) as ConversationId, context);
		const live = chat && (await harness.snapshot(LiveDoc, chat.id, context));
		if (live?.tools?.some(({ name, status }) => name === "ask_choice" && status !== "done")) await chat!.abort(context);
	}
}

/** The chat that saved each version, as `<design>/<number>`, from what the chats say. For versions from before they kept it. */
export async function savedInChats(harness: Harness): Promise<ReadonlyMap<string, string>> {
	const found = new Map<string, string>();
	const { chats } = (await harness.snapshot(ChatsDoc, context))!;
	for (const id of Object.keys(chats)) {
		const chat = chats[id]!.external ? undefined : await harness.conversation(Number(id) as ConversationId, context);
		let cursor: Cursor | undefined;
		do {
			const page = await chat?.entries({ order: "ascending" }, 200, cursor, context);
			for (const { kind, data, model } of page?.items ?? []) {
				const saves =
					kind === "studio.saved"
						? [data as SaveDetails]
						: (model ?? []).map((said) => (said.role === "toolResult" && !said.isError ? savedBy(said) : undefined));
				for (const saved of saves) if (saved) found.set(`${saved.design}/${saved.version}`, id);
			}
			cursor = page?.next;
		} while (cursor);
	}
	return found;
}

/** Makes a chat of what was the only conversation. Prints that are on their way go on. */
export async function upgrade(harness: Harness): Promise<void> {
	const root = await harness.conversation(ROOT, context);
	if (!root || !(await harness.snapshot(OldPrintsDoc, ROOT, context))) return;
	const { items } = await root.entries({ order: "ascending" }, 100, undefined, context);
	const first = items.find(({ kind }) => kind === "studio.message");
	await harness.commit(async (tx) => {
		const { prints } = await tx.doc(PrintsDoc);
		for (const [job, print] of Object.entries((await tx.doc(OldPrintsDoc, ROOT)).prints)) prints[job] = { ...print, chat: String(ROOT) };
		if (first)
			(await tx.doc(ChatsDoc)).chats[String(ROOT)] = { title: titleOf(first.data as { text: string; files: string[] }), at: Date.now(), messageId: null };
		await tx.retireDoc(OldPrintsDoc, ROOT);
	}, context);
}
