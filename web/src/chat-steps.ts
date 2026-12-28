// The steps of a reply that the agent did more than once. The chat shows each once, and the past chats it read in one place.
import type { AssistantPart, ChatEntry } from "../../src/api.ts";

type Call = Extract<AssistantPart, { type: "call" }>;
type Result = Extract<ChatEntry, { type: "result" }>;
export type PastChat = { id: string; title: string };

function pastChat({ text }: Result): PastChat | undefined {
	try {
		const { thread_id: id, title } = JSON.parse(text) as Record<string, unknown>;
		return typeof id === "string" && typeof title === "string" ? { id, title } : undefined;
	} catch {
		return undefined;
	}
}

/** What a step was done on, and what its line or card says of it, if that is news. Undefined for a step that always shows. */
function shownBy({ id: call, name, args }: Call, { visual, text }: Result): { of: string; says?: string } | undefined {
	if (visual?.kind === "project") {
		const { id, part, assembly } = visual;
		return { of: JSON.stringify([id, part?.id, assembly?.pin]), says: JSON.stringify([visual.name, part, assembly]) };
	}
	if (visual) return { of: JSON.stringify(visual), says: "" };
	if (name === "note_project" || name === "remember_preference")
		return { of: JSON.stringify([name, args]), ...(!/^(Already noted|Preference already saved)/.test(text) && { says: call }) };
	return undefined;
}

/** `own` is the open chat, which isn't a past one. */
export function repeatedSteps(entries: readonly ChatEntry[], own: string | null) {
	/** The past chats that a reply read, by the entry of the first read. */
	const chats = new Map<string, PastChat[]>();
	/** The calls that show nothing of their own, by entry. */
	const taken = new Map<string, string[]>();
	const calls = new Map<string, { call: Call; entry: string }>();
	let read: PastChat[] | undefined;
	let shown = new Map<string, string>();
	for (const entry of entries) {
		if (entry.type === "assistant") {
			for (const part of entry.parts) if (part.type === "call") calls.set(part.id, { call: part, entry: entry.id });
			continue;
		}
		if (entry.type !== "result") {
			read = undefined;
			shown = new Map();
			continue;
		}
		const made = calls.get(entry.callId);
		// What failed, and what came with pictures of its own, always shows.
		if (!made || entry.isError || entry.pictures.length) continue;
		const { call, entry: at } = made;
		const take = () => void taken.set(at, [...(taken.get(at) ?? []), call.id]);
		if (call.name === "read_thread") {
			const past = pastChat(entry);
			if (!past || past.id === own) continue;
			take();
			if (!read) chats.set(at, (read = []));
			if (!read.some(({ id }) => id === past.id)) read.push(past);
			continue;
		}
		const step = shownBy(call, entry);
		if (!step) continue;
		// Compared with the last time only: a check that passes, fails and passes again says three things.
		const last = shown.get(step.of);
		if (last !== undefined && last === (step.says ?? last)) take();
		else shown.set(step.of, step.says ?? "");
	}
	return { chats, taken };
}
