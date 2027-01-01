// Prints on printers the studio works by itself, only for a job that a person approved on its card.
import { randomInt } from "node:crypto";
import { bool, num, obj, opt } from "@earendil-works/pi-schema";
import type { Context } from "@earendil-works/chord/context";
import { defineTask, defineTool } from "@earendil-works/pi-durable";
import type { Print, PrintCode, SpoolUse } from "./api.ts";
import { ChatsDoc } from "./chats.ts";
import { EXTERNAL } from "./colors.ts";
import { isControlRefused, type Status, type Tray } from "./lan.ts";
import { claimJob, getFile, getJob, type Job, type LibraryFile, readChecked, releaseJob, setJob, traysOf } from "./library.ts";
import { text } from "./mcp.ts";
import { plannedPause, waitingNote } from "./pauses.ts";
import { APPROVAL_VALID, Decision, DECISION_KEY, finish, POLL, PrintsDoc, tell, update } from "./print-job.ts";
import { cameraOf, ENABLE_CONTROL, errorCode, isIdle, modelOfPrinter, ownPrinter, reach, testingControl, untilReported, wasCancelled } from "./printers.ts";

/** How long the printer may take to show a print it was sent. */
const CONFIRM = Number(process.env.CONFIRM_MS ?? 3 * 60_000);
const LOOK = Math.min(POLL, 3_000);

type Input = { jobId: number; approves: string; dispatch: string; name: string; ignoresFilamentCheck: boolean };
type StartReply = "accepted" | "no reply" | "connection error";
/** `looks` counts the looks at the printer, since a task that commits the same state twice is given up. Prints from before it was kept have none. */
type Sent = { sentAt: number; reply?: StartReply; pauses: number; paused: boolean; seen: boolean; looks?: number };
type State = { phase: "ask" } | { phase: "send" } | ({ phase: "watch" } & Sent);

/** What the person saw on the card, with every spool it prints from. Anything else needs a new approval. */
const approves = (job: Job, { sha256 }: LibraryFile, status: Status | undefined) =>
	JSON.stringify([
		job.id,
		job.fileId,
		sha256,
		job.printerId,
		...traysOf(job).flatMap((id) => {
			const tray = trayIn(status, id);
			return [id, tray?.type ?? null, tray?.filamentId ?? null, tray?.color ?? null];
		}),
	]);

/** What following a print depends on. */
const reported = (printerId: number) => {
	const status = ownPrinter(printerId)?.status;
	return JSON.stringify([status && [status.state, status.progress, status.minutesLeft, status.error, status.job, status.state === "PAUSE" && status.layer]]);
};
/** The prints this process follows. */
const followed = new Set<string>();

const trayIn = (status: Status | undefined, id: number) => status?.trays.find((tray) => tray.id === id);

/** What speaks against printing this file on this printer, whatever the person approves. */
export function misfit({ facts }: Pick<LibraryFile, "facts">, printerId: number): string | undefined {
	const printer = ownPrinter(printerId);
	if (!printer) return "That printer is not connected to this studio any more.";
	if (!facts) return "This file is a model. Slice it first.";
	if (modelOfPrinter(printerId) !== facts.model)
		return `This file was sliced for a ${facts.model}, and ${printer.name} is a ${printer.model}. Slice it again for that printer.`;
	if (printer.status?.nozzle && Number(printer.status.nozzle) !== Number(facts.nozzle))
		return `This file was sliced for a ${facts.nozzle} mm nozzle, and ${printer.name} has a ${printer.status.nozzle} mm one.`;
	return undefined;
}
/** The check a person can turn off. */
export function filamentProblem({ facts }: Pick<LibraryFile, "facts">, tray: Tray | undefined): string | undefined {
	if (!tray) return "The spool it was queued for is gone.";
	if (!tray.type) return `The printer doesn't know what is on the ${tray.name.toLowerCase()}.`;
	// "PLA" and "PLA-S" are different filaments to the printer too.
	return tray.type.toUpperCase() === facts?.filamentType.toUpperCase()
		? undefined
		: `${tray.name} holds ${tray.type}, and the file was sliced for ${facts?.filamentType}.`;
}

/** The first of a job's spools that something speaks against. */
const spoolProblem = (file: LibraryFile, job: Job, status: Status | undefined) =>
	traysOf(job)
		.map((id) => filamentProblem(file, trayIn(status, id)))
		.find(Boolean);
/**
 * The loaded spools for a file that was sliced for several: where they were then, or wherever the same color is now.
 * Undefined when one of them isn't loaded.
 */
export function spoolsOf(file: Pick<LibraryFile, "facts">, trays: readonly Tray[]): Tray[] | undefined {
	const found = (file.facts?.filaments ?? []).map(({ tray, color }) => {
		const fitting = trays.filter((spool) => spool.id !== EXTERNAL && spool.color === color && !filamentProblem(file, spool));
		return fitting.find(({ id }) => id === tray) ?? fitting[0];
	});
	return found.length > 1 && found.every((spool) => spool !== undefined) ? found : undefined;
}
export const hasSeveralSpools = ({ facts }: Pick<LibraryFile, "facts">) => (facts?.filaments?.length ?? 0) > 1;

/** Whether the printer shows this print, and not the one before it. */
const isOurs = ({ job }: Status, dispatch: string) => job.id === dispatch || job.name.startsWith(`brozzle-${dispatch}-`);
const remoteName = (name: string, dispatch: string) =>
	`brozzle-${dispatch}-${name
		.replace(/\.gcode\.3mf$/i, "")
		.replace(/[^A-Za-z0-9_-]+/g, "-")
		.slice(0, 60)}.gcode.3mf`;

/**
 * One print, from approval to its end.
 *
 * Every phase may run again after a crash, and a printer starts whatever it is sent, twice if it is sent twice. So the
 * job is claimed on the disk first, then the command is sent once. Whoever finds the job claimed only looks at the
 * printer. If it never shows the print, a person has to find out and approve again: not starting is the safe mistake.
 */
export const LanPrint = defineTask<Input, State, null>({
	name: "studio.lan-print",
	version: 1,
	initial: () => ({ phase: "ask" }),
	phases: {
		ask: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "sleeping", signals: [Decision.key(DECISION_KEY)], checkpoint: { phase: "send" } }), context),

		send: async (task, runtime, context) => {
			const { jobId, name, dispatch, ignoresFilamentCheck } = task.input;
			const decision = await runtime.readSignal(Decision, DECISION_KEY, context);
			if (decision?.kind !== "value" || decision.value.allow !== true) {
				return finish(
					runtime,
					"Declined",
					`The user declined to print ${name} (queue item ${jobId}), so nothing was printed. The job stays in the queue, on hold, and starts only if the user approves it later.`,
					context,
					undefined,
					undefined,
					"You said not now, so nothing was printed. It stays in the queue until you approve it.",
				);
			}
			const watch = (sentAt: number, reply?: StartReply) =>
				runtime.commit(() => ({ status: "running", checkpoint: { phase: "watch", sentAt, reply, pauses: 0, paused: false, seen: false } }), context);
			const refuse = (note: string, why: string, code?: PrintCode) =>
				finish(
					runtime,
					note,
					`${name} (queue item ${jobId}) was not started: ${why} It stays in the queue and needs a new approval.`,
					context,
					undefined,
					code,
				);

			const job = getJob(jobId);
			const file = job && getFile(job.fileId);
			if (!job || !file) return finish(runtime, "Removed", `Queue item ${jobId} (${name}) was removed from the queue.`, context);
			// Sent before a crash, or about to be. Either way it isn't sent again.
			if (job.dispatch === dispatch && job.state === "held")
				return refuse(job.note ?? "Refused by the printer", job.note ?? "The printer refused this command.", job.code ?? undefined);
			if (job.dispatch === dispatch) return watch(Date.parse(job.sentAt!));
			if (job.state !== "held") return finish(runtime, "Already sent", `Queue item ${jobId} (${name}) was already sent to the printer.`, context);
			if (runtime.now() > decision.value.at + APPROVAL_VALID) return refuse("Approval expired", "the printer could not be reached in time after the approval.");

			await update(runtime, { status: "starting", note: "Starting" }, context);
			const later = async (note: string) => {
				await update(runtime, { note }, context);
				return runtime.sleepUntil(runtime.now() + POLL, { phase: "send" }, context);
			};
			/** Asks the printer itself, right before something depends on it. */
			const obstacle = async (): Promise<{ status: Status } | { wait: true } | { note: string; why: string }> => {
				if (!ownPrinter(job.printerId)) return { note: "Connection removed", why: "the printer was disconnected." };
				const status = await reach(job.printerId).status();
				if (!status) return { wait: true };
				const wrong = misfit(file, job.printerId);
				if (wrong) return { note: "Doesn't fit the printer", why: wrong };
				const problem = ownPrinter(job.printerId)?.problem;
				if (problem) return { note: "Printer isn't ready", why: problem };
				if (!isIdle(status)) return { note: "Printer is busy", why: "the printer is busy with another print." };
				if (!ignoresFilamentCheck) {
					const wrongSpool = spoolProblem(file, job, status);
					if (wrongSpool) return { note: "Wrong filament", why: wrongSpool };
				}
				if (approves(job, file, status) !== task.input.approves)
					return { note: "Changed after approval", why: "a spool or the file changed after the user saw the card." };
				return { status };
			};

			const before = await obstacle();
			if ("wait" in before) return later("Waiting for the printer");
			if ("note" in before) return refuse(before.note, before.why);
			let data: Buffer;
			try {
				data = readChecked(file);
			} catch (error) {
				return refuse("File is damaged", `${(error as Error).message}.`);
			}
			const remote = remoteName(name, dispatch);
			await update(runtime, { note: "Sending to the printer" }, context);
			try {
				await reach(job.printerId).sendFile(data, remote, runtime.signal);
			} catch (error) {
				if (runtime.signal.aborted) throw error;
				// The message may name the printer's address, so it goes to the log without it.
				console.error("A file didn't reach the printer:", (error as { code?: unknown }).code ?? (error as Error).name);
				return later("The file didn't reach the printer. Trying again");
			}
			// That may have taken minutes. The plate is still as clear as it was only if nothing has printed since.
			const after = await obstacle();
			if ("wait" in after) return later("Waiting for the printer");
			if ("note" in after) return refuse(after.note, after.why);
			if (after.status.job.id !== before.status.job.id || after.status.state !== before.status.state)
				return refuse("Printer was used", "something else happened on the printer after the approval.");
			if (runtime.signal.aborted) throw runtime.signal.reason;

			if (runtime.now() > decision.value.at + APPROVAL_VALID) return refuse("Approval expired", "the approval expired during the upload.");
			if (testingControl(job.printerId)) return later("Waiting for the printer control test");
			if (!claimJob(jobId, dispatch)) return refuse("Printer is busy", "another print was just sent to this printer.");
			const sentAt = runtime.now();
			// From here on the print may start, whatever goes wrong.
			const answer = await reach(job.printerId)
				.startPrint({ file: remote, jobId: dispatch, trays: traysOf(job) })
				.catch(() => null);
			if (answer?.ok === false) {
				const blocked = isControlRefused(answer) || ownPrinter(job.printerId)?.status?.isOpen === false;
				const code = blocked ? "control-blocked" : undefined;
				const note = blocked ? ENABLE_CONTROL : `Printer refused the start: ${answer.reason}`;
				console.error("Print start refused", { jobId, dispatch, blocked, code: answer.code });
				releaseJob(jobId, dispatch, note, code);
				return refuse(note, `${note}.`, code);
			}
			const reply = answer === null ? "connection error" : answer ? "accepted" : "no reply";
			if (!answer) console.error("Print start awaiting confirmation", { jobId, dispatch, reply });
			return watch(sentAt, reply);
		},

		watch: async (task, runtime, context) => {
			const { jobId, name, dispatch } = task.input;
			let next = task.state.checkpoint;
			const job = getJob(jobId);
			const before = job ? reported(job.printerId) : "";
			/** Looks again as soon as the printer says something new, so that the card and the queue never lag behind it. */
			const again = async () => {
				const id = String(runtime.taskId);
				// A task that is cut off a few times before it commits a state is given up. So it commits one before it first waits.
				if (followed.has(id)) await untilReported(() => reported(job!.printerId), before, next.seen ? POLL : LOOK, runtime.signal);
				followed.add(id);
				if (runtime.signal.aborted) throw runtime.signal.reason;
				return runtime.commit(() => ({ status: "running", checkpoint: { ...next, looks: (next.looks ?? 0) + 1 } }), context);
			};
			const end = (state: "completed" | "failed" | "cancelled" | "unknown", note: string, message: string, code?: PrintCode) => {
				setJob(jobId, dispatch, state, state === "completed" ? null : note, code);
				return finish(runtime, note, message, context, state, code);
			};
			const printer = job && ownPrinter(job.printerId);
			if (!job || !printer)
				return end(
					"unknown",
					"Connection removed",
					`The printer of ${name} was disconnected from the studio, so how the print went isn't known. Tell the user.`,
				);
			const { status } = printer;
			if (!status) {
				await update(runtime, { status: next.seen ? "printing" : "waiting", note: "The printer doesn't answer" }, context);
				return again();
			}
			const isSettled = runtime.now() > next.sentAt + CONFIRM;
			const planned = plannedPause(printer.id, status);
			const isActive = status.state === "PAUSE" || !isIdle(status);

			if (!isOurs(status, dispatch)) {
				if (next.seen)
					return end(
						"unknown",
						"Not known how it ended",
						`The printer shows something else now, so how ${name} ended isn't known. Tell the user to look at the plate.`,
					);
				if (isSettled) {
					console.error("Print start unconfirmed", {
						jobId,
						dispatch,
						reply: next.reply ?? "unknown",
						elapsedMs: runtime.now() - next.sentAt,
						state: status.state,
						error: status.error,
						isOpen: status.isOpen,
					});
					const evidence = next.reply === "accepted" ? "The printer accepted the command but never showed the job." : "The printer never confirmed the start.";
					return end(
						"unknown",
						"Not clear whether it started",
						`${name} on ${printer.name}: ${evidence} Check the printer screen and build plate. If it didn't print, check LAN Only Mode and Developer Mode in the printer's network settings. Only queue it again after confirming it didn't print. A new approval is required.`,
						"start-unconfirmed",
					);
				}
				await update(runtime, { status: "waiting", note: "Waiting for the printer to start" }, context);
				return again();
			}
			if (isActive) {
				if (!next.seen) {
					setJob(jobId, dispatch, "printing");
					next = { ...next, seen: true };
				}
				await update(
					runtime,
					{
						status: "printing",
						progress: status.progress,
						note: planned
							? waitingNote(planned.reason)
							: status.state === "PAUSE"
								? "Paused on the printer"
								: status.minutesLeft
									? `${status.minutesLeft} min left`
									: "Printing",
					},
					context,
				);
				if (status.state === "PAUSE" && !next.paused) {
					next = { ...next, paused: true, pauses: next.pauses + 1 };
					await tell(
						runtime,
						planned
							? `${name} paused before layer ${planned.layer}, as planned${planned.reason ? `: ${planned.reason}` : ""}. Tell the user that it waits for them, and to resume on the printer or the Printing page when that is done.`
							: `${name} is paused on the printer. Find out why and tell the user.`,
						`print-${runtime.taskId}-pause-${next.pauses}`,
						context,
					);
				} else if (status.state !== "PAUSE") next = { ...next, paused: false };
				return again();
			}
			// The state of the print before may still stand next to the name of this one.
			if (!next.seen && !isSettled) return again();
			if (status.state === "FINISH")
				return end("completed", "Finished printing", `${name} finished printing. Tell the user${printer.hasPhotos ? ", with a camera snapshot" : ""}.`);
			if (wasCancelled(status)) return end("cancelled", "Was cancelled", `${name} was cancelled on the printer. Tell the user.`);
			if (status.state === "FAILED") {
				const error = status.error ? ` with printer error ${errorCode(status.error)}` : "";
				return end("failed", `Failed${error}`, `${name} failed${error}. Tell the user.`);
			}
			return end(
				"unknown",
				"Not known how it ended",
				`${name} is not printing any more, and the printer doesn't say how it ended. Tell the user to look at the plate.`,
			);
		},
	},
	abort: (task, runtime, context) =>
		runtime.commit(async (tx) => {
			setJob(task.input.jobId, task.input.dispatch, "unknown", "Stopped watching");
			const doc = await tx.doc(PrintsDoc);
			Object.assign(doc.prints[String(runtime.taskId)]!, { status: "done", note: "Stopped watching" });
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});

export const requestLanPrint = defineTool({
	name: "request_print",
	description:
		"Show the user an approval card for a job already in the queue (see add_to_queue). The print starts only when they approve it. Returns at once; you are told when the job is declined, finishes, fails or gets stuck. Don't wait or poll.",
	parameters: obj({
		queue_item_id: num(),
		ignore_filament_check: opt(bool({ description: "Start even if the spool doesn't match the file. Only when the user said so." })),
	}),
	replay: "safe",
	execute: async ({ queue_item_id: jobId, ignore_filament_check: ignoresFilamentCheck = false }, tool, context: Context) => {
		const job = getJob(jobId);
		const file = job && getFile(job.fileId);
		if (!job || !file) return text(`There is no queue item ${jobId}.`, true);
		if (job.state !== "held") return text(`Queue item ${jobId} is already ${job.state}. Queue the file again for another print.`, true);
		const wrong = misfit(file, job.printerId);
		if (wrong) return text(wrong, true);
		const printer = ownPrinter(job.printerId)!;
		if (!printer.status) return text(`${printer.name} can't be reached. ${printer.problem ?? ""}`, true);
		if (printer.problem) return text(`${printer.name}: ${printer.problem}`, true);
		const trays = traysOf(job);
		if (trays.length !== Math.max(1, file.facts!.filaments?.length ?? 1))
			return text("This file prints from another number of spools than it was queued with. Delete the job and queue the file again.", true);
		const wrongSpool = spoolProblem(file, job, printer.status);
		if (wrongSpool && !ignoresFilamentCheck)
			return text(`${wrongSpool} Queue it for another spool, slice it again, or ask the user whether to print anyway.`, true);
		const { facts } = file;
		const spools = facts!.filaments?.flatMap(({ design }, n): SpoolUse[] => {
			const spool = trayIn(printer.status, trays[n]!);
			return design.map((color) => ({ design: color, tray: trays[n]!, name: spool?.name ?? "Unknown spool", color: spool?.color ?? null }));
		});
		const print: Print = {
			chat: String(tool.conversationId),
			queueItemId: jobId,
			...(facts!.warnings && { warnings: facts!.warnings }),
			local: {
				fileId: file.id,
				nozzle: facts!.nozzle,
				material: trayIn(printer.status, job.tray)?.type ?? null,
				...(facts!.mode && { mode: facts!.mode }),
				...(facts!.source && { source: facts!.source }),
				...(facts!.fit && { fit: { id: facts!.fit, printerId: job.printerId, filament: facts!.filament } }),
			},
			facts: {
				file: file.name,
				printer: printer.name,
				minutes: facts!.minutes,
				grams: facts!.grams,
				// The card lists the spools of a print in colors.
				filament: spools ? facts!.filament : `${facts!.filament} from ${job.tray === EXTERNAL ? "the spool holder" : job.trayName}`,
				layer: facts!.layer,
				plate: facts!.plate,
				ignoresFilamentCheck,
				...(spools && { spools }),
				...(facts!.colorCost && { colorCost: facts!.colorCost }),
				...(facts!.rotation && { rotation: facts!.rotation }),
				...(facts!.pauses && { pauses: facts!.pauses.map(({ layer, minutes, reason }) => ({ layer, minutes, ...(reason ? { reason } : {}) })) }),
			},
			status: "awaiting_approval",
			...(cameraOf(printer) && { camera: cameraOf(printer) }),
			note: "Waiting for your approval",
			progress: null,
		};
		const asked = await tool.commit(async (tx) => {
			const doc = await tx.doc(PrintsDoc);
			const open = Object.values(doc.prints).find((other) => other.queueItemId === jobId && other.status !== "done");
			if (open) return open.chat === print.chat ? "here" : `in the chat ${JSON.stringify((await tx.doc(ChatsDoc)).chats[open.chat]?.title)}`;
			const id = await tx.createTask(
				LanPrint,
				// The printers cut larger numbers off, and then take every print for the same one.
				{ jobId, approves: approves(job, file, printer.status), dispatch: String(randomInt(1, 2 ** 31 - 1)), name: file.name, ignoresFilamentCheck },
				{ ownership: { kind: "conversation" }, conversationId: tool.conversationId, background: true },
			);
			const owner = (await tx.doc(ChatsDoc)).chats[print.chat];
			doc.prints[String(id)] = owner?.external ? { ...print, agent: owner.title, review: crypto.randomUUID() } : print;
			return undefined;
		}, context);
		return text(
			asked
				? `There is already an approval card or a running print for this queue item, ${asked}.`
				: "The approval card is showing. Nothing prints until the user approves.",
		);
	},
});
