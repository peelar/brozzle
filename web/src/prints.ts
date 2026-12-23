import { PrinterControl } from "./printer-control.ts";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { Alert, BoardItem, Design, Print, Printer } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { LiveCamera } from "./camera.ts";
import { outcomeCard, outcomeLabels, recordOutcomeCard } from "./outcome.ts";
import { gcodeLink, printPage, slicedFacts, slicedFile } from "./print-page.ts";
import { needsAttention, printName, printerStatus, statusLabel } from "./printing.ts";
import { AppRoute, type Column, Message, StudioDef, type StudioModel } from "./studio.ts";
import { BackLink, wayBack } from "./trail.ts";
import { Blank, date, duration, Failed, Icon, IconButton, Picture, PrintNote, plannedPause, weight } from "./ui.ts";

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

const designHref = (design: NonNullable<BoardItem["design"]>) => AppRoute.Design.href({ params: { id: design.id }, search: { v: design.version } });
/** A job opens its own record when available; otherwise open the design it came from. */
const title = (h: H, text: string, design: BoardItem["design"], record?: string) =>
	h.h3.children(
		record
			? h.a.attr("href", AppRoute.PrintRecord.href({ params: { id: record } })).children(text)
			: design
				? h.a.attr("href", designHref(design)).children(text)
				: text,
	);
const isEnded = ({ state }: BoardItem) => !["held", "queued", "printing"].includes(state);

/** The chat's print job of each finished print on the board, by its id there. */
function finishedJobs(model: StudioModel) {
	const finished = new Map<string, string>();
	for (const [job, print] of Object.entries(model.prints)) {
		const key = print.finished && boardKey(print);
		if (key) finished.set(key, job);
	}
	return finished;
}

const sticker = (h: H, { halted, state }: BoardItem) =>
	halted
		? h.span
				.class("sticker")
				.attr("data-state", halted === "error" ? "failed" : "held")
				.children(halted === "error" ? "Error" : "Paused")
		: h.span.class("sticker").attr("data-state", state).children(STATE[state]);

const printItem = (h: H, item: BoardItem, model: StudioModel, designs: readonly Design[], job?: string, older = false) => {
	const print = job ? model.prints[job] : undefined;
	const outcome = job && print ? feedback(h, model, job, print) : hasRecord(item) && recordOutcomeCard(h, item);
	const savedOutcome = print ? print.finished?.outcome : item.record?.outcome;
	const design = item.design && designs.find((d) => d.id === item.design?.id);
	const version = design?.versions.find((v) => v.number === item.design?.version);
	const queueItemId = Number(item.id.replace(/^queue-/, ""));
	const reviewing = model.queueAction?.kind === "review" && model.queueAction.queueItemId === queueItemId;
	const name = printName(item, designs);
	const heading = title(h, name, item.design, isEnded(item) || item.fileId !== undefined ? item.id : undefined);
	const status = sticker(h, item);
	const row = (older ? h.div : h.li)
		.key(item.id)
		.class("item")
		.children(
			Picture(h, item.picture ?? version?.pictures[0]),
			h.div.class("item-text").children(
				!older && heading,
				h.p.class("meta").children(
					!older && status,
					item.printer && h.span(item.printer),
					// A paused print's time doesn't run, as on the printer panel.
					item.minutes !== null && !item.halted && h.span(item.state === "printing" ? `${duration(item.minutes)} left` : duration(item.minutes)),
					item.grams !== null && h.span(weight(item.grams)),
					item.filament && h.span(item.filament),
					print?.local && h.span(`${print.local.nozzle} mm nozzle`),
					print?.local?.mode && h.span(print.local.mode),
					!older && isEnded(item) && h.span(date(item.at)),
				),
				item.note && h.p.class("item-note").children(PrintNote(h, item.note, item.code)),
				item.halted === "planned" &&
					item.printerId !== undefined &&
					Button(h, {
						props: { disabled: model.queueAction !== null },
						onPress: Message.RequestedQueueAction({ action: { kind: "resume", printer: item.printerId } }),
					})
						.class("button primary resume-print")
						.children(model.queueAction?.kind === "resume" ? "Resuming…" : "Resume"),
				item.pauses?.map(({ layer, at, id, reason }) =>
					h.p
						.key(`pause-${id ?? "sliced"}-${layer}`)
						.class("item-pause")
						.children(
							Icon(h, "pause"),
							h.span(plannedPause(layer, at, reason)),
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
						.class("text-button review-print")
						.children(reviewing ? "Opening…" : "Review print"),
				item.state === "printing" &&
					Progress(h, {
						key: item.id,
						props: { value: item.progress },
						view: (bar) =>
							bar
								.root(h.div.class("progress inline").attr("aria-label", "Print progress"))
								.children(bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))), bar.value(h.span)),
					}),
				item.state === "printing" && item.camera && LiveCamera(h, item.camera, item.printer ?? "the printer", "Live camera"),
			),
			// A print started outside Brozzle has no queue item for the agent to look up, only its printer.
			discuss(
				h,
				item.id.startsWith("printer-")
					? `About the print "${item.title}" that ${item.printer} is on, started outside Brozzle: `
					: `About the print "${item.title}" (${item.id}): `,
			),
			outcome &&
				h.details
					.class("item-outcome")
					.children(h.summary.class("text-button").children(savedOutcome ? `Outcome: ${outcomeLabels[savedOutcome.result]}` : "Record outcome"), outcome),
		);
	if (!older) return row;
	const endedAt = date(item.at);
	return h.li
		.key(item.id)
		.class("older-print")
		.children(
			h.div.class("older-print-heading").children(heading, h.p.class("meta").children(status, h.time.attr("datetime", item.at).children(endedAt))),
			h.details.children(h.summary.class("icon-button").attr("aria-label", `Print details for ${name}, ${endedAt}`).children(Icon(h, "next")), row),
		);
};

const hasRecord = (item: BoardItem): item is BoardItem & { record: NonNullable<BoardItem["record"]> } => !!item.record;

const feedback = (h: H, model: StudioModel, job: string, print: Print) => outcomeCard(h, job, print, model.chats?.find(({ id }) => id === print.chat)?.id);

const boardKey = (print: Print) => (print.local ? `queue-${print.queueItemId}` : undefined);

// Feedback stays editable even after a printer is disconnected, and for prints from when the studio printed through Bambuddy.
const pastPrints = StudioDef.fragment((h, model: StudioModel) => {
	const board = AsyncResult.getOrElse(h.queries.board, () => null);
	const shown = new Set(board?.done.map((item) => item.id));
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
				status !== "connected" &&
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
							printer.state === "ready" && PrinterControl(h, { key: `test-${printer.id}`, props: { printerId: printer.id } }),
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

const SAW: Record<Alert["problem"], string> = {
	spaghetti: "Spaghetti on the plate?",
	detached: "A part came loose?",
	blob: "A blob on the nozzle?",
};

/** What the print watcher saw. Pause here is the only way its alert pauses a print. */
const alertCard = (h: H, alert: Alert, { alertBusy }: StudioModel) => {
	const isOpen = alert.state === "open";
	const press = (action: "pause" | "dismiss") => Message.ClickedAlert({ id: alert.id, action });
	return h.section
		.key(alert.id)
		.class("approval", "watch-alert")
		.attrs({ "aria-label": `Print watcher: ${SAW[alert.problem]}`, "data-status": alert.state })
		.children(
			h.header(
				h.h2.class("tag").children(SAW[alert.problem]),
				h.span
					.class("sticker")
					.attr("role", "status")
					.children(isOpen ? "Print watcher" : "Paused"),
			),
			h.p.class("approval-file").children(`${alert.printer} · ${alert.job} · ${date(alert.at)}`),
			h.img.class("alert-picture").attrs({ src: `/api/alerts/${alert.id}.jpg`, alt: `What ${alert.printer}’s camera saw`, width: "960", height: "540" }),
			h.p.class("alert-why").children(alert.why),
			h.p.class("meta").children(isOpen ? "The print keeps running until you pause it." : "Paused. Look at the printer, then resume or stop the print there."),
			h.div.class("approval-foot").children(
				isOpen
					? [
							Button(h, { onPress: press("pause"), props: { disabled: alertBusy !== null } })
								.class("button primary")
								.children(alertBusy === alert.id ? "Pausing…" : "Pause print"),
							Button(h, { onPress: press("dismiss"), props: { disabled: alertBusy !== null } })
								.class("button")
								.children("Looks fine"),
						]
					: Button(h, { onPress: press("dismiss"), props: { disabled: alertBusy !== null } })
							.class("text-button")
							.children("Done"),
			),
		);
};

export const printsView = StudioDef.fragment((h, model: StudioModel) =>
	h.main.class("page prints").children(
		h.header
			.class("bar")
			.children(
				h.h1.class("tag").children("Printing"),
				h.span.class("gap"),
				h.a
					.class("button bar-action")
					.attrs({ href: AppRoute.Slicing.href(), "aria-label": "Add item", title: "Add item" })
					.children(Icon(h, "plus"), h.span.class("bar-action-label").children("Add item")),
			),
		model.queueError && h.p.class("problem").attr("role", "alert").children(model.queueError),
		model.alerts.length > 0 &&
			h.div.class("watch-alerts").children(
				model.alertError && h.p.class("problem").attr("role", "alert").children(model.alertError),
				model.alerts.map((alert) => alertCard(h, alert, model)),
			),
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
						model.connection?.problem && h.p.class("problem").attr("role", "status").children(model.connection.problem),
						h.p("Connect a printer to queue prints here. Until then you can preview a print and download its G-code."),
						h.a.class("button primary").attr("href", AppRoute.Printer.href()).children(Icon(h, "plug"), "Connect a printer"),
					),
				)
			: AsyncResult.match(h.queries.board, {
					onInitial: () => h.div.class("board").attrs({ "aria-busy": "true", "aria-label": "Loading prints" }),
					onFailure: () => Failed(h, "The printer's queue couldn't be loaded.", Message.ClickedReload()),
					onSuccess: ({ value: board }) => {
						const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
						const finished = finishedJobs(model);
						const items: Record<Column, ReturnType<typeof printItem>[]> = {
							planned: board.planned.map((item) => printItem(h, item, model, designs)),
							printing: board.printing.map((item) => printItem(h, item, model, designs)),
							done: board.done.map((item, index) => printItem(h, item, model, designs, finished.get(item.id), index > 0)),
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
	),
);

/** The board's job, with its own sliced file and, once it ends, the outcome and Reprint. */
export const printRecordView = StudioDef.fragment((h, model: StudioModel, id: string) =>
	h.main.class("page").children(
		h.header.class("bar").children(
			BackLink(
				h,
				wayBack(
					model,
					AsyncResult.getOrElse(h.queries.designs, () => []),
					AppRoute.Prints(),
				),
			),
			h.h1.class("tag").children("Print job"),
		),
		model.queueError && h.p.class("problem").attr("role", "alert").children(model.queueError),
		AsyncResult.match(h.queries.board, {
			onInitial: () => h.div.attrs({ "aria-busy": "true", "aria-label": "Loading the print" }),
			onFailure: () => Failed(h, "The print job couldn't be loaded.", Message.ClickedReload()),
			onSuccess: ({ value: board }) => {
				const item = board.done.find((one) => one.id === id) ?? board.printing.find((one) => one.id === id) ?? board.planned.find((one) => one.id === id);
				if (!item) return Blank(h, "prints", "Print job unavailable", "This job is no longer on the board.");
				const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
				const job = finishedJobs(model).get(item.id);
				const print = job ? model.prints[job] : undefined;
				const { record, design } = item;
				const version = designs.find((d) => d.id === design?.id)?.versions.find((v) => v.number === design?.version);
				const photo = record && item.picture;
				// The design's picture opens it, unless the photo of the print or nothing stands in its place.
				const opens = version && (photo || !version.pictures[0]) ? design : null;
				const file = slicedFile(model, item.fileId ?? print?.local?.fileId, item.sliced);
				const isOpening = model.queueAction?.kind === "reprint";
				return printPage(h, {
					id: item.id,
					label: printName(item, designs),
					subject: {
						name: printName(item, designs),
						design: version ? design : null,
						picture: (!record && item.picture) || (version?.pictures[0] ?? null),
						isDeleted: !!design && !version && AsyncResult.isSuccess(h.queries.designs),
					},
					isLoading: AsyncResult.isInitial(h.queries.designs),
					photo,
					gcode: file?.gcode,
					state: item.state,
					status: sticker(h, item),
					news: [
						item.state === "printing" &&
							Progress(h, {
								key: item.id,
								props: { value: item.progress },
								view: (bar) =>
									bar
										.root(h.div.class("progress inline").attr("aria-label", "Print progress"))
										.children(bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))), bar.value(h.span)),
							}),
						item.note && h.p.class("item-note").children(PrintNote(h, item.note, item.code)),
					],
					essentials: [
						[
							item.state === "printing" ? "Time left" : isEnded(item) && item.state !== "unknown" ? "Took" : "Estimate",
							item.minutes !== null && duration(item.minutes),
						],
						["Weight", item.grams !== null && weight(item.grams)],
						["Filament", item.filament],
						["Printer", item.printer],
					],
					next: [
						job && print ? feedback(h, model, job, print) : hasRecord(item) && recordOutcomeCard(h, item),
						(record?.canReprint || opens) &&
							h.div.class("actions").children(
								record?.canReprint &&
									Button(h, {
										props: { disabled: model.queueAction !== null },
										onPress: Message.RequestedQueueAction({ action: { kind: "reprint", record: record.id } }),
									})
										.class("button primary")
										.children(Icon(h, "prints"), isOpening ? "Opening…" : "Reprint"),
								opens &&
									h.a
										.class(record?.canReprint ? "text-button" : "button")
										.attr("href", designHref(opens))
										.children("Open design"),
							),
						record?.canReprint && h.p.class("meta").children("Reprint opens the approval card for the same file. Nothing prints until you approve it."),
					],
					details: [
						["Started", record && date(record.startedAt)],
						[item.state === "unknown" ? "Last checked" : "Ended", isEnded(item) && date(item.at)],
						["Started from", record && (record.outside ? "Outside Brozzle" : "Brozzle")],
						...slicedFacts(file?.sliced, item.filament),
					],
					foot: file && gcodeLink(h, file.gcode, item.title).class("text-button"),
				});
			},
		}),
	),
);
