// What is known of the races between models, and who runs in one. What starts and ends them is in race.ts.
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, type DocumentReader, type Tx } from "@earendil-works/pi-durable";
import type { Race, Racer } from "./api.ts";
import { ChatsDoc } from "./chats.ts";
import { Refused } from "./portable.ts";

/** Each race by the call that offered it. Its models each work in a hidden chat of their own, `Racer.chat`. */
export const RacesDoc = defineDoc<{ races: Record<string, Race> }>({
	kind: "studio.races",
	version: 1,
	scope: "session",
	initial: () => ({ races: {} }),
	checkpointWhen: () => false,
});

type Found = { race: Race; racer: Racer };
const find = (races: Record<string, Race>, chat: string): Found | undefined => {
	for (const race of Object.values(races)) {
		const racer = race.racers.find((one) => one.chat === chat);
		if (racer) return { race, racer };
	}
	return undefined;
};

/** The racer that works in this conversation. Nothing in a chat of the person's own. */
export async function racerIn(read: Pick<DocumentReader, "snapshot">, chat: ConversationId, context: Context): Promise<Found | undefined> {
	return find(((await read.snapshot(RacesDoc, context))?.races ?? {}) as Record<string, Race>, String(chat));
}

/** The chat this one works for: of a racer the chat its race is in, else itself. */
export async function homeOf(read: Pick<DocumentReader, "snapshot">, chat: ConversationId, context: Context): Promise<string> {
	return (await read.snapshot(ChatsDoc, context))?.chats[String(chat)]?.race ?? String(chat);
}

/** A racer makes its own design, so that none writes over another's or over one the person has. */
export function checkOwn({ racer }: Found, design: string | undefined): void {
	if (design !== undefined && design !== racer.saved?.design)
		throw new Refused("In a race you save a design of your own. Save it as a new one: leave design_id out, or pass new_design to designs.save.");
}

export async function keepSaved(tx: Tx, chat: ConversationId, saved: NonNullable<Racer["saved"]>): Promise<void> {
	const found = find((await tx.doc(RacesDoc)).races as Record<string, Race>, String(chat));
	if (found) found.racer.saved = saved;
}
