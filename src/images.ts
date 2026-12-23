import { readFile } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
	CompactionEntry,
	type ConversationId,
	type Cursor,
	defineExtension,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	hook,
	type HookApi,
	ResetEntry,
} from "@earendil-works/pi-durable";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import { COMPILED } from "./runtime.ts";

// A compiled studio can't look in node_modules. The compile script packs this file next to the code instead.
const wasm = new URL(COMPILED ? "./pi-images.wasm" : import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"), import.meta.url);

export const images = createPiImages(await WebAssembly.compile(await readFile(wasm)));
export const fitImages = createFitImagesExtension(images);

/** How many pictures from before a summary go along. */
const KEPT = 10;
type Content = (TextContent | ImageContent)[];
/** By chat: the summary its requests begin with, the pictures from before it, and the newest entry looked at. */
const kept = new Map<ConversationId, { seen: EntryId; summary?: string; pictures: Content }>();

async function* newestFirst(api: HookApi, range: { minEntryId?: EntryId; maxEntryId?: EntryId }, context: Context): AsyncGenerator<EntryRecord> {
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries(range, 50, cursor, context);
		yield* page.items;
		cursor = page.next;
	} while (cursor);
}

const partsOf = (entry: EntryRecord): Content => {
	const content = entry.model?.[0]?.content;
	return Array.isArray(content) ? content.filter((part): part is TextContent | ImageContent => part.type === "text" || part.type === "image") : [];
};
const wordsOf = (parts: Content) => parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(" ");

/** The newest pictures of the person before `end`, oldest first, each message's under what it said. */
async function picturesBefore(end: EntryId, api: HookApi, context: Context): Promise<Content> {
	const found: Content[] = [];
	let count = 0;
	for await (const entry of newestFirst(api, { maxEntryId: end }, context)) {
		if (ResetEntry.is(entry) || count >= KEPT) break;
		const message = entry.model?.[0];
		const isTheirs = entry.kind === "studio.message" || (message?.role === "toolResult" && message.toolName === "ask_markup");
		if (entry.id === end || !isTheirs) continue;
		const parts = partsOf(entry);
		const pictures = parts.filter(({ type }) => type === "image").slice(0, KEPT - count);
		if (!pictures.length) continue;
		count += pictures.length;
		found.unshift([{ type: "text", text: `With: ${JSON.stringify(wordsOf(parts).slice(0, 400))}` }, ...pictures]);
	}
	return found.length ? [{ type: "text", text: "The pictures the user sent before this summary, oldest first:" }, ...found.flat()] : [];
}

/** A summary of a long chat is text only. This brings back the photos and drawings of the person that it replaced. */
export const keepPictures = defineExtension({
	name: "keep-pictures",
	hooks: [
		hook(GenerationTask, {
			beforeRequest: async ({ messages }, api, context) => {
				const before = kept.get(api.conversationId);
				let seen = before?.seen;
				let now = { ...before, pictures: before?.pictures ?? [] };
				for await (const entry of newestFirst(api, before ? { minEntryId: (before.seen + 1) as EntryId } : {}, context)) {
					if (seen === before?.seen) seen = entry.id;
					if (ResetEntry.is(entry)) now = { pictures: [] };
					else if (CompactionEntry.is(entry) && typeof entry.head === "number")
						now = { summary: wordsOf(partsOf(entry)), pictures: await picturesBefore(entry.head, api, context) };
					else continue;
					break;
				}
				if (seen !== undefined) kept.set(api.conversationId, { ...now, seen });
				if (!now.pictures.length) return undefined;
				return {
					messages: messages.map((message) => {
						if (message.role !== "user" || typeof message.content === "string" || wordsOf(message.content) !== now.summary) return message;
						return { ...message, content: [...message.content, ...now.pictures] };
					}),
				};
			},
		}),
	],
});
