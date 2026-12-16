// Everything that was sliced, by the agent and in this browser, with its layers.
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { Design, Mode } from "../../src/api.ts";
import { printerStatus } from "./printing.ts";
import { needsPrinterSetup } from "./connections.ts";
import { Layers } from "./layers.ts";
import { PROFILES, FILAMENT_NAMES, type SliceSettings } from "../../src/project.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, duration, Icon, IconLink, weight } from "./ui.ts";
import { newId } from "./insecure.ts";

type H = Html.H<typeof Message.Type>;

const MODES = [
	{ value: "prototype", label: "Prototype", about: "0.28 mm layers, light infill" },
	{ value: "standard", label: "Standard", about: "0.20 mm layers" },
	{ value: "production", label: "Production", about: "0.08 mm layers, 4 walls" },
] as const satisfies readonly { value: Mode; label: string; about: string }[];
const modeName = (mode: Mode) => MODES.find(({ value }) => value === mode)!.label;

type Job = {
	id: string;
	title: string;
	design: { id: string; version: number } | null;
	mode: Mode;
	profile: string;
	filament: string;
	status: "slicing" | "done" | "failed";
	stage: string | null;
	progress: number | null;
	minutes: number | null;
	grams: number | null;
	/** Its G-code, when there is any. */
	gcode: string | null;
	file: string;
	warnings: readonly string[];
	error: string | undefined;
	/** The agent's, already in the print library. */
	libraryFileId: number | null;
};

const jobs = ({ slices, ownSlices }: StudioModel): Job[] => [
	...ownSlices.map(
		({ id, design, name, settings, status, stage, progress, result, error }): Job => ({
			id,
			title: `${name} v${design.version}`,
			design,
			mode: settings.mode,
			profile: settings.profile,
			filament: `Bambu ${settings.filament}${settings.supports ? ", supports" : ""}`,
			status,
			stage,
			progress,
			minutes: result?.minutes ?? null,
			grams: result?.grams ?? null,
			gcode: result?.gcode ?? null,
			file: `${name} v${design.version}`,
			warnings: result?.warnings ?? [],
			error,
			libraryFileId: null,
		}),
	),
	...slices.map(
		({ error, libraryFileId, ...slice }): Job => ({
			...slice,
			title: slice.agent ? `${slice.file} · ${slice.agent}` : slice.file,
			gcode: libraryFileId === null ? null : `api/gcode/${libraryFileId}`,
			warnings: [],
			error,
			libraryFileId,
		}),
	),
];

export const running = (model: StudioModel) => jobs(model).filter(({ status }) => status === "slicing");

const form = (h: H, designs: readonly Design[], id: string, v: number | undefined, settings: SliceSettings) => {
	const design = designs.find((design) => design.id === id);
	if (!design) return Blank(h, "Design missing", "This design is gone.");
	const printer = PROFILES[settings.profile];
	const materials = FILAMENT_NAMES.filter((name) => printer.filaments[name]);
	const version = design.versions.find(({ number }) => number === v) ?? design.versions[0]!;
	return h.section.class("slice-form").attr("aria-label", "Prepare a print").children(
		h.p.class("prepare-intro").children("Check the layers, print time and material before you queue a print."),
		h.label.class("field").children(
			"Design",
			h.select
				.value(design.id)
				.on("change", ({ value }) => Message.SelectedSliceDesign({ design: value }))
				.children(designs.map((other) => h.option.key(other.id).attrs({ value: other.id, selected: other === design ? "" : undefined }).children(`${other.name} v${other === design ? version.number : other.versions[0]!.number}`))),
		),
		h.p.class("meta").children(settings.profile, " · ", printer.filaments[settings.filament]!.split(" @")[0]),
		h.div.class("field").children(
			h.span.attr("id", "quality").children("Quality"),
			ToggleGroup(h, {
				props: { value: [settings.mode], items: MODES.map(({ value }) => ({ value })) },
				onEmit: ({ value: [value] }) => {
					const mode = MODES.find((mode) => mode.value === value);
					return mode && Message.ChangedSliceSettings({ settings: { mode: mode.value } });
				},
				view: (group) => group.root(h.div.class("choice").attr("aria-labelledby", "quality")).children(MODES.map(({ value, label }) => group.item({ element: h.button.key(value), value }).children(label))),
			}),
			h.p.class("meta").children(settings.mode === "prototype" && printer.draft ? "0.24 mm layers, light infill" : MODES.find(({ value }) => value === settings.mode)!.about),
		),
		h.div.class("field").children(
			h.span.attr("id", "filament").children("Filament"),
			ToggleGroup(h, {
				props: { value: [settings.filament], items: materials.map((value) => ({ value })) },
				onEmit: ({ value: [value] }) => {
					const filament = materials.find((name) => name === value);
					return filament && Message.ChangedSliceSettings({ settings: { filament } });
				},
				view: (group) => group.root(h.div.class("choice").attr("aria-labelledby", "filament")).children(materials.map((value) => group.item({ element: h.button.key(value), value }).children(value))),
			}),
		),
		h.label.class("check").children(
			h.input.attrs({ type: "checkbox" }).checked(settings.supports).on("change", () => Message.ChangedSliceSettings({ settings: { supports: !settings.supports } })),
			"Supports",
		),
		Button(h, { onPress: Message.ClickedSlice({ id: newId(), design: design.id, version: version.number, name: design.name, stl: version.stl }) })
			.class("button primary")
			.children(Icon(h, "slicing"), "Prepare"),
	);
};

const detail = (h: H, job: Job, { engines, connected }: Setup, connection: StudioModel["connection"]) => {
	const needsSetup = needsPrinterSetup(connection?.step);
	const attention = printerStatus(connection) === "attention";
	const available = connection?.step === "ready" && connection.printers.some(p => p.state !== "offline" && !p.problem);
	const ask = job.libraryFileId !== null
		? `Queue ${job.file} (library file ${job.libraryFileId}) for later. Leave it on hold.`
		: job.design && `Queue ${job.title} (${job.design.id}) for later using ${job.profile}, ${job.mode}, ${job.filament}. Leave it on hold.`;
	return h.section.class("slice-detail").attrs({ "aria-label": job.title, "data-status": job.status }).children(
		h.header.children(
			h.h2.children(job.design ? h.a.attr("href", AppRoute.Design.href({ params: { id: job.design.id }, search: { v: job.design.version } })).children(job.title) : job.title),
			h.p.class("meta").children(h.span(modeName(job.mode)), h.span(job.filament), h.span(job.profile)),
		),
		job.status === "slicing" &&
			Progress(h, {
				key: job.id,
				props: { value: job.progress, valueText: job.stage ?? "Starting" },
				view: (bar) =>
					bar.root(h.div.class("progress").attr("aria-label", "Slicing progress")).children(
						h.p(h.span(job.stage ?? "Starting"), job.progress !== null && h.strong(`${Math.round(job.progress)}%`)),
						bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))),
					),
			}),
		job.status === "failed" && h.p.class("problem").attr("role", "alert").children(job.error ?? "The slicing failed."),
		job.minutes !== null && job.grams !== null && h.dl.class("figures").children(h.div(h.dt("Time"), h.dd(duration(job.minutes))), h.div(h.dt("Weight"), h.dd(weight(job.grams)))),
		job.warnings.length > 0 && h.p.class("warning").children(Icon(h, "alert"), job.warnings.join(" ")),
		job.gcode && Layers(h, { key: job.gcode, props: { gcode: job.gcode } }),
		job.gcode &&
			h.div.class("actions").children(
				h.a.class("button").attrs({ href: job.gcode, download: `${job.file}.gcode` }).children(Icon(h, "download"), "G-code"),
				// Opens a draft. The user decides whether to send it.
				connected && (needsSetup || attention) &&
					h.a.class("button").attr("href", AppRoute.Connections.href()).children(Icon(h, "prints"), needsSetup ? "Connect a printer" : "Check printer"),
				available && ask && !(job.design && isLocal(job.design.id)) && Button(h, { onPress: Message.ClickedDiscuss({ text: ask }) }).class("button primary").children(Icon(h, "chat"), "Ask to queue"),
			),
		job.gcode?.startsWith("blob:") &&
			engines.slicer &&
			h.p.class("credit").children("Sliced here by ", h.a.attrs({ href: engines.slicer.source, target: "_blank", rel: "noopener noreferrer" }).children(`${engines.slicer.name} ${engines.slicer.version}`), `, ${engines.slicer.license}`),
	);
};

const previewList = (h: H, all: Job[], shown?: Job) =>
	all.length > (shown ? 1 : 0) && h.section.class("previews").children(
		h.h2("Print previews"),
		h.ol.class("jobs").attr("aria-label", "Print previews").children(
			all.map((job) =>
				h.li.key(job.id).children(
					h.a.attrs({ href: AppRoute.Slicing.href({ search: { job: job.id } }), "aria-current": job === shown ? "true" : undefined }).children(
						job.status === "slicing" ? h.span.class("spinner") : Icon(h, job.status === "failed" ? "alert" : "check"),
						h.span.class("jobs-title").children(job.title),
						h.span.class("meta").children(job.status === "slicing" ? `${Math.round(job.progress ?? 0)}%` : job.minutes !== null ? `${duration(job.minutes)}, ${weight(job.grams ?? 0)}` : "Failed"),
					),
				),
			),
		),
	);

export const previews = (h: H, model: StudioModel) => previewList(h, jobs(model));

export const slicingView = StudioDef.fragment((h, model: StudioModel, setup: Setup, search: { design?: string | undefined; v?: number | undefined; job?: string | undefined }) => {
	const all = jobs(model);
	const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
	const first = setup.engines.slicer && designs[0]?.id;
	const selected = setup.engines.slicer && (search.design ?? (!search.job ? first : undefined));
	const shown = search.job ? all.find(({ id }) => id === search.job) : selected ? undefined : all[0];
	const loading = AsyncResult.isInitial(h.queries.designs);
	return h.main.class("page slicing").children(
		h.header.class("bar").children(
			IconLink(h, { icon: "back", label: "Printing", href: AppRoute.Prints.href() }),
			h.h1.class("tag").children(shown ? "Print preview" : "Add item"),
		),
		shown ? detail(h, shown, setup, model.connection)
			: search.job ? Blank(h, "Preview unavailable", "Open the saved design to prepare another preview.", [
				h.a.class("button").attr("href", AppRoute.Slicing.href()).children("Add item"),
			])
			: loading ? h.div.attrs({ "aria-busy": "true", "aria-label": "Loading designs" })
			: selected ? form(h, designs, selected, search.v, model.sliceSettings)
			: !designs.length ? Blank(h, "No designs yet", "Create or open a design to preview its layers and estimate print time.", [
				h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Go to designs"),
			])
			: Blank(h, "No previews yet", setup.connected ? "Ask for a print or an estimate in chat." : "This page has no slicer."),
		previewList(h, all, shown),
	);
});
