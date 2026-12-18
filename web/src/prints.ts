import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { BoardItem, Design, Print, Printer } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { outcomeCard } from "./outcome.ts";
import { previews } from "./slicing-page.ts";
import { needsAttention, printerStatus, statusLabel } from "./printing.ts";
import { AppRoute, type Column, Message, StudioDef, type StudioModel } from "./studio.ts";
import { date, duration, Failed, Icon, IconButton, Picture, swapPause, weight } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const COLUMNS = [
	{ value: "planned", label: "Queue", blank: "The queue is empty." },
	{ value: "printing", label: "Printing", blank: "The printer is having a break." },
	{ value: "done", label: "Done", blank: "Nothing has come off the plate yet." },
] as const;

const STATE = {
	held: "On hold",
	queued: "Queued",
	printing: "Printing",
	completed: "Done",
	failed: "Failed",
	cancelled: "Cancelled",
	skipped: "Skipped",
	unknown: "Not known",
} as const;

const discuss = (h: H, text: string) => IconButton(h, { icon: "chat", label: "Discuss in chat", onPress: Message.ClickedDiscuss({ text }) });

const title = (h: H, text: string, design: BoardItem["design"]) =>
	h.h3.children(design ? h.a.attr("href", AppRoute.Design.href({ params: { id: design.id }, search: { v: design.version } })).children(text) : text);

const printItem = (h: H, item: BoardItem, model: StudioModel, designs: readonly Design[], job?: string) => {
	const print = job ? model.prints[job] : undefined;
	const design = item.design && designs.find((d) => d.id === item.design?.id);
	const version = design?.versions.find((v) => v.number === item.design?.version);
	const queueItemId = Number(item.id.replace(/^queue-/, ""));
	const reviewing = model.queueAction?.kind === "review" && model.queueAction.queueItemId === queueItemId;
	return h.li
		.key(item.id)
		.class("item")
		.children(
			Picture(h, item.picture ?? version?.pictures[0]),
			h.div.class("item-text").children(
				title(
					h,
					design && version && item.title === `${design.id}-v${version.number}.gcode.3mf` ? `${design.name} v${version.number}` : item.title,
					item.design,
				),
				h.p.class("meta").children(
					item.halted
						? h.span
								.class("sticker")
								.attr("data-state", item.halted === "error" ? "failed" : "held")
								.children(item.halted === "error" ? "Error" : "Paused")
						: h.span.class("sticker").attr("data-state", item.state).children(STATE[item.state]),
					item.printer && h.span(item.printer),
					// A paused print's time doesn't run, as on the printer panel.
					item.minutes !== null && !item.halted && h.span(item.state === "printing" ? `${duration(item.minutes)} left` : duration(item.minutes)),
					item.grams !== null && h.span(weight(item.grams)),
					item.filament && h.span(item.filament),
					print?.local && h.span(`${print.local.nozzle} mm nozzle`),
					print?.local?.mode && h.span(print.local.mode),
					!["held", "queued", "printing"].includes(item.state) && h.span(date(item.at)),
				),
				item.note && h.p.class("item-note").children(item.note),
				item.halted === "swap" &&
					item.printerId !== undefined &&
					Button(h, {
						props: { disabled: model.queueAction !== null },
						onPress: Message.RequestedQueueAction({ action: { kind: "resume", printer: item.printerId } }),
					})
						.class("button primary resume-print")
						.children(model.queueAction?.kind === "resume" ? "Resuming…" : "Resume"),
				item.pauses?.map(({ layer, at, id }) =>
					h.p
						.key(`pause-${id ?? "sliced"}-${layer}`)
						.class("item-pause")
						.children(
							Icon(h, "palette"),
							h.span(swapPause(layer, at)),
							id !== undefined &&
								Button(h, {
									props: { disabled: model.queueAction !== null },
									onPress: Message.RequestedQueueAction({ action: { kind: "cancel-pause", pause: id } }),
								})
									.class("text-button")
									.attr("aria-label", `Cancel the pause at layer ${layer}`)
									.children("Cancel"),
						),
				),
				item.state === "held" &&
					Button(h, {
						props: { disabled: model.queueAction !== null },
						onPress: Message.RequestedQueueAction({ action: { kind: "review", queueItemId } }),
					})
						.class("button primary review-print")
						.children(Icon(h, "prints"), reviewing ? "Opening…" : "Start print"),
				item.state === "printing" &&
					Progress(h, {
						key: item.id,
						props: { value: item.progress },
						view: (bar) =>
							bar
								.root(h.div.class("progress inline").attr("aria-label", "Print progress"))
								.children(bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))), bar.value(h.span)),
					}),
			),
			// A print started outside Brozzle has no queue item for the agent to look up, only its printer.
			discuss(
				h,
				item.id.startsWith("printer-")
					? `About the print "${item.title}" that ${item.printer} is on, started outside Brozzle: `
					: `About the print "${item.title}" (${item.id}): `,
			),
			job && print && feedback(h, model, job, print),
		);
};

const feedback = (h: H, model: StudioModel, job: string, print: Print) => outcomeCard(h, job, print, model.chats?.find(({ id }) => id === print.chat)?.id);

const boardKey = (print: Print) => (print.local ? `queue-${print.queueItemId}` : print.finished?.archive);

// Feedback stays editable even after a printer is disconnected or a print leaves Bambuddy's recent archives.
const pastPrints = StudioDef.fragment((h, model: StudioModel) => {
	const board = AsyncResult.getOrElse(h.queries.board, () => null);
	const shown = new Set(board?.done.map((item) => item.archive ?? item.id));
	const past = Object.entries(model.prints).filter(([, print]) => print.finished && !shown.has(boardKey(print) ?? ""));
	if (!past.length) return false;
	return h.details.class("past-prints").children(
		h.summary.class("text-button").children(`Other finished prints (${past.length})`),
		h.ul.children(
			past.reverse().map(([job, print]) => {
				const { facts, local, finished } = print;
				return h.li
					.key(job)
					.children(
						title(h, facts.file, local?.source ? { id: local.source.design, version: local.source.version } : null),
						h.p.class("meta").children([facts.printer, local?.material ?? facts.filament, date(finished!.at)].join(" · ")),
						feedback(h, model, job, print),
					);
			}),
		),
	);
});

/** One word for what a printer does, and the sticker colour of the board's prints that matches it. Red for those that turn the menu's dot. */
const doing = (printer: Printer): [string, string?] => {
	const { state, job } = printer;
	if (needsAttention(printer)) return [state === "offline" ? "Offline" : state === "busy" ? "Error" : "Can't print", "failed"];
	if (job?.paused) return ["Paused", "held"];
	return state === "busy" ? ["Printing", "printing"] : ["Idle"];
};

/** What the menu's dot is made of: the way to the printers, then each of them. */
const printers = (h: H, { connection }: StudioModel) => {
	const status = printerStatus(connection);
	if (!connection || !status) return undefined;
	return h.section
		.class("printer-panel")
		.attrs({ "aria-label": "Printers", "data-state": status })
		.children(
			h.header.children(
				h.span
					.class("printer-status")
					.attrs({ "data-state": status, "aria-hidden": "true" })
					.children(status === "attention" && "!"),
				h.strong(statusLabel[status]),
				status === "attention" && h.a.class("button").attr("href", AppRoute.Printer.href()).children(Icon(h, "settings"), "Fix in Settings"),
			),
			// The studio's own printers each say what is wrong with them, as in Settings.
			connection.problem && !connection.printers.length && h.p.class("printer-problem").children(connection.problem),
			connection.printers.length > 0 &&
				h.ul.class("printers").children(
					connection.printers.map((printer) => {
						const [word, look] = doing(printer);
						const { job } = printer;
						return h.li.key(String(printer.id)).children(
							h.strong(printer.name),
							printer.model && printer.model !== printer.name && h.span.class("meta").children(printer.model),
							h.span.class("sticker").attr("data-state", look).children(word),
							printer.problem
								? h.p.class("printer-problem").children(printer.problem)
								: job &&
										Progress(h, {
											key: `printer-${printer.id}`,
											props: { value: job.progress },
											view: (bar) =>
												bar
													.root(h.div.class("progress inline").attr("aria-label", `${printer.name} progress`))
													.children(
														bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))),
														bar.value(h.span),
														job.minutesLeft !== null && !job.paused && h.span.class("meta").children(`${duration(job.minutesLeft)} left`),
													),
										}),
						);
					}),
				),
		);
};

export const printsView = StudioDef.fragment((h, model: StudioModel) =>
	h.main.class("page wide").children(
		h.header
			.class("bar")
			.children(
				h.h1.class("tag").children("Printing"),
				h.span.class("gap"),
				h.a.class("button primary add-item").attr("href", AppRoute.Slicing.href()).children(Icon(h, "plus"), "Add item"),
			),
		model.queueError && h.p.class("problem").attr("role", "alert").children(model.queueError),
		printers(h, model),
		printerCapabilities(model.connection?.step).setup
			? h.figure.class("empty-library").children(
					h.div
						.class("sketch-fan")
						.attr("aria-hidden", "true")
						.children(
							h.span.class("sketch-card").children(Icon(h, "designs")),
							h.span.class("sketch-card").children(Icon(h, "prints")),
							h.span.class("sketch-card").children(Icon(h, "check")),
						),
					h.figcaption.children(
						h.p("Connect a printer to queue prints here. Until then you can preview a print and download its G-code."),
						h.a.class("button primary").attr("href", AppRoute.Printer.href()).children(Icon(h, "plug"), "Connect a printer"),
					),
				)
			: AsyncResult.match(h.queries.board, {
					onInitial: () => h.div.class("board").attrs({ "aria-busy": "true", "aria-label": "Loading prints" }),
					onFailure: () => Failed(h, "The printer's queue couldn't be loaded.", Message.ClickedReload()),
					onSuccess: ({ value: board }) => {
						const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
						const finished = new Map<string, string>();
						for (const [job, print] of Object.entries(model.prints)) {
							if (!print.finished) continue;
							const key = boardKey(print);
							if (key) finished.set(key, job);
						}
						const items: Record<Column, ReturnType<typeof printItem>[]> = {
							planned: board.planned.map((item) => printItem(h, item, model, designs)),
							printing: board.printing.map((item) => printItem(h, item, model, designs)),
							done: board.done.map((item) => printItem(h, item, model, designs, finished.get(item.archive ?? item.id))),
						};
						const shown = model.column ?? "planned";
						return h.div.class("board").children(
							ToggleGroup(h, {
								props: { value: [shown], items: COLUMNS.map(({ value }) => ({ value })) },
								onEmit: ({ value: [value] }) => {
									const column = COLUMNS.find((column) => column.value === value);
									return column && Message.ToggledColumn({ column: column.value });
								},
								view: (group) =>
									group
										.root(h.div.class("column-picker").attr("aria-label", "Column"))
										.children(
											COLUMNS.map(({ value, label }) =>
												group.item({ element: h.button.key(value), value }).children(h.span.class("stencil").children(String(items[value].length)), label),
											),
										),
							}),
							COLUMNS.map(({ value, label, blank }) =>
								h.section
									.key(value)
									.class("column", value === shown && "shown")
									.attr("aria-label", label)
									.children(
										h.h2.class("stencil").children(label, h.span(String(items[value].length))),
										items[value].length > 0 ? h.ul.children(items[value]) : h.p.class("column-blank").children(blank),
									),
							),
						);
					},
				}),
		pastPrints(h, model),
		previews(h, model),
	),
);
