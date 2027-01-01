// What every print shares: the person's decision on its card, the cards themselves, and the events that tell its chat.
import { bool, num, obj } from "@earendil-works/pi-schema";
import { type Context } from "@earendil-works/chord/context";
import { defineDoc, defineSignal, defineTask, type SubmissionDraft, type TaskRuntime, type Tx } from "@earendil-works/pi-durable";
import type { Print, PrintCode } from "./api.ts";
import { ChatsDoc } from "./chats.ts";
import { Refused } from "./portable.ts";

const MINUTE = 60_000;
export const POLL = Number(process.env.POLL_MS ?? 30_000);
/** An approval says the plate is clear now, so a print that has not started by then is held again. */
export const APPROVAL_VALID = Number(process.env.APPROVAL_VALID_MS ?? 10 * MINUTE);

export const Decision = defineSignal({ name: "print.decision", version: 1, schema: obj({ allow: bool(), at: num() }) });
export const DECISION_KEY = "decision";

/** Print jobs by task id, from all chats, since they share the printers. */
export const PrintsDoc = defineDoc<{ prints: Record<string, Print> }>({
	kind: "studio.print-jobs",
	version: 1,
	scope: "session",
	initial: () => ({ prints: {} }),
	checkpointWhen: () => false,
});

/** Concurrent requests open the same card, which the original chat can still decide. */
export async function reviewPath(tx: Tx, id: number) {
	const { prints } = await tx.doc(PrintsDoc);
	const card = Object.values(prints).find((p) => p.queueItemId === id && p.status === "awaiting_approval");
	if (!card) throw new Refused("This print is no longer waiting for approval.");
	return "/prints/" + (card.review ??= crypto.randomUUID());
}

/**
 * An input from the system rather than the person. The UI shows it as an event: with the same text, unless `shown` has a
 * shorter one for the person, and with what else `shown` says of it.
 */
export function event(text: string, requestId: string, shown: { job?: string; text?: string; wake?: true; race?: true } = {}): SubmissionDraft {
	return {
		type: "input",
		requestId,
		onAbort: "keep",
		content: `[Studio event] ${text}`,
		entry: { kind: "studio.event", data: { text, ...shown } },
	};
}

export async function update<Input, State>(runtime: TaskRuntime<Input, State, null, object>, change: Partial<Print>, context: Context): Promise<void> {
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(PrintsDoc);
		Object.assign(doc.prints[String(runtime.taskId)]!, change);
		return undefined;
	}, context);
}

/** Ends the job and tells the agent, in one commit. */
export async function finish<Input, State>(
	runtime: TaskRuntime<Input, State, null, object>,
	note: string,
	message: string,
	context: Context,
	state?: "completed" | "failed" | "cancelled" | "unknown",
	code?: PrintCode,
	/** What the person sees of `message`, next to the design's name. */
	shown: string | undefined = code && "Check the printer.",
): Promise<void> {
	const conversation = (await runtime.conversation(runtime.conversationId, context))!;
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(PrintsDoc);
		const job = String(runtime.taskId);
		const print = doc.prints[job]!;
		Object.assign(print, { status: "done", note, ...(code && { code }) });
		if (state === "completed" || state === "failed") print.finished = { state, at: new Date(runtime.now()).toISOString() };
		if (!(await tx.doc(ChatsDoc)).chats[String(runtime.conversationId)]?.external) {
			await conversation.admit(tx, event(message, `print-${job}-end`, { job, ...(shown && { text: shown }) }));
		}
		return { status: "terminal", outcome: { status: "completed", result: null } };
	}, context);
}

export async function tell<Input, State>(
	runtime: TaskRuntime<Input, State, null, object>,
	message: string,
	requestId: string,
	context: Context,
): Promise<void> {
	if ((await runtime.snapshot(ChatsDoc, context))?.chats[String(runtime.conversationId)]?.external) return;
	await (await runtime.conversation(runtime.conversationId, context))!.submit(event(message, requestId), context);
}

/**
 * A print through Bambuddy, which the studio no longer supports, from before. It is kept only so that one still open
 * after the upgrade ends with a word to its chat. It never reaches Bambuddy or a printer.
 */
const retired = (name: string, runtime: TaskRuntime<{ name: string }, unknown, null, object>, context: Context) =>
	finish(
		runtime,
		"Bambuddy is no longer supported",
		`${name} was queued in Bambuddy, which Brozzle no longer supports, so it isn't followed or started from here. Tell the user to check it in Bambuddy, and that the printer can be connected to Brozzle directly in Settings → Printer.`,
		context,
	);
export const PrintJob = defineTask<{ name: string }, { phase: "ask" } | { phase: "start" } | { phase: "watch" }, null>({
	name: "studio.print-job",
	version: 1,
	initial: () => ({ phase: "ask" }),
	phases: {
		ask: (task, runtime, context) => retired(task.input.name, runtime, context),
		start: (task, runtime, context) => retired(task.input.name, runtime, context),
		watch: (task, runtime, context) => retired(task.input.name, runtime, context),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(async (tx) => {
			const doc = await tx.doc(PrintsDoc);
			Object.assign(doc.prints[String(runtime.taskId)]!, { status: "done", note: "Stopped watching" });
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});
