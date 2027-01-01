// How the agent comes back to a chat by itself: it sets a wake-up with a note, its turn ends, and when the time comes the
// chat gets an event with that note and what the printers report then. What it does about it is up to the agent and its
// other tools. Nothing here reaches a printer.
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { defineTask, defineTool } from "@earendil-works/pi-durable";
import { ChatsDoc } from "./chats.ts";
import { clockIn, minutesUntil, zoneName } from "./clock.ts";
import { printerNow } from "./lan-tools.ts";
import { text } from "./mcp.ts";
import { notify } from "./notices.ts";
import { event } from "./print-job.ts";
import { ownPrinters } from "./printers.ts";

const MINUTE = Number(process.env.SLEEP_MINUTE_MS ?? 60_000);
const LONGEST = 7 * 24 * 60;

type Input = { note: string; until: number; setAt: number };
type State = { phase: "wait" } | { phase: "wake" };

/**
 * One wake-up. A chat has one at a time, named in its record: one that finds another there, or none, was replaced or
 * cancelled, and ends without a word.
 */
export const Sleep = defineTask<Input, State, null>({
	name: "studio.sleep",
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: (task, runtime, context) => runtime.sleepUntil(task.input.until, { phase: "wake" }, context),
		wake: async (task, runtime, context) => {
			const { note, until, setAt } = task.input;
			const conversation = (await runtime.conversation(runtime.conversationId, context))!;
			await runtime.commit(async (tx) => {
				const chat = (await tx.doc(ChatsDoc)).chats[String(runtime.conversationId)];
				if (chat?.sleep?.task === String(runtime.taskId)) {
					delete chat.sleep;
					const late = Math.round((runtime.now() - until) / MINUTE);
					const printers = ownPrinters().map(printerNow);
					const told = [
						`You set a wake-up ${Math.round((runtime.now() - setAt) / MINUTE)} min ago, and it is ${clockIn(0, chat.zone)} (${zoneName(chat.zone)}) now${late > 5 ? `, ${late} min later than you asked, since the studio wasn't running` : ""}. Your note: ${JSON.stringify(note)}`,
						printers.length ? `What the printers report now: ${JSON.stringify(printers)}` : "No printer is connected.",
						"No other wake-up waits. Set one if this goes on.",
					].join("\n");
					await conversation.admit(tx, event(told, `sleep-${runtime.taskId}`, { text: `Came back: ${note}`, wake: true }));
				}
				return { status: "terminal", outcome: { status: "completed", result: null } };
			}, context);
		},
	},
	abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export const sleep = defineTool({
	name: "sleep",
	description:
		"Come back to this chat later by yourself. After some minutes, or at a clock time, you are woken by a studio event with your note and what the printers report then. Returns at once: end your turn after it, and the user can go on chatting meanwhile. For anything that takes waiting, such as looking at a print now and then, checking the camera at a certain time, or reminding the user. A chat has one wake-up, so a new one replaces the one that waits; to go on watching, sleep again when you wake. Not for stopping a print at a layer: a planned pause is exact.",
	parameters: obj({
		minutes: opt(num({ minimum: 1, maximum: LONGEST, description: "Minutes from now" })),
		at: opt(str({ description: "Instead of minutes: the next time the user's clock shows this, HH:MM, such as 18:30" })),
		note: str({
			minLength: 1,
			maxLength: 400,
			description:
				"What to do when you wake, written to yourself in the user's language: what to look at, what they asked for, and when to stop coming back. You will have only this and the chat. The user reads it too.",
		}),
	}),
	replay: "safe",
	execute: async ({ minutes, at, note }, tool, context) => {
		if ((minutes === undefined) === (at === undefined)) return text("Give one of minutes or at.", true);
		const said = note.replace(/\s+/g, " ").trim();
		return tool.commit(async (tx) => {
			const chat = (await tx.doc(ChatsDoc)).chats[String(tool.conversationId)];
			if (!chat || chat.external) return text("Only a studio chat can be woken.", true);
			let wait: number;
			try {
				// A clock time is read to the nearest minute, so half a minute more lands in the minute the clock shows it.
				wait = minutes ?? minutesUntil(at!, chat.zone) + 0.5;
			} catch (error) {
				return text((error as Error).message, true);
			}
			const until = tool.now() + wait * MINUTE;
			const replaced = chat.sleep?.note;
			const task = await tx.createTask(
				Sleep,
				{ note: said, until, setAt: tool.now() },
				{ ownership: { kind: "conversation" }, conversationId: tool.conversationId, background: true },
			);
			chat.sleep = { task: String(task), until, note: said };
			return text({
				wakes_at: clockIn(wait, chat.zone),
				time_zone: zoneName(chat.zone),
				in_minutes: Math.round(wait),
				at: new Date(until).toISOString(),
				note: said,
				...(replaced ? { replaced_wake_up: replaced } : {}),
			});
		}, context);
	},
});

export const cancelSleep = defineTool({
	name: "cancel_sleep",
	description: "Cancel this chat's wake-up that waits, for example when the user says to stop watching.",
	parameters: obj({}),
	replay: "safe",
	execute: (_args, tool, context) =>
		tool.commit(async (tx) => {
			const chat = (await tx.doc(ChatsDoc)).chats[String(tool.conversationId)];
			if (!chat?.sleep) return text("No wake-up waits in this chat.", true);
			delete chat.sleep;
			return text("Cancelled. Nothing wakes you in this chat now.");
		}, context),
});

export const notifyUser = defineTool({
	name: "notify_user",
	description:
		"Send a notification to the user's devices that have notifications on. It opens this chat. Only for something they should hear of while they are away, after a wake-up or a studio event: never in answer to a message they just wrote, since the studio tells them of that answer itself. Say the rest in your answer.",
	parameters: obj({
		title: str({ minLength: 1, maxLength: 60, description: "What happened, in a few words, in the user's language" }),
		body: str({ minLength: 1, maxLength: 160, description: "What you saw and what they should do, in a sentence" }),
		urgent: opt(bool({ description: "True when waiting makes it worse, such as a print that seems to fail" })),
	}),
	execute: async ({ title, body, urgent }, tool) => {
		const chat = String(tool.conversationId);
		const reached = await notify({ title, body, url: `/chats/${chat}`, tag: `chat-${chat}`, ...(urgent && { urgent }) });
		return text(reached ? `Sent to ${reached} of their devices.` : "No phone or browser has notifications on, so only the Mac app shows it, if it runs.");
	},
});
