// Files an answer names by their place on the studio's disk, such as `![Front](sandbox:/data/workspaces/…/front.png)`.
//
// The agent may keep a screenshot in a file and name that. A browser can't open it. The picture is also in the chat's
// transcript, which outlives the draft, so the answer shows that one. No path is ever read from disk.
import { resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ConversationId, Cursor, EntryId, EntryRecord, Harness } from "@earendil-works/pi-durable";
import { DATA_DIR } from "./auth.ts";

/** Code, which stays as it is, or a link or picture. Its words may hold a picture, and its address spaces and brackets. */
const LINK = new RegExp(
	[
		/^ {0,3}(?<fence>`{3,}|~{3,})[^]*?^ {0,3}\k<fence>/,
		/(?<!`)(?<ticks>`+)(?!`)(?:(?!\n\s*\n)[^])*?(?<!`)\k<ticks>(?!`)/,
		/(?<image>!?)\[(?<words>(?:[^[\]\\]|\\.|\[[^[\]]*\](?:\([^()\n]*\))?)*)\]\(\s*(?:<(?<quoted>[^<>\n]*)>|(?<bare>[^()<>\n]*?(?:\([^()\n]*\)[^()<>\n]*?)*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/,
	]
		.map(({ source }) => source)
		.join("|"),
	"gm",
);

/** The path an address names on the studio's disk, or nothing for one a browser can open. */
function diskPath(address: string): string | undefined {
	const stripped = address.replace(/^(?:sandbox|file):(?:\/\/(?=\/))?/i, "");
	let path = stripped;
	try {
		path = decodeURIComponent(stripped);
	} catch {
		// A percent sign of the name itself.
	}
	return stripped !== address || path.startsWith(resolve(DATA_DIR) + sep) ? path : undefined;
}

/** The text with what `show` makes of each link to and picture of a file on the disk. */
function replaceFiles(text: string, show: (path: string, words: string, image: string) => string): string {
	return text.replace(LINK, (all, ...rest) => {
		const { image, words, quoted, bare } = rest.at(-1) as Partial<Record<string, string>>;
		if (words === undefined) return all;
		const shown = replaceFiles(words, show);
		const path = diskPath(quoted ?? bare!);
		return path === undefined ? all.replace(words, () => shown) : show(path, shown, image!);
	});
}

/** An answer that is still being written shows the words alone, also of a link whose address has only begun. */
export const withoutFiles = (text: string) => replaceFiles(text, (_path, words) => words).replace(/!?\[([^[\]\n]*)\]\([^()\n]*$/, "$1");

/** An answer with the pictures its chat took before it. Of anything else it names on the disk, only the words stay. */
export async function showFiles(harness: Harness, { id, conversationId }: EntryRecord, text: string): Promise<string> {
	const wanted = new Set<string>();
	replaceFiles(text, (path) => {
		wanted.add(path);
		return "";
	});
	if (!wanted.size) return text;
	const found = await findPictures(harness, conversationId, id, wanted);
	return replaceFiles(text, (path, words, image) => {
		const url = found.get(path);
		return url ? `${image}[${words}](${url})` : `${words || "Picture"} (not available)`;
	});
}

/** Where the page gets each picture, by the path it was kept at. A path used again stands for the newest before `answer`. */
async function findPictures(harness: Harness, chat: ConversationId, answer: EntryId, wanted: ReadonlySet<string>): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	const search = async (conversationId: ConversationId): Promise<boolean> => {
		let entries: Cursor | undefined;
		do {
			const { items, next } = await harness.commit((tx) => tx.scanEntries({ conversationId, maxEntryId: answer }, 50, entries), context);
			for (const entry of items) {
				const kept = keptPicture(entry);
				if (kept && wanted.has(kept.path) && !found.has(kept.path)) found.set(kept.path, kept.url);
			}
			if (found.size === wanted.size) return true;
			entries = next;
		} while (entries);
		return false;
	};
	if (await search(chat)) return found;
	// Chats from before the agent modelled itself had a conversation for each design.
	let designs: Cursor | undefined;
	do {
		const page = await harness.commit((tx) => tx.scanConversations({ ownerConversationId: chat, order: "descending" }, 20, designs), context);
		for (const { id: conversationId } of page.items) {
			// Ids ascend over all conversations.
			if (Number(conversationId) > Number(answer)) continue;
			if (await search(conversationId)) return found;
		}
		designs = page.next;
	} while (designs);
	return found;
}

/** A screenshot the CAD program also kept in a file. Its answer has the picture, and the path in JSON. */
function keptPicture({ id, model }: EntryRecord): { path: string; url: string } | undefined {
	const message = model?.[0];
	if (message?.role !== "toolResult" || message.toolName !== "screenshot" || message.isError) return undefined;
	const index = message.content.findIndex(({ type }) => type === "image");
	if (index < 0) return undefined;
	for (const part of message.content) {
		if (part.type !== "text") continue;
		try {
			const { path } = JSON.parse(part.text) as { path?: unknown };
			if (typeof path === "string") return { path, url: `api/images/${id}/${index}` };
		} catch {
			// A note about the picture, such as that it was made smaller.
		}
	}
	return undefined;
}
