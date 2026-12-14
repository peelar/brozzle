import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Progress, ToggleGroup } from "effect/ui/kit";
import type { BoardItem, Design } from "../../src/api.ts";
import { isBroken, needsPrinterSetup } from "./connections.ts";
import { AppRoute, type Column, Message, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, date, duration, Failed, Icon, IconButton, Picture, weight } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const COLUMNS = [
	{ value: "designing", label: "Designing", blank: "No half-finished ideas. Suspicious." },
	{ value: "planned", label: "Planned", blank: "The queue is empty." },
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

const printItem = (h: H, item: BoardItem) =>
	h.li.key(item.id).class("item").children(
		Picture(h, item.picture),
		h.div.class("item-text").children(
			title(h, item.title, item.design),
			h.p.class("meta").children(
				h.span.class("sticker").attr("data-state", item.state).children(STATE[item.state]),
				item.minutes !== null && h.span(duration(item.minutes)),
				item.grams !== null && h.span(weight(item.grams)),
				item.filament && h.span(item.filament),
				!["held", "queued", "printing"].includes(item.state) && h.span(date(item.at)),
			),
			item.note && h.p.class("item-note").children(item.note),
			item.state === "printing" &&
				Progress(h, {
					key: item.id,
					props: { value: item.progress },
					view: (bar) =>
						bar.root(h.div.class("progress inline").attr("aria-label", "Print progress")).children(
							bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))),
							bar.value(h.span),
						),
				}),
		),
		discuss(h, `About the print "${item.title}" (${item.id}): `),
	);

const designItem = (h: H, design: Design) => {
	const { number, pictures, createdAt } = design.versions[0]!;
	return h.li.key(design.id).class("item").children(
		Picture(h, pictures[0]),
		h.div.class("item-text").children(
			title(h, design.name, { id: design.id, version: number }),
			h.p.class("meta").children(h.span.class("sticker").children(`v${number}`), h.span(date(createdAt))),
		),
		discuss(h, `About ${design.name} v${number} (${design.id}): `),
	);
};

export const printsView = StudioDef.fragment((h, model: StudioModel) =>
	h.main.class("page wide").children(
		h.header.class("bar").children(h.h1.class("tag").children("Prints")),
		model.connection && isBroken(model.connection) &&
			h.a.class("job-link").attr("href", AppRoute.Connections.href()).children(
				Icon(h, "alert"),
				h.span.class("job-link-text").children(h.strong("The printer isn't connected"), h.span.class("meta").children(model.connection.problem ?? "Check your printer connection.")),
				Icon(h, "next"),
			),
		needsPrinterSetup(model.connection?.step) ? Blank(h, "No printer yet", "Prints show up here once one is connected.", [
			h.a.class("button primary").attr("href", AppRoute.Connections.href()).children("Connect a printer"),
		]) : AsyncResult.match(h.queries.board, {
			onInitial: () => h.div.class("board").attrs({ "aria-busy": "true", "aria-label": "Loading prints" }),
			onFailure: () => Failed(h, "The printer's queue couldn't be loaded.", Message.ClickedReload()),
			onSuccess: ({ value: board }) => {
				const onBoard = new Set([...board.planned, ...board.printing, ...board.done].map(({ design }) => design?.id));
				const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
				const items: Record<Column, ReturnType<typeof printItem>[]> = {
					designing: designs.filter(({ id }) => !onBoard.has(id)).map((design) => designItem(h, design)),
					planned: board.planned.map((item) => printItem(h, item)),
					printing: board.printing.map((item) => printItem(h, item)),
					done: board.done.map((item) => printItem(h, item)),
				};
				const shown = model.column ?? (["printing", "planned", "designing", "done"] as const).find((column) => items[column].length > 0) ?? "planned";
				return h.div.class("board").children(
					ToggleGroup(h, {
						props: { value: [shown], items: COLUMNS.map(({ value }) => ({ value })) },
						onEmit: ({ value: [value] }) => {
							const column = COLUMNS.find((column) => column.value === value);
							return column && Message.ToggledColumn({ column: column.value });
						},
						view: (group) =>
							group.root(h.div.class("column-picker").attr("aria-label", "Column")).children(
								COLUMNS.map(({ value, label }) =>
									group
										.item({ element: h.button.key(value), value })
										.children(h.span.class("stencil").children(String(items[value].length)), label),
								),
							),
					}),
					COLUMNS.map(({ value, label, blank }) =>
						h.section.key(value).class("column", value === shown && "shown").attr("aria-label", label).children(
							h.h2.class("stencil").children(label, h.span(String(items[value].length))),
							items[value].length > 0 ? h.ul.children(items[value]) : h.p.class("column-blank").children(blank),
						),
					),
				);
			},
		}),
	),
);
