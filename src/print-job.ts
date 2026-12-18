import { createHash } from "node:crypto";
import { bool, num, obj, opt } from "@earendil-works/pi-schema";
import { type Context } from "@earendil-works/chord/context";
import { defineDoc, defineSignal, defineTask, defineTool, type SubmissionDraft, type TaskRuntime } from "@earendil-works/pi-durable";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./auth.ts";
import type { Print } from "./api.ts";
import { api, BambuddyError, type BambuddyUser, getAccess, type PrinterStatus, type QueueItem, useAccess, type Access } from "./bambuddy.ts";
import { ChatsDoc } from "./chats.ts";

export const ACCESS_FILE = join(DATA_DIR, "bambuddy.json");
type Settings = Access & { approverKey: string };

function readSettings(): Settings {
	let saved: Partial<Settings> = {};
	try {
		saved = JSON.parse(readFileSync(ACCESS_FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${ACCESS_FILE} can't be read. Run npm run connect -- <email> bambuddy again.`);
	}
	return {
		url: (process.env.BAMBUDDY_URL || saved.url || "http://127.0.0.1:8000").replace(/\/+$/, ""),
		key: process.env.BAMBUDDY_KEY || saved.key || "",
		approverKey: process.env.BAMBUDDY_APPROVER_KEY || saved.approverKey || "",
	};
}

let approverKey = "";
/** Reload both keys from the same file revision, keeping the approval key here. */
export function usePrinterSettings({ url, key, approverKey: next } = readSettings()): boolean {
	const changed = useAccess({ url, key }) || next !== approverKey;
	approverKey = next;
	return changed;
}
usePrinterSettings();

/** What is wrong with the approval key, as far as that shows without Bambuddy. */
export const approverProblem = () => (!approverKey ? "missing" : approverKey === getAccess().key ? "same" : undefined);
/** Whether Bambuddy is set up. With one key for both, the agent could start prints, so that counts as not. */
export const hasBambuddy = () => getAccess().key !== "" && approverProblem() === undefined;

const MINUTE = 60_000;
export const POLL = Number(process.env.POLL_MS ?? 30_000);
/** An approval says the plate is clear now, so a print that has not started by then is held again. */
export const APPROVAL_VALID = Number(process.env.APPROVAL_VALID_MS ?? 10 * MINUTE);
const BUSY = new Set(["RUNNING", "PAUSE", "PREPARE", "SLICING"]);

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

/** An input from the system rather than the person. The UI shows it as an event. */
export function event(text: string, requestId: string, job?: string): SubmissionDraft {
	return {
		type: "input",
		requestId,
		onAbort: "keep",
		content: `[Studio event] ${text}`,
		entry: { kind: "studio.event", data: job ? { text, job } : { text } },
	};
}

// Queue and printer IDs are local to one Bambuddy. Don't persist the address in the conversation.
const serverId = () => createHash("sha256").update(getAccess().url).digest("hex");
export const archiveKey = (archive: number, server = serverId()) => createHash("sha256").update(`${server}:${archive}`).digest("hex");
type Input = { server: string; queueItemId: number; printerId: number; approves: string; name: string; ignoresFilamentCheck: boolean };
type Watching = { phase: "watch"; approvedAt: number; pauses: number; paused: boolean };
type State = { phase: "ask" } | { phase: "start" } | Watching;
type Runtime = TaskRuntime<Input, State, null, object>;

/** What the person sees on the card. A job that no longer matches needs a new approval. */
function approves(item: QueueItem): string {
	const { printer_id, target_model, library_file_id, archive_id, plate_id, ams_mapping, filament_overrides, scheduled_time } = item;
	return JSON.stringify([
		item.created_at,
		item.skip_filament_check,
		printer_id,
		target_model,
		library_file_id,
		archive_id,
		plate_id,
		ams_mapping,
		filament_overrides,
		scheduled_time,
	]);
}

function changedServer(runtime: Runtime, context: Context) {
	return finish(runtime, "Connection changed", "The Bambuddy connection changed. Check the original queue before requesting a new approval.", context);
}

async function confirmPlateIsClear(printerId: number, signal: AbortSignal): Promise<void> {
	try {
		await api(`/printers/${printerId}/clear-plate`, { method: "POST", key: approverKey, signal });
	} catch (error) {
		// 400: Bambuddy was not waiting for the plate.
		if (!(error instanceof BambuddyError && error.status === 400)) throw error;
	}
}

/** Reads who the approval key belongs to, for checking the setup. Changes nothing. */
export const approver = (signal: AbortSignal) => api<BambuddyUser>("/auth/me", { key: approverKey, signal });

const getItem = (id: number, signal?: AbortSignal) => api<QueueItem>(`/queue/${id}`, { key: approverKey, signal });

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
	state?: QueueItem["status"] | "unknown",
	archive?: string,
): Promise<void> {
	const conversation = (await runtime.conversation(runtime.conversationId, context))!;
	await runtime.commit(async (tx) => {
		const doc = await tx.doc(PrintsDoc);
		const job = String(runtime.taskId);
		const print = doc.prints[job]!;
		Object.assign(print, { status: "done", note });
		if (state === "completed" || state === "failed") print.finished = { state, at: new Date(runtime.now()).toISOString(), ...(archive && { archive }) };
		if (!(await tx.doc(ChatsDoc)).chats[String(runtime.conversationId)]?.external) {
			await conversation.admit(tx, event(message, `print-${job}-end`, print.finished ? job : undefined));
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
 * One queued Bambuddy job, from approval to the end of the print.
 *
 * Every phase may run again after a crash. Starting is safe to repeat because it names one queue item: Bambuddy
 * prints an item once, and this reads the item first and only releases one that is still held.
 */
export const PrintJob = defineTask<Input, State, null>({
	name: "studio.print-job",
	version: 1,
	initial: () => ({ phase: "ask" }),
	phases: {
		ask: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "sleeping", signals: [Decision.key(DECISION_KEY)], checkpoint: { phase: "start" } }), context),

		start: async (task, runtime, context) => {
			const { queueItemId, printerId, name, ignoresFilamentCheck } = task.input;
			const decision = await runtime.readSignal(Decision, DECISION_KEY, context);
			if (decision?.kind !== "value" || !decision.value.allow) {
				return finish(runtime, "Declined", `The user declined to print ${name} (queue item ${queueItemId}). It is still queued and will not start.`, context);
			}
			if (serverId() !== task.input.server) return changedServer(runtime, context);
			await update(runtime, { status: "starting", note: "Starting" }, context);
			try {
				const item = await getItem(queueItemId, runtime.signal);
				if (item.status === "pending" && item.manual_start) {
					if (approves(item) !== task.input.approves) {
						return finish(
							runtime,
							"Changed after approval",
							`Queue item ${queueItemId} was changed after the user saw it, so it was not started. Ask for approval again.`,
							context,
						);
					}
					if (runtime.now() > decision.value.at + APPROVAL_VALID) {
						return finish(
							runtime,
							"Approval expired",
							`${name} could not be started in time after the approval, so it was not started. Ask for approval again.`,
							context,
						);
					}
					const printer = await api<PrinterStatus>(`/printers/${printerId}/status`, { signal: runtime.signal });
					if (printer.state !== null && BUSY.has(printer.state)) {
						return finish(
							runtime,
							"Printer is busy",
							`${name} was not started because the printer is busy with another print. Ask for approval again once that print is done.`,
							context,
						);
					}
					if (serverId() !== task.input.server) return changedServer(runtime, context);
					await confirmPlateIsClear(printerId, runtime.signal);
					if (serverId() !== task.input.server) return changedServer(runtime, context);
					const query = ignoresFilamentCheck ? "?skip_filament_check=true" : "";
					await api(`/queue/${queueItemId}/start${query}`, { method: "POST", key: approverKey, signal: runtime.signal });
				}
			} catch (error) {
				if (error instanceof BambuddyError && error.status < 500) {
					return finish(
						runtime,
						"Not started",
						`Bambuddy refused to start ${name} (queue item ${queueItemId}): ${error.message}. Explain it to the user, fix it, then ask for approval again.`,
						context,
					);
				}
				if (runtime.signal.aborted) throw error;
				// Bambuddy is unreachable. This phase runs again; the approval's expiry ends it.
				await update(runtime, { note: "Waiting for Bambuddy" }, context);
				return runtime.sleepUntil(runtime.now() + POLL, { phase: "start" }, context);
			}
			await runtime.commit(() => ({ status: "running", checkpoint: { phase: "watch", approvedAt: decision.value.at, pauses: 0, paused: false } }), context);
		},

		watch: async (task, runtime, context) => {
			const { queueItemId, name } = task.input;
			if (task.input.server && serverId() !== task.input.server) return changedServer(runtime, context);
			let next = task.state.checkpoint;
			const again = () => runtime.sleepUntil(runtime.now() + POLL, next, context);
			let item: QueueItem;
			let printer: PrinterStatus | undefined;
			try {
				item = await getItem(queueItemId, runtime.signal);
				if (item.status === "printing" && item.printer_id !== null) {
					printer = await api<PrinterStatus>(`/printers/${item.printer_id}/status`, { signal: runtime.signal });
				}
			} catch (error) {
				if (error instanceof BambuddyError && error.status === 404) {
					return finish(runtime, "Removed", `Queue item ${queueItemId} (${name}) was removed from Bambuddy.`, context);
				}
				if (runtime.signal.aborted) throw error;
				return again();
			}

			if (item.status === "printing") {
				await update(
					runtime,
					{
						status: "printing",
						progress: printer?.progress ?? null,
						note: printer?.remaining_time ? `${printer.remaining_time} min left` : "Printing",
					},
					context,
				);
				if (printer?.state === "PAUSE" && !next.paused) {
					next = { ...next, paused: true, pauses: next.pauses + 1 };
					await tell(runtime, `${name} is paused on the printer. Find out why and tell the user.`, `print-${runtime.taskId}-pause-${next.pauses}`, context);
				} else if (printer?.state === "RUNNING") {
					next = { ...next, paused: false };
				}
				return again();
			}
			if (item.status === "pending") {
				if (item.manual_start) {
					return finish(
						runtime,
						"Held",
						`${name} (queue item ${queueItemId}) did not start and is held: ${item.waiting_reason ?? "no reason given"}. Once that is fixed, ask for approval again.`,
						context,
					);
				}
				await update(runtime, { status: "waiting", note: item.waiting_reason ?? "Sending to the printer" }, context);
				if (runtime.now() > next.approvedAt + APPROVAL_VALID) {
					try {
						if (task.input.server && serverId() !== task.input.server) return changedServer(runtime, context);
						await api(`/queue/${queueItemId}`, { method: "PATCH", body: { manual_start: true }, key: approverKey, signal: runtime.signal });
					} catch (error) {
						// Refused: the job is on its way to the printer. Otherwise Bambuddy is unreachable. Look again either way.
						if (!(error instanceof BambuddyError) && runtime.signal.aborted) throw error;
					}
				}
				return again();
			}
			const result = { completed: "finished printing", failed: "failed", skipped: "was skipped", cancelled: "was cancelled" }[item.status];
			return finish(
				runtime,
				result[0]!.toUpperCase() + result.slice(1),
				`${name} ${result}${item.error_message ? `: ${item.error_message}` : ""}. Tell the user${item.status === "completed" ? ", with a camera snapshot if you can" : ""}.`,
				context,
				item.status,
				item.archive_id && item.library_file_id ? archiveKey(item.archive_id, task.input.server) : undefined,
			);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(async (tx) => {
			const doc = await tx.doc(PrintsDoc);
			Object.assign(doc.prints[String(runtime.taskId)]!, { status: "done", note: "Stopped watching" });
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});

const requestPrintParameters = obj({
	queue_item_id: num(),
	ignore_filament_check: opt(bool({ description: "Start even if Bambuddy sees missing or too little filament. Only when the user said so." })),
});

export const requestPrint = defineTool({
	name: "request_print",
	description:
		"Show the user an approval card for a job already in the queue (see add_to_queue). The print starts only when they approve it. Returns at once; you are told when the job is declined, finishes, fails or gets stuck. Don't wait or poll.",
	parameters: requestPrintParameters,
	replay: "safe",
	execute: async ({ queue_item_id: queueItemId, ignore_filament_check: ignoresFilamentCheck = false }, tool, context) => {
		const say = (text: string, isError = false) => ({ output: [{ type: "text" as const, text }], isError });
		const server = serverId();
		const item = await api<QueueItem>(`/queue/${queueItemId}`);
		if (item.status !== "pending") return say(`Queue item ${queueItemId} is already ${item.status}.`, true);
		if (!item.manual_start) return say(`Queue item ${queueItemId} is already released and starts when its printer is free.`, true);
		const printerId = item.printer_id;
		if (printerId === null) return say("Queue it for one printer (printer_id), not for a printer model.", true);
		if (item.scheduled_time !== null) return say("An approval starts the print now. Queue it without scheduled_time.", true);
		const name = item.library_file_name ?? item.archive_name ?? `Queue item ${queueItemId}`;
		const print: Print = {
			chat: String(tool.conversationId),
			queueItemId,
			facts: {
				file: name,
				printer: item.printer_name ?? `Printer ${printerId}`,
				minutes: item.print_time_seconds ? Math.round(item.print_time_seconds / 60) : null,
				grams: item.filament_used_grams ?? null,
				filament: item.filament_type ?? "Unknown",
				layer: item.layer_height ? `${item.layer_height} mm` : "Unknown",
				plate: item.bed_type ?? "Unknown",
				ignoresFilamentCheck: ignoresFilamentCheck || item.skip_filament_check,
			},
			status: "awaiting_approval",
			note: "Waiting for your approval",
			progress: null,
		};
		const asked = await tool.commit(async (tx) => {
			const doc = await tx.doc(PrintsDoc);
			const open = Object.values(doc.prints).find((other) => other.queueItemId === queueItemId && other.status !== "done");
			if (open) return open.chat === print.chat ? "here" : `in the chat ${JSON.stringify((await tx.doc(ChatsDoc)).chats[open.chat]?.title)}`;
			const id = await tx.createTask(
				PrintJob,
				{ server, queueItemId, printerId, approves: approves(item), name, ignoresFilamentCheck },
				{ ownership: { kind: "conversation" }, conversationId: tool.conversationId, background: true },
			);
			const owner = (await tx.doc(ChatsDoc)).chats[print.chat];
			doc.prints[String(id)] = owner?.external ? { ...print, agent: owner.title, review: crypto.randomUUID() } : print;
			return undefined;
		}, context);
		return say(
			asked
				? `There is already an approval card or a running print for this queue item, ${asked}.`
				: "The approval card is showing. Nothing prints until the user approves.",
		);
	},
});
