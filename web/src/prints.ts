import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { Alert, Board, BoardItem, Design, Print, Printer } from "../../src/api.ts";
import { refOf, subjectOf } from "../../src/design-name.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { LiveCamera } from "./camera.ts";
import { outcomeCard, outcomeLabels, recordOutcomeCard } from "./outcome.ts";
import { gcodeLink, printPage, slicedFacts, slicedFile } from "./print-page.ts";
import { needsAttention, printName, printPicture, printerStatus } from "./printing.ts";
import { AppRoute, type Column, Message, StudioDef, type StudioModel } from "./studio.ts";
import { crumbs, PageHeader, wayBack } from "./trail.ts";
import { Actions, Blank, date, duration, Failed, Icon, IconButton, IconLink, Picture, PrintNote, plannedPause, weight } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const COLUMNS = [
	{ value: "planned", label: "Queue", blank: "Nobody’s in line." },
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

const designHref = (design: NonNullable<BoardItem["design"]>) =>
	AppRoute.Design.href({ params: { id: design.id }, search: { v: design.version, plate: design.plate } });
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

const printState = (h: H, { halted, state }: BoardItem) =>
	halted
		? h.span
				.class("print-state")
				.attr("data-state", halted === "error" ? "failed" : "held")
				.children(halted === "error" ? "Error" : "Paused")
		: h.span.class("print-state").attr("data-state", state).children(STATE[state]);

const printItem = (
	h: H,
	item: BoardItem,
	model: StudioModel,
	designs: readonly Design[],
	{ job, older = false, reviewPrimary = false }: { job?: string | undefined; older?: boolean; reviewPrimary?: boolean } = {},
) => {
	const print = job ? model.prints[job] : undefined;
	const outcome = job && print ? feedback(h, model, job, print) : hasRecord(item) && recordOutcomeCard(h, item);
	const savedOutcome = print ? print.finished?.outcome : item.record?.outcome;
	const queueItemId = Number(item.id.replace(/^queue-/, ""));
	const reviewing = model.queueAction?.kind === "review" && model.queueAction.queueItemId === queueItemId;
	const name = printName(item, designs);
	const heading = title(h, name, item.design, isEnded(item) || item.fileId !== undefined ? item.id : undefined);
	const status = printState(h, item);
	const row = (older ? h.div : h.li)
		.key(item.id)
		.class("item")
		.children(
			Picture(h, printPicture(item, designs)),
			h.div.class("item-text").children(
				!older && heading,
				h.p.class("meta").children(
					!older && (item.state !== "printing" || item.halted) && status,
					item.printer && h.span(item.printer),
					// A paused print's time doesn't run, as on the printer panel.
					item.minutes !== null && !item.halted && h.span(item.state === "printing" ? `${duration(item.minutes)} left` : duration(item.minutes)),
					(item.grams !== null || item.filament) &&
						h.span.class("print-material").children(item.grams !== null && h.span(weight(item.grams)), item.filament && h.span(item.filament)),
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
						.class("button review-print", reviewPrimary && "primary")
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
						title(h, facts.file, local?.source ? refOf(local.source) : null),
						h.p.class("meta").children([facts.printer, local?.material ?? facts.filament, date(finished!.at)].join(" · ")),
						feedback(h, model, job, print),
					);
			}),
		),
	);
});

function doing(printer: Printer) {
	if (needsAttention(printer)) return printer.state === "offline" ? "Offline" : printer.state === "busy" ? "Error" : "Can't print";
	if (printer.job?.paused) return "Paused";
	return printer.state === "busy" ? "Printing" : "Ready";
}

const printers = (h: H, { connection }: StudioModel, board: Board | null) => {
	const status = printerStatus(connection);
	if (!connection || !status) return undefined;
	return h.section
		.class("printer-panel")
		.attrs({ "aria-label": "Printers", "data-state": status })
		.children(
			IconLink(h, { icon: "settings", label: status === "attention" ? "Fix in Settings" : "Printer settings", href: AppRoute.Printer.href() }),
			connection.problem && !connection.printers.length && h.p.class("printer-problem").children(connection.problem),
			h.ul.children(
				connection.printers.map((printer) => {
					const { name, model, job, nozzle, amsSpools } = printer;
					// The live row already shows time and progress once the job reaches the board.
					const summary = !printer.problem && !board?.printing.some((item) => item.printerId === printer.id) && job;
					const facts = [
						model && model !== name && model,
						nozzle && `${nozzle} mm nozzle`,
						amsSpools && `${amsSpools} AMS spool${amsSpools === 1 ? "" : "s"}`,
					].filter(Boolean);
					return h.li.key(String(printer.id)).children(
						h.img.attrs({ src: model === "P1S" ? "/p1s.svg" : "/printer.svg", alt: "", width: "88", height: "88" }),
						h.div.children(
							h.h2.children(h.strong(name)),
							h.p
								.class("machine-state")
								.attr("data-state", needsAttention(printer) ? "failed" : job?.paused ? "held" : printer.state)
								.children(
									h.span(doing(printer)),
									summary && summary.progress !== null && h.span(`${summary.progress}%`),
									summary && !summary.paused && summary.minutesLeft !== null && h.span(`${duration(summary.minutesLeft)} left`),
								),
							facts.length > 0 && h.p.class("meta").children(facts.join(" · ")),
							printer.problem && h.p.class("printer-problem").children(printer.problem),
						),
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
					.class("print-state")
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
					.attrs({ href: AppRoute.Slicing.href(), "aria-label": "New print", title: "New print" })
					.children(Icon(h, "plus"), h.span.class("bar-action-label").children("New print")),
			),
		model.queueError && h.p.class("problem").attr("role", "alert").children(model.queueError),
		model.alerts.length > 0 &&
			h.div.class("watch-alerts").children(
				model.alertError && h.p.class("problem").attr("role", "alert").children(model.alertError),
				model.alerts.map((alert) => alertCard(h, alert, model)),
			),
		printers(
			h,
			model,
			AsyncResult.getOrElse(h.queries.board, () => null),
		),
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
					onFailure: () => Failed(h, "Couldn’t load your prints.", Message.ClickedReload()),
					onSuccess: ({ value: board }) => {
						const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
						const finished = finishedJobs(model);
						const reviewPrimary = !model.alerts.some((alert) => alert.state === "open") && !board.printing.some((item) => item.halted === "planned");
						const items: Record<Column, ReturnType<typeof printItem>[]> = {
							planned: board.planned.map((item) => printItem(h, item, model, designs, { reviewPrimary })),
							done: board.done.map((item, index) => printItem(h, item, model, designs, { job: finished.get(item.id), older: index > 0 })),
						};
						const shown = model.column === "done" ? "done" : "planned";
						return h.div.class("board").children(
							board.printing.length > 0 &&
								h.section
									.class("column running")
									.attr("aria-label", "Printing")
									.children(h.h2("In progress"), h.ul.children(board.printing.map((item) => printItem(h, item, model, designs)))),

							ToggleGroup(h, {
								props: { value: [shown], items: COLUMNS.map(({ value }) => ({ value })) },
								onEmit: ({ value: [value] }) => {
									const column = COLUMNS.find((column) => column.value === value);
									return column && Message.ToggledColumn({ column: column.value });
								},
								view: (group) =>
									group
										.root(h.div.class("column-picker").attr("aria-label", "Prints"))
										.children(
											COLUMNS.map(({ value, label }) =>
												group.item({ element: h.button.key(value), value }).children(label, h.span(String(items[value].length))),
											),
										),
							}),
							COLUMNS.map(({ value, label, blank }) =>
								h.section
									.key(value)
									.class("column", value, value === shown && "shown")
									.attr("aria-label", label)
									.children(
										h.h2.children(label, h.span(String(items[value].length))),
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
		PageHeader(h, {
			back: wayBack(
				model,
				AsyncResult.getOrElse(h.queries.designs, () => []),
				AppRoute.Prints(),
			),
			of: crumbs.printing(),
			title: "Print job",
		}),
		model.queueError && h.p.class("problem").attr("role", "alert").children(model.queueError),
		AsyncResult.match(h.queries.board, {
			onInitial: () => h.div.attrs({ "aria-busy": "true", "aria-label": "Loading the print" }),
			onFailure: () => Failed(h, "Couldn’t load this print job.", Message.ClickedReload()),
			onSuccess: ({ value: board }) => {
				const item = board.done.find((one) => one.id === id) ?? board.printing.find((one) => one.id === id) ?? board.planned.find((one) => one.id === id);
				if (!item) return Blank(h, "prints", "Print job missing", "It was deleted, or the link is wrong.");
				const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
				const job = finishedJobs(model).get(item.id);
				const print = job ? model.prints[job] : undefined;
				const { record, design } = item;
				const subject = subjectOf(
					item.title,
					design,
					AsyncResult.getOrElse(h.queries.designs, () => null),
				);
				const photo = record && item.picture;
				// The design's picture opens it, unless the photo of the print or nothing stands in its place.
				const opens = photo || subject.picture === null ? subject.design : null;
				const file = slicedFile(model, item.fileId ?? print?.local?.fileId, item.sliced);
				const isOpening = model.queueAction?.kind === "reprint";
				return printPage(h, {
					id: item.id,
					label: printName(item, designs),
					subject: { ...subject, name: printName(item, designs), picture: (!record && item.picture) || subject.picture },
					isLoading: AsyncResult.isInitial(h.queries.designs),
					photo,
					gcode: file?.gcode,
					state: item.state,
					status: printState(h, item),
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
							Actions(
								h,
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
