import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";
import { Button, Progress, ToggleGroup } from "effect/ui/kit";
import type { ColorCost, Design, DesignRef, DirectPrinter, FilamentPreset, Mode, Slice, SpoolUse } from "../../src/api.ts";
import { chooseSpools, colorName, colorsIn, PLAIN, spoolsFor } from "../../src/colors.ts";
import { subjectOf } from "../../src/design-name.ts";
import { printerStatus } from "./printing.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { Compare } from "./compare.ts";
import { stripUrl } from "./fit.ts";
import { gcodeLink, printPage, slicedFacts } from "./print-page.ts";
import { type Filament, PROFILES, FILAMENT_NAMES } from "../../src/project.ts";
import { isLocal } from "./store.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { crumbs, homeOf, PageHeader, wayBack } from "./trail.ts";
import { Blank, duration, Icon, OneFilament, PlateStrip, PrintColors, Swatch, Warnings, weight } from "./ui.ts";
import { versionOf } from "./versions.ts";
import { newId } from "./insecure.ts";

type H = Html.H<typeof Message.Type>;

const MODES = [
	{ value: "prototype", label: "Prototype", about: "0.28 mm layers, light infill" },
	{ value: "standard", label: "Standard", about: "0.20 mm layers" },
	{ value: "production", label: "Production", about: "0.08 mm layers, 4 walls" },
] as const satisfies readonly { value: Mode; label: string; about: string }[];

type Job = {
	fit?: string;
	direct?: Slice["direct"];
	spools?: SpoolUse[];
	colorCost?: ColorCost;
	id: string;
	/** Its name when the design it is of doesn't give it one. */
	title?: string;
	agent?: string;
	design: DesignRef | null;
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
	...ownSlices.map(({ id, design, title, fit, settings, status, stage, progress, result, error }): Job => ({
		id,
		...(fit && { fit }),
		title,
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
		file: title,
		warnings: result?.warnings ?? [],
		error,
	})),
	...slices.map(({ error, libraryFileId, ...slice }): Job => ({
		...slice,
		...(slice.direct && { title: slice.direct.title }),
		gcode: libraryFileId === null ? null : `api/gcode/${libraryFileId}`,
		// This flow never requests a timelapse.
		warnings: slice.warnings ?? [...new Set(slice.direct?.warnings)].filter((w) => w !== "not_support_traditional_timelapse"),
		error,
	})),
];

/** The presets for a material by brand: Bambu's first, and the generic ones last. */
function byVendor(presets: readonly FilamentPreset[]): [string, FilamentPreset[]][] {
	const rank = (vendor: string) => (vendor === "Bambu Lab" ? 0 : vendor === "Generic" ? 2 : 1);
	return [...Map.groupBy(presets, ({ vendor }) => vendor)]
		.map(([vendor, own]): [string, FilamentPreset[]] => [vendor, own.toSorted((a, b) => a.label.localeCompare(b.label))])
		.toSorted(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The preset the person picked, else Bambu's own. An added one leads only for a material without one of Bambu's. */
function presetFor(target: DirectPrinter, material: string, picked: string | null): { preset: FilamentPreset | undefined; presets: FilamentPreset[] } {
	const presets = target.filaments.filter(({ type }) => type === material);
	const find = (wanted: string | null | undefined) => presets.find(({ name }) => name === wanted);
	const preset = find(picked) ?? find(PROFILES[target.profile]!.filaments[material as Filament]) ?? presets.find(({ added }) => added);
	return { preset, presets };
}

const form = (
	h: H,
	designs: readonly Design[],
	id: string,
	v: number | undefined,
	model: StudioModel,
	targets: readonly DirectPrinter[],
	loading: boolean,
	browser: Setup["engines"]["slicer"],
	{ fit, plate: number }: { fit?: string | undefined; plate?: number | undefined },
) => {
	const design = designs.find((design) => design.id === id);
	if (!design) return Blank(h, "designs", "Design missing", "It was deleted, or the link is wrong.");
	const choices = isLocal(id) ? [] : targets;
	const target = model.targetPrinter === null ? choices[0] : choices.find((p) => p.id === model.targetPrinter);
	const settings = model.sliceSettings;
	const profile = target?.profile ?? settings.profile;
	const printer = PROFILES[profile]!;
	const usual: string[] = FILAMENT_NAMES.filter((name) => printer.filaments[name]);
	const materials = [...new Set([...usual, ...(target?.filaments ?? []).filter(({ added }) => added).map(({ type }) => type)])];
	const filament = [model.pickedMaterial, settings.filament].find((name) => name && materials.includes(name)) ?? materials[0]!;
	const { preset, presets } = target ? presetFor(target, filament, model.pickedPreset) : { preset: undefined, presets: [] };
	const version = versionOf(design, v);
	const strip = design.fits?.find((f) => f.id === fit && f.version === version.number);
	if (fit !== undefined && !strip) return Blank(h, "fit", "Fit test unavailable", "Open the saved design to choose a strip.");
	const plate = strip ? undefined : (version.plates?.find((plate) => plate.number === number) ?? version.plates?.[0]);
	const ref: DesignRef = { id: design.id, version: version.number, ...(plate && { plate: plate.number }) };
	const paint = strip ? undefined : (plate ?? version).paint;
	const colors = target && paint ? colorsIn(paint) : [];
	const loaded = target ? spoolsFor(filament, colors.length, target.trays) : [];
	// One spool for several colors is a print in one filament, which has nothing to choose.
	const spools =
		colors.length > 0 && loaded.length >= Math.min(colors.length, 2)
			? chooseSpools(colors, loaded, (color) => model.pickedSpools.find(({ design }) => design === color)?.tray)
			: [];
	const name = strip ? `Fit strip · ${design.name}` : design.name;
	return h.section
		.class("slice-form")
		.attr("aria-label", "Slice a design")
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
										.children(`${other.name} v${other === design ? version.number : versionOf(other).number}`),
								),
							),
					),
			plate &&
				h.div.class("field").children(
					h.span("Plate"),
					PlateStrip(h, version, plate.number, (plate) => Message.SelectedSlicePlate({ design: design.id, version: version.number, plate: plate! })),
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
			h.p.class("meta").children(profile, !target && ` · ${printer.filaments[filament as Filament]!.split(" @")[0]}`),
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
						return filament === undefined ? undefined : Message.PickedMaterial({ material: filament });
					},
					view: (group) =>
						group
							.root(h.div.class(materials.length > 4 ? "choice wraps" : "choice").attr("aria-labelledby", "filament"))
							.children(materials.map((value) => group.item({ element: h.button.key(value), value }).children(value))),
				}),
			),
			preset &&
				h.label.class("field").children(
					"Filament profile",
					h.select
						.key(`${target!.id} ${filament}`)
						.value(preset.name)
						.on("change", ({ value }) => Message.PickedPreset({ preset: value }))
						.children(
							byVendor(presets).map(([vendor, own]) =>
								h.optgroup
									.key(vendor)
									.attr("label", vendor)
									.children(
										own.map(({ name, label }) =>
											h.option
												.key(name)
												.attrs({ value: name, selected: name === preset.name ? "" : undefined })
												.children(label),
										),
									),
							),
						),
				),
			paint &&
				(spools.length
					? h.div
							.class("field")
							.attrs({ role: "group", "aria-labelledby": "colors" })
							.children(
								h.span.attr("id", "colors").children("Colors"),
								h.div.class("spool-choices").children(
									spools.map(({ design: color, tray, color: shown }) =>
										h.div.key(color ?? "").children(
											Swatch(h, color ?? PLAIN),
											h.select
												.attr("aria-label", `Spool for ${color ? colorName(color) : "the rest"}`)
												.value(String(tray))
												.on("change", ({ value }) => Message.PickedSpool({ design: color, tray: Number(value) }))
												.children(
													loaded.map((spool) =>
														h.option
															.key(String(spool.id))
															.attrs({ value: String(spool.id), selected: spool.id === tray ? "" : undefined })
															.children(`${spool.name} · ${colorName(spool.color)}`),
													),
												),
											Swatch(h, shown),
										),
									),
								),
							)
					: [OneFilament(h), colors.length > 1 && h.p.class("meta").children(`To print its colors, load at least two ${filament} spools in the AMS.`)]),
			h.label.class("check").children(
				h.input
					.attrs({ type: "checkbox" })
					.checked(settings.supports)
					.on("change", () => Message.ChangedSliceSettings({ settings: { supports: !settings.supports } })),
				"Supports",
			),
			strip &&
				browser &&
				usual.includes(filament) &&
				Compare(h, {
					key: JSON.stringify([strip.id, profile, filament, settings.mode, settings.supports]),
					props: { strip: stripUrl(strip.id), whole: version.stl, engine: browser, settings: { ...settings, profile, filament: filament as Filament } },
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
								...(plate && { plate: plate.number }),
								printer: target.id,
								mode: settings.mode,
								filament,
								...(preset && { preset: preset.name }),
								supports: settings.supports,
								...(spools.length > 0 && { spools: spools.map(({ design, tray }) => ({ design, tray })) }),
							},
						})
					: Message.ClickedSlice({
							id: newId(),
							design: ref,
							title: plate ? subjectOf("", ref, designs).name : `${name} v${version.number}`,
							...(strip && { fit: strip.id }),
							stl: strip ? stripUrl(strip.id) : (plate ?? version).stl,
						}),
			})
				.class("button primary")
				.children(Icon(h, "slicing"), "Slice"),
		);
};

const detail = (
	h: H,
	job: Job,
	{ engines, connected }: Setup,
	model: StudioModel,
	targets: readonly DirectPrinter[],
	designs: readonly Design[] | null,
	isLoading: boolean,
) => {
	const { direct, design } = job;
	const subject = subjectOf(job.file, design, designs);
	const name = subject.design && !job.fit ? subject.name : (job.title ?? subject.name);
	const needsSetup = printerCapabilities(model.connection?.step).setup;
	const attention = printerStatus(model.connection) === "attention";
	const printer = targets.find((p) => p.id === direct?.printer);
	const trays = printer?.trays.filter((t) => t.type === direct?.material) ?? [];
	const tray = trays.find((t) => t.id === model.selectedTray) ?? (trays.length === 1 ? trays[0] : undefined);
	const filament = direct?.material ?? job.filament.split(" @")[0];
	const queued = direct?.queueItemId !== undefined;
	const adding = model.queueAction?.kind === "add" && model.queueAction.slice === job.id;
	const prepare =
		design &&
		!isLocal(design.id) &&
		AppRoute.Slicing.href({ search: { design: design.id, v: design.version, plate: design.plate, ...(job.fit && { fit: job.fit }) } });
	return printPage(h, {
		id: job.id,
		label: name,
		subject: { ...subject, name, ...(job.fit && { picture: null }) },
		isLoading: isLoading && !job.fit,
		gcode: job.gcode,
		state: job.status,
		news: [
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
		],
		essentials: [
			["Time", job.minutes !== null && duration(job.minutes)],
			["Weight", job.grams !== null && weight(job.grams)],
			["Filament", filament],
			["Printer", direct?.name],
		],
		next: [
			!job.fit && !queued && PrintColors(h, job, subject.isColored),
			Warnings(h, job.warnings),
			job.gcode &&
				!queued &&
				!job.spools &&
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
									props: { disabled: model.queueAction !== null || (!job.spools && trays.length > 1 && !tray) },
									onPress: Message.RequestedQueueAction({
										action: { kind: "add", request: newId(), slice: job.id, ...(!job.spools && tray && { tray: tray.id }) },
									}),
								})
									.class("button primary")
									.children(Icon(h, "plus"), adding ? "Adding…" : "Add to queue"),
					gcodeLink(h, job.gcode, `${job.file}.gcode`).class("button", !queued && !(direct && printer) && "primary"),
					!queued &&
						!(direct && printer) &&
						(connected && (needsSetup || attention)
							? h.a
									.class("button")
									.attr("href", AppRoute.Printer.href())
									.children(Icon(h, "prints"), needsSetup ? "Connect a printer" : "Check printer")
							: prepare && targets.length > 0 && h.a.class("button").attr("href", prepare).children(Icon(h, "prints"), "Slice for printer")),
				),
		],
		details: [...slicedFacts(job, filament), ["Sliced by", job.agent]],
		foot:
			job.gcode?.startsWith("blob:") &&
			engines.slicer &&
			h.p
				.class("credit")
				.children(
					"Sliced here by ",
					h.a.attrs({ href: engines.slicer.source, target: "_blank", rel: "noopener noreferrer" }).children(`${engines.slicer.name} ${engines.slicer.version}`),
					`, ${engines.slicer.license}`,
				),
	});
};

export const slicingView = StudioDef.fragment(
	(
		h,
		model: StudioModel,
		setup: Setup,
		search: { design?: string | undefined; v?: number | undefined; plate?: number | undefined; job?: string | undefined; fit?: string | undefined },
	) => {
		const designs = AsyncResult.getOrElse(h.queries.designs, () => []);
		const { listTargets } = printerCapabilities(model.connection?.step);
		const targets = listTargets ? AsyncResult.getOrElse(h.queries.targets, () => []) : [];
		const checking =
			setup.connected && (!model.connection || model.connection.step === "checking" || (listTargets && AsyncResult.isInitial(h.queries.targets)));
		const first = designs[0]?.id;
		const selected = (setup.engines.slicer || targets.length) && (search.design ?? (!search.job ? first : undefined));
		const shown = search.job ? jobs(model).find(({ id }) => id === search.job) : undefined;
		const loading = AsyncResult.isInitial(h.queries.designs);
		const design = shown?.design ?? (search.design ? { id: search.design, version: search.v, plate: search.plate } : null);
		const parent = setup.connected
			? AppRoute.Prints()
			: design
				? AppRoute.Design({ params: { id: design.id }, search: { v: design.version, plate: design.plate } })
				: homeOf(null);
		return h.main.class("page slicing").children(
			PageHeader(h, {
				back: wayBack(model, designs, parent),
				of: setup.connected
					? crumbs.printing()
					: crumbs.design(
							null,
							designs.find(({ id }) => id === design?.id),
							design?.version,
						),
				title: search.job ? "Print job" : "New print",
			}),
			model.queueError && shown?.status !== "failed" && h.p.class("problem").attr("role", "alert").children(model.queueError),
			shown
				? detail(
						h,
						shown,
						setup,
						model,
						targets,
						AsyncResult.getOrElse(h.queries.designs, () => null),
						loading,
					)
				: search.job && model.queueAction?.kind === "prepare"
					? h.p.attr("role", "status").children("Slicing…")
					: search.job
						? Blank(h, "slicing", "Print job missing", "Slice the design again to see it.", [
								h.a.class("button").attr("href", AppRoute.Slicing.href()).children("New print"),
							])
						: loading
							? h.div.attrs({ "aria-busy": "true", "aria-label": "Loading designs" })
							: selected
								? form(h, designs, selected, search.v, model, targets, checking, setup.engines.slicer, search)
								: !designs.length
									? Blank(h, "slicing", "No designs yet", "Create or open a design to preview its layers and estimate print time.", [
											setup.connected
												? h.a
														.class("button primary")
														.attr("href", AppRoute.Projects.href({ search: {} }))
														.children("Go to projects")
												: h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Go to designs"),
										])
									: Blank(
											h,
											"slicing",
											"No previews yet",
											setup.connected ? "Check that the studio has a slicer and a supported printer connected." : "This page has no slicer.",
										),
		);
	},
);
