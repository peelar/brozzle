import type { Context } from "@earendil-works/chord/context";
import type { ImageContent } from "@earendil-works/pi-ai";
import { type ConversationId, type Cursor, defineTool, type EntryId, type EntryRecord, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import type { FitTest, Print, Slice } from "./api.ts";
import type { SaveDetails } from "./draft.ts";
import { findFit } from "./fit.ts";
import { text } from "./mcp.ts";
import { savedBy } from "./modeling.ts";
import { recallChats } from "./memories.ts";
import { printRecord } from "./outcomes.ts";
import { PrintsDoc } from "./print-job.ts";
import { programCards } from "./program.ts";
import { getSlices } from "./slices.ts";

type Passage = {
	entry_id: string;
	at?: string;
	role: string;
	text: string;
	files?: string[];
	pictures?: ImageContent[];
	saved?: SaveDetails;
	fit?: FitTest;
	print?: ReturnType<typeof printRecord>;
	slice?: Pick<Slice, "file" | "profile" | "filament" | "mode" | "minutes" | "grams">;
};

function stripResult({ widths, result, sample }: FitTest) {
	if (!result) return `no result recorded for ${widths.join(", ")} mm`;
	const { choice } = result;
	if (choice === "A" || choice === "B" || choice === "C") return `${choice} fit at ${widths["ABC".indexOf(choice)]} mm, saved as v${result.version}`;
	const misses = {
		narrow: sample ? "all too tight" : "all too narrow",
		wide: sample ? "all too loose" : "all too wide",
		short: "too short",
		other: "other problem",
	};
	return `${misses[choice]} (${widths.join(", ")} mm)`;
}

// Only the visible conversation. In particular, don't search model-only upload paths, reasoning,
// provider errors, or old retrieval results (which would bring back forgotten outcomes).
async function passage(
	entry: EntryRecord,
	prints: Readonly<Record<string, Print>>,
	card?: ReturnType<typeof programCards>[number],
): Promise<Passage | undefined> {
	const message = entry.model?.[0];
	const content = Array.isArray(message?.content) ? message.content : [];
	const pictures = content.filter((part) => part.type === "image");
	const words = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	const base = { entry_id: String(entry.id), at: message && new Date(message.timestamp).toISOString() };
	if (entry.kind === "studio.message") {
		const { text, files } = entry.data as { text: string; files: string[] };
		return { ...base, role: "user", text, files, pictures };
	}
	if (entry.kind === "studio.event") {
		const { text, job } = entry.data as { text: string; job?: string };
		const print = job && prints[job]?.finished && prints[job].chat === String(entry.conversationId) ? printRecord(job, prints[job]) : undefined;
		return { ...base, role: "studio", text, print };
	}
	if (entry.kind === "pi.reset") return { ...base, role: "studio", text: "New topic" };
	if (message?.role === "assistant" && words) return { ...base, role: "assistant", text: words };
	if (message?.role !== "toolResult" || (message.isError && !card)) return;
	if (["ask_dimensions", "ask_choice", "ask_markup"].includes(message.toolName)) return { ...base, role: message.toolName, text: words, pictures };
	if (message.toolName === "save_version" || message.toolName === "design") {
		const saved = savedBy(message);
		if (saved) return { ...base, role: "design", text: `${saved.design} v${saved.version}`, saved, pictures };
	}
	if (card?.visual?.kind === "fit") {
		// The person answers on the card, often long after the tool returned the unanswered strip.
		const visual = card.visual;
		const fit = await findFit(visual.id);
		if (!fit || fit.design !== visual.design || fit.version !== visual.version) return;
		return {
			...base,
			role: "fit",
			text: `Fit test ${fit.sample ? "samples" : "strip"} for ${fit.design} v${fit.version}, ${fit.label ? `${fit.label} (${fit.parameter})` : fit.parameter}: ${stripResult(fit)}`,
			fit,
		};
	}
	if (card?.name === "slice_model") {
		const slice = getSlices().find((s) => s.id === card.id && s.chat === String(entry.conversationId));
		const result = { ...base, role: "slice", text: card.text };
		if (!slice) return result;
		const { file, profile, filament, mode, minutes, grams } = slice;
		return { ...result, slice: { file, profile, filament, mode, minutes, grams } };
	}
}

async function* passages(tool: ToolExecutionApi, context: Context, thread: string, prints: Readonly<Record<string, Print>>, start?: EntryId, forward = false) {
	const conversationId = Number(thread) as ConversationId;
	let cursor: Cursor | undefined;
	do {
		const page = await tool.commit(
			(tx) => tx.scanEntries(forward ? { conversationId, order: "ascending", minEntryId: start } : { conversationId, maxEntryId: start }, 24, cursor),
			context,
		);
		for (const entry of page.items) {
			const cards = programCards(entry);
			for (const card of cards.length ? cards : [undefined]) {
				const item = await passage(entry, prints, card);
				if (item) yield item;
			}
		}
		cursor = page.next;
	} while (cursor);
}

// Keep dimensions and hardware sizes intact: M3 isn't M30 and 0.3 isn't 0.35.
const tokens = (value: string): string[] =>
	value
		.toLowerCase()
		.replaceAll("’", "'")
		.match(/\d+(?:\.\d+)?|\p{L}+[\p{L}\d']*/gu) ?? [];
function matchTerms(value: string, groups: string[][]) {
	const words = new Set(tokens(value));
	return groups.findIndex((group) => group.every((word) => words.has(word)));
}

function searchable({ text, files, fit, print, slice }: Passage) {
	return [
		text,
		files?.join(" "),
		fit?.result?.printer,
		fit?.result?.material,
		print?.file,
		print?.printer,
		print?.material,
		print?.filament,
		print?.outcome?.result,
		print?.outcome?.note,
		slice?.file,
		slice?.filament,
	]
		.filter(Boolean)
		.join(" ");
}

const day = str({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Inclusive UTC date (YYYY-MM-DD) of last chat activity" });

export const searchThreads = defineTool({
	name: "search_threads",
	description:
		"Find earlier studio chats, including archived ones, by title, conversation, file name, fit test or print feedback. Returns the best passage per chat, up to 10 chats. Read the surrounding exchange with read_thread. Filters combine; omit query to browse.",
	parameters: obj({
		query: opt(str({ maxLength: 200, description: "Exact terms together in one passage, e.g. M3 0.35 mm" })),
		alternatives: opt(
			arr(str({ minLength: 1, maxLength: 200 }), {
				maxItems: 5,
				description:
					'For a concept, supply likely ways the user described it in their language, e.g. for insufficient clearance: ["lid won\'t close", "too tight", "doesn\'t fit"]. Each alternative can match on its own.',
			}),
		),
		design_id: opt(str({ description: "Exact design id from a save, fit test or verified print source" })),
		printer: opt(str({ description: "Printer name or profile in a print, fit result, slicing or user message" })),
		material: opt(str({ description: "Filament or material in a print, fit result, slicing or user message, e.g. PETG" })),
		since: opt(day),
		until: opt(day),
	}),
	replay: "safe",
	execute: async ({ query, alternatives = [], design_id, printer, material, since, until }, tool, context) => {
		const chats = await recallChats(tool, context);
		if (!chats) return text("Workshop recall is off.", true);
		const { prints } = (await tool.snapshot(PrintsDoc, context))!;
		const terms = [query ?? "", ...alternatives].map(tokens).filter((words) => words.length);
		const printers = printer && [tokens(printer)];
		const materials = material && [tokens(material)];
		const matches = [];
		for (const [thread_id, { title, at, archived }] of chats) {
			const date = new Date(at).toISOString().slice(0, 10);
			if (thread_id === String(tool.conversationId) || (since && date < since) || (until && date > until)) continue;
			const titleHit = matchTerms(title, terms) >= 0;
			let filterMatches = !design_id && !printer && !material;
			let best;
			for await (const item of passages(tool, context, thread_id, prints)) {
				const { print, slice, saved, fit } = item;
				const observation = item.role === "user" ? item.text : "";
				// Don't combine the material of one attempt with the printer or design of another.
				const matchesHere =
					(!design_id || (saved?.design ?? print?.source?.design ?? fit?.design) === design_id) &&
					(!printers || matchTerms(print?.printer ?? slice?.profile ?? fit?.result?.printer ?? observation, printers) >= 0) &&
					(!materials || matchTerms([print?.material, print?.filament, slice?.filament, fit?.result?.material, observation].join(" "), materials) >= 0);
				filterMatches ||= matchesHere;
				if ((!terms.length || print || slice || fit) && !matchesHere) continue;
				const body = searchable(item);
				const hit = matchTerms(body, terms);
				if (hit < 0 && terms.length && !titleHit) continue;
				// Newest first within each rank. Prefer literal hits, then paraphrases, then title alone.
				const score = (hit === 0 ? 4 : hit > 0 ? 2 : 0) + Number(item.role === "user" || !!print?.outcome || !!fit?.result);
				if (best && best.score >= score) continue;
				const start = Math.max(0, body.toLowerCase().indexOf(terms[hit]?.[0] ?? "") - 80);
				best = { score, entry_id: item.entry_id, role: item.role, snippet: body.slice(start, start + 320) };
				if (filterMatches && (score === 5 || !terms.length)) break;
			}
			if (!best || !filterMatches) continue;
			const { score, ...excerpt } = best;
			matches.push({ score: terms.length ? score : 0, at, thread: { thread_id, title, archived: !!archived, date, ...excerpt } });
		}
		matches.sort((a, b) => b.score - a.score || b.at - a.at);
		return text({ total: matches.length, threads: matches.slice(0, 10).map(({ thread }) => thread) });
	},
});

export const readThread = defineTool({
	name: "read_thread",
	description:
		"Read a studio chat around a search hit or its latest exchanges. To continue, pass older or newer back under the same name: the next page starts where that one ended, so read none twice. Includes saves, slices, print outcomes and current fit tests. A strip result confirms only the sample opening, not the whole part. Request a listed picture only when needed.",
	parameters: obj({
		thread_id: str({ pattern: "^[0-9]+$" }),
		entry_id: opt(str({ pattern: "^[0-9]+$", description: "Of a search hit, to read what is around it" })),
		older: opt(str({ pattern: "^[0-9]+$", description: "The older of a previous answer" })),
		newer: opt(str({ pattern: "^[0-9]+$", description: "The newer of a previous answer" })),
		picture: opt(int({ minimum: 1, description: "One-based picture number within entry_id" })),
	}),
	replay: "safe",
	execute: async ({ thread_id, entry_id, older: before, newer: after, picture }, tool, context) => {
		const chats = await recallChats(tool, context);
		if (!chats) return text("Workshop recall is off.", true);
		const info = chats.get(thread_id);
		const from = entry_id ?? before ?? after;
		if (!info || !Number.isSafeInteger(Number(from ?? 0))) return text("No such studio chat or entry.", true);
		const { prints } = (await tool.snapshot(PrintsDoc, context))!;
		const start = from ? (Number(from) as EntryId) : undefined;
		const isOnward = !entry_id && !before && !!after;
		const entries: Passage[] = [];
		let older, newer;
		// One entry can hold several passages. A page never ends inside one, so that the next can start at an entry.
		if (!isOnward)
			for await (const item of passages(tool, context, thread_id, prints, start)) {
				if (entries.length >= (entry_id ? 6 : 12) && item.entry_id !== entries[0]!.entry_id) {
					older = item.entry_id;
					break;
				}
				entries.unshift(item);
			}
		const anchor = entries.at(-1);
		if (from && !isOnward && anchor?.entry_id !== from) return text("No such entry in this chat.", true);
		if (picture) {
			const image = entry_id && anchor?.pictures?.[picture - 1];
			if (!image) return text("Choose a listed picture and its entry_id.", true);
			const result = text({ thread_id, title: info.title, entry_id, picture });
			result.output.push(image);
			return result;
		}
		if (entry_id || isOnward)
			for await (const item of passages(tool, context, thread_id, prints, start, true)) {
				if (item.entry_id === entry_id) continue;
				if (entries.length >= 12 && item.entry_id !== entries.at(-1)!.entry_id) {
					newer = item.entry_id;
					break;
				}
				entries.push(item);
			}
		if (isOnward && entries[0]?.entry_id !== after) return text("No such entry in this chat.", true);
		return text({
			thread_id,
			title: info.title,
			older,
			newer,
			entries: entries.map(({ pictures, text, ...item }) => ({
				...item,
				text: text.length > 1800 ? text.slice(0, 1800) + "… [cut]" : text,
				pictures: pictures?.length || undefined,
			})),
		});
	},
});
