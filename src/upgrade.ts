import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, ROOT_CONVERSATION_ID as ROOT } from "@earendil-works/pi-durable";
import type { Print } from "./api.ts";
import { ChatsDoc, titleOf } from "./chats.ts";
import { CODES_BY_NOTE } from "./library.ts";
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
