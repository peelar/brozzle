import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { Design, DirectPrinter, Mode, Slice } from "../../src/api.ts";
import { printerStatus } from "./printing.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { Compare } from "./compare.ts";
import { stripUrl } from "./fit.ts";
import { Layers } from "./layers.ts";
import { PROFILES, FILAMENT_NAMES } from "../../src/project.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, duration, Icon, IconLink, Preflight, weight } from "./ui.ts";
import { newId } from "./insecure.ts";

type H = Html.H<typeof Message.Type>;

const MODES = [
	{ value: "prototype", label: "Prototype", about: "0.28 mm layers, light infill" },
	{ value: "standard", label: "Standard", about: "0.20 mm layers" },
	{ value: "production", label: "Production", about: "0.08 mm layers, 4 walls" },
] as const satisfies readonly { value: Mode; label: string; about: string }[];
const modeName = (mode: Mode) => MODES.find(({ value }) => value === mode)!.label;

type Job = {
	fit?: string;
	direct?: Slice["direct"];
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
	gcode: string | null;
	file: string;
	warnings: readonly string[];
	error: string | undefined;
};

const jobs = ({ slices, ownSlices }: StudioModel): Job[] => [
	...ownSlices.map(({ id, design, name, fit, settings, status, stage, progress, result, error }): Job => ({
		id,
		...(fit && { fit }),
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
	})),
	...slices.map(({ error, libraryFileId, ...slice }): Job => ({
		...slice,
		title: slice.direct ? slice.direct.title : slice.agent ? `${slice.file} · ${slice.agent}` : slice.file,
		gcode: libraryFileId === null ? null : `api/gcode/${libraryFileId}`,
		// This flow never requests a timelapse.
		warnings: slice.warnings ?? [...new Set(slice.direct?.warnings)].filter((w) => w !== "not_support_traditional_timelapse"),
		error,
	})),
];

const form = (
	h: H,
	designs: readonly Design[],
	id: string,
	v: number | undefined,
	model: StudioModel,
	targets: readonly DirectPrinter[],
	loading: boolean,
	browser: Setup["engines"]["slicer"],
	fit?: string,
) => {
	const design = designs.find((design) => design.id === id);
	if (!design) return Blank(h, "Design missing", "This design is gone.");
	const choices = isLocal(id) ? [] : targets;
	const target = model.targetPrinter === null ? choices[0] : choices.find((p) => p.id === model.targetPrinter);
	const settings = model.sliceSettings;
	const profile = target?.profile ?? settings.profile;
	const printer = PROFILES[profile]!;
	const materials = FILAMENT_NAMES.filter((name) => printer.filaments[name]);
	const filament = materials.includes(settings.filament) ? settings.filament : materials[0]!;
	const version = design.versions.find(({ number }) => number === v) ?? design.versions[0]!;
	const strip = design.fits?.find((f) => f.id === fit && f.version === version.number);
	if (fit !== undefined && !strip) return Blank(h, "Fit test unavailable", "Open the saved design to choose a strip.");
	const name = strip ? `Fit strip · ${design.name}` : design.name;
	return h.section
		.class("slice-form")
		.attr("aria-label", "Prepare a print")
		.children(
			strip
				? h.div.children(h.h2(name), h.p.class("meta").children(`v${version.number} · ${strip.widths.join(" / ")} mm · Upright`))
				: h.label.class("field").children(
						"Design",
						h.select
							.value(design.id)
							.on("change", ({ value }) => Message.SelectedSliceDesign({ design: value }))
							.children(
								designs.map((other) =>
									h.option
										.key(other.id)
										.attrs({ value: other.id, selected: other === design ? "" : undefined })
										.children(`${other.name} v${other === design ? version.number : other.versions[0]!.number}`),
								),
							),
					),
			choices.length > 0 &&
				h.label.class("field").children(
					"Printer",
					h.select
						.value(String(target?.id ?? 0))
						.on("change", ({ value }) => Message.SelectedTarget({ printer: Number(value) }))
						.children(
							choices.map((p) => h.option.key(String(p.id)).attr("value", String(p.id)).children(p.name)),
							browser && h.option.attr("value", "0").children("Preview only"),
						),
				),
			h.p.class("meta").children(profile, " · ", printer.filaments[filament]!.split(" @")[0]),
			isLocal(id) && targets.length > 0 && h.p.class("meta").children("Save this design to the studio to queue a print."),
			h.div.class("field").children(
				h.span.attr("id", "quality").children("Quality"),
				ToggleGroup(h, {
					props: { value: [settings.mode], items: MODES.map(({ value }) => ({ value })) },
					onEmit: ({ value: [value] }) => {
						const mode = MODES.find((mode) => mode.value === value);
						return mode && Message.ChangedSliceSettings({ settings: { mode: mode.value } });
					},
					view: (group) =>
						group
							.root(h.div.class("choice").attr("aria-labelledby", "quality"))
							.children(MODES.map(({ value, label }) => group.item({ element: h.button.key(value), value }).children(label))),
				}),
				h.p
					.class("meta")
					.children(
						settings.mode === "prototype" && printer.draft ? "0.24 mm layers, light infill" : MODES.find(({ value }) => value === settings.mode)!.about,
					),
			),
			h.div.class("field").children(
				h.span.attr("id", "filament").children("Filament"),
				ToggleGroup(h, {
					props: { value: [filament], items: materials.map((value) => ({ value })) },
					onEmit: ({ value: [value] }) => {
						const filament = materials.find((name) => name === value);
						return filament && Message.ChangedSliceSettings({ settings: { filament } });
					},
					view: (group) =>
						group
							.root(h.div.class("choice").attr("aria-labelledby", "filament"))
							.children(materials.map((value) => group.item({ element: h.button.key(value), value }).children(value))),
				}),
			),
			h.label.class("check").children(
				h.input
					.attrs({ type: "checkbox" })
					.checked(settings.supports)
					.on("change", () => Message.ChangedSliceSettings({ settings: { supports: !settings.supports } })),
				"Supports",
			),
			strip &&
				browser &&
				Compare(h, {
					key: JSON.stringify([strip.id, profile, filament, settings.mode, settings.supports]),
					props: { strip: stripUrl(strip.id), whole: version.stl, engine: browser, settings: { ...settings, profile, filament } },
				}),
			Button(h, {
				props: { disabled: loading || (!target && !browser) || model.queueAction !== null },
				onPress: target
					? Message.RequestedQueueAction({
							action: {
								kind: "prepare",
								...(strip && { fit: strip.id }),
								request: newId(),
								design: design.id,
								version: version.number,
								printer: target.id,
								mode: settings.mode,
								filament,
								supports: settings.supports,
							},
						})
					: Message.ClickedSlice({
							id: newId(),
							design: design.id,
							version: version.number,
							name,
							...(strip && { fit: strip.id }),
							stl: strip ? stripUrl(strip.id) : version.stl,
						}),
			})
				.class("button primary")
				.children(Icon(h, "slicing"), "Prepare"),
		);
};

const detail = (h: H, job: Job, { engines, connected }: Setup, model: StudioModel, targets: readonly DirectPrinter[]) => {
	const { direct, design } = job;
	const needsSetup = printerCapabilities(model.connection?.step).setup;
	const attention = printerStatus(model.connection) === "attention";
	const printer = targets.find((p) => p.id === direct?.printer);
	const trays = printer?.trays.filter((t) => t.type === direct?.material) ?? [];
	const tray = trays.find((t) => t.id === model.selectedTray) ?? (trays.length === 1 ? trays[0] : undefined);
	const queued = direct?.queueItemId !== undefined;
	const adding = model.queueAction?.kind === "add" && model.queueAction.slice === job.id;
	const prepare =
		design && !isLocal(design.id) && AppRoute.Slicing.href({ search: { design: design.id, v: design.version, ...(job.fit && { fit: job.fit }) } });
	return h.section
		.class("slice-detail")
		.attrs({ "aria-label": job.title, "data-status": job.status })
		.children(
			h.header.children(
				h.h2.children(
					job.design
						? h.a.attr("href", AppRoute.Design.href({ params: { id: job.design.id }, search: { v: job.design.version } })).children(job.title)
						: job.title,
				),
				h.p.class("meta").children(direct && h.span(direct.name), h.span(modeName(job.mode)), h.span(direct?.material ?? job.filament), h.span(job.profile)),
			),
			job.status === "slicing" &&
				Progress(h, {
					key: job.id,
					props: { value: job.progress, valueText: job.stage ?? "Starting" },
					view: (bar) =>
						bar
							.root(h.div.class("progress").attr("aria-label", "Slicing progress"))
							.children(
								h.p(h.span(h.strong("Slicing"), job.stage && ` · ${job.stage}`), job.progress !== null && h.strong(`${Math.round(job.progress)}%`)),
								bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))),
							),
				}),
			job.status === "failed" &&
				h.p
					.class("problem")
					.attr("role", "alert")
					.children(job.error ?? "The slicing failed."),
			job.minutes !== null &&
				job.grams !== null &&
				h.dl.class("figures").children(h.div(h.dt("Time"), h.dd(duration(job.minutes))), h.div(h.dt("Weight"), h.dd(weight(job.grams)))),
			Preflight(h, job.warnings),
			job.gcode && Layers(h, { key: job.gcode, props: { gcode: job.gcode } }),
			job.gcode &&
				!queued &&
				trays.length > 1 &&
				h.label.class("field").children(
					"Spool",
					h.select
						.value(String(tray?.id ?? ""))
						.on("change", ({ value }) => Message.SelectedTray({ tray: Number(value) }))
						.children(
							h.option.attrs({ value: "", disabled: "" }).children("Choose a spool"),
							trays.map((t) => h.option.key(String(t.id)).attr("value", String(t.id)).children([t.name, t.type, t.color].filter(Boolean).join(" · "))),
						),
				),
			job.gcode && direct && !queued && printer && h.p.class("meta").children("The job stays on hold until you approve it."),
			job.gcode &&
				// The queue comes first when the job can go there or has. Otherwise the file is the result.
				h.div.class("actions").children(
					queued
						? h.a.class("button primary").attr("href", AppRoute.Prints.href()).children(Icon(h, "prints"), "View queue")
						: direct &&
								printer &&
								Button(h, {
									props: { disabled: model.queueAction !== null || (trays.length > 1 && !tray) },
									onPress: Message.RequestedQueueAction({ action: { kind: "add", request: newId(), slice: job.id, ...(tray && { tray: tray.id }) } }),
								})
									.class("button primary")
									.children(Icon(h, "plus"), adding ? "Adding…" : "Add to queue"),
					h.a
						.class("button", !queued && !(direct && printer) && "primary")
						.attrs({ href: job.gcode, download: `${job.file}.gcode` })
						.children(Icon(h, "download"), "G-code"),
					!queued &&
						!(direct && printer) &&
						(connected && (needsSetup || attention)
							? h.a
									.class("button")
									.attr("href", AppRoute.Printer.href())
									.children(Icon(h, "prints"), needsSetup ? "Connect a printer" : "Check printer")
							: prepare && targets.length > 0 && h.a.class("button").attr("href", prepare).children(Icon(h, "prints"), "Prepare for printer")),
				),
			job.gcode?.startsWith("blob:") &&
				engines.slicer &&
				h.p
					.class("credit")
					.children(
						"Sliced here by ",
						h.a
							.attrs({ href: engines.slicer.source, target: "_blank", rel: "noopener noreferrer" })
							.children(`${engines.slicer.name} ${engines.slicer.version}`),
						`, ${engines.slicer.license}`,
					),
		);
};

const previewList = (h: H, all: Job[], shown?: Job) =>
	all.length > (shown ? 1 : 0) &&
	h.section.class("previews").children(
		h.h2("Print previews"),
		h.ol
			.class("jobs")
			.attr("aria-label", "Print previews")
			.children(
				all.map((job) => {
					const slicing = job.status === "slicing";
					const row = slicing
						? h.div
						: h.a.attrs({ href: AppRoute.Slicing.href({ search: { job: job.id } }), "aria-current": job === shown ? "true" : undefined });
					return h.li
						.key(job.id)
						.children(
							row
								.class("preview-row")
								.children(
									slicing ? h.span.class("spinner").attr("aria-hidden", "true") : Icon(h, job.status === "failed" ? "alert" : "check"),
									h.span.class("jobs-title").children(job.title),
									h.span
										.class("meta")
										.children(
											slicing
												? job.progress === null
													? "Slicing…"
													: `Slicing · ${Math.round(job.progress)}%`
												: job.minutes !== null
													? `${duration(job.minutes)}, ${weight(job.grams ?? 0)}`
													: "Failed",
										),
								),
						);
				}),
			),
	);

export const previews = (h: H, model: StudioModel) => previewList(h, jobs(model));

export const slicingView = StudioDef.fragment(
	(
		h,
		model: StudioModel,
		setup: Setup,
		search: { design?: string | undefined; v?: number | undefined; job?: string | undefined; fit?: string | undefined },
	) => {
		const all = jobs(model);
		const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
		const { listTargets } = printerCapabilities(model.connection?.step);
		const targets = listTargets ? AsyncResult.getOrElse(h.queries.targets, () => []) : [];
		const checking =
			setup.connected && (!model.connection || model.connection.step === "checking" || (listTargets && AsyncResult.isInitial(h.queries.targets)));
		const first = designs[0]?.id;
		const selected = (setup.engines.slicer || targets.length) && (search.design ?? (!search.job ? first : undefined));
		const shown = search.job ? all.find(({ id }) => id === search.job) : selected ? undefined : all[0];
		const loading = AsyncResult.isInitial(h.queries.designs);
		const design = shown?.design ?? (search.design ? { id: search.design, version: search.v } : null);
		return h.main.class("page slicing").children(
			h.header.class("bar").children(
				setup.connected
					? IconLink(h, { icon: "back", label: "Printing", href: AppRoute.Prints.href() })
					: IconLink(h, {
							icon: "back",
							label: "Back to the design",
							href: design ? AppRoute.Design.href({ params: { id: design.id }, search: { v: design.version } }) : AppRoute.Open.href(),
						}),
				h.h1.class("tag").children(search.job || shown ? "Print preview" : "Add item"),
			),
			model.queueError && shown?.status !== "failed" && h.p.class("problem").attr("role", "alert").children(model.queueError),
			shown
				? detail(h, shown, setup, model, targets)
				: search.job && model.queueAction?.kind === "prepare"
					? h.p.attr("role", "status").children("Preparing print…")
					: search.job
						? Blank(h, "Preview unavailable", "Open the saved design to prepare another preview.", [
								h.a.class("button").attr("href", AppRoute.Slicing.href()).children("Add item"),
							])
						: loading
							? h.div.attrs({ "aria-busy": "true", "aria-label": "Loading designs" })
							: selected
								? form(h, designs, selected, search.v, model, targets, checking, setup.engines.slicer, search.fit)
								: !designs.length
									? Blank(h, "No designs yet", "Create or open a design to preview its layers and estimate print time.", [
											h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Go to designs"),
										])
									: Blank(
											h,
											"No previews yet",
											setup.connected ? "Check that the studio has a slicer and a supported printer connected." : "This page has no slicer.",
										),
			previewList(h, all, shown),
		);
	},
);
