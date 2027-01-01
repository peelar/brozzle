// Studio methods prepare jobs. Only the separate printer controls can affect a running printer.
import { arr, bool, int, map, num, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { DesignRef, Paint, Slice, SpoolUse } from "./api.ts";
import { chooseSpools, colorName, colorsIn, paintOf, spoolsFor } from "./colors.ts";
import { refOf } from "./design-name.ts";
import { designFile, findVersion, savedSource, toStl } from "./designs.ts";
import type { Command, Tray } from "./lan.ts";
import { filamentProblem, hasSeveralSpools, misfit, requestLanPrint, spoolsOf } from "./lan-print.ts";
import { addFile, addJob, cancelPause, deleteJob, getFile, getJob, type LibraryFile, listFiles, listJobs, listPauses, pathOf, readChecked } from "./library.ts";
import { text, type Tool, unpack, type Output } from "./mcp.ts";
import { recallChats } from "./memories.ts";
import { previousProblem, recallPrints } from "./outcomes.ts";
import { plannedPause, printOf, schedulePause } from "./pauses.ts";
import { PLATES } from "./presets.ts";
import { PrintsDoc, reviewPath } from "./print-job.ts";
import { type Known, ownPrinter, ownPrinters, reach } from "./printers.ts";
import { filamentOf, pickPreset, presetNames, presetOf } from "./profiles.ts";
import { ChatsDoc } from "./chats.ts";
import { clockIn, minutesUntil, zoneName } from "./clock.ts";
import { type Pause, type PauseAt, slice as runSlicer } from "./slicer.ts";
import { putSlice } from "./slices.ts";

const printerId = opt(int({ description: "Printer id. May be left out when there is only one printer" }));
const printerProfile = opt(str({ description: "Slicer printer profile. Default: the connected printer's" }));
const pauseAt = (minutes: string) => ({
	layer: opt(int({ description: "Pause before this layer starts" })),
	height_mm: opt(num({ description: "Pause before the first layer that reaches this height" })),
	after_minutes: opt(num({ description: `Pause at the first layer that starts this many minutes ${minutes}` })),
	at: opt(str({ description: "Pause at the first layer that starts after this time on the user's clock, HH:MM, such as 18:30" })),
	reason: opt(
		str({
			maxLength: 80,
			description:
				"What the user does at the printer while it waits, as a short instruction in their language, such as 'Load the white filament' or 'Put the magnets in'. They read it on the approval card, the Printing page and in the notification.",
		}),
	),
});
const ROTATION =
	"Turn the model on the plate, in degrees: rotate_x first, then rotate_y, then rotate_z. 90 about X lays a part that stood up onto its back. Default 0 each, the saved orientation.";
const rotation = {
	rotate_x: opt(num({ description: "Degrees about X" })),
	rotate_y: opt(num({ description: "Degrees about Y" })),
	rotate_z: opt(num({ description: "Degrees about Z" })),
};
const turnOf = ({
	rotate_x = 0,
	rotate_y = 0,
	rotate_z = 0,
}: {
	rotate_x?: number | undefined;
	rotate_y?: number | undefined;
	rotate_z?: number | undefined;
}) => [rotate_x, rotate_y, rotate_z] as [number, number, number];
const settingsOf = (settings: Record<string, string | number | boolean> = {}) =>
	Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, typeof value === "boolean" ? (value ? "1" : "0") : String(value)]));

/** A clock time read on the user's clock, as minutes from now. */
function readAt({ at, ...rest }: PauseAt & { at?: string | undefined }, zone: string | undefined): PauseAt {
	if (at === undefined) return rest;
	if (rest.after_minutes !== undefined) throw new Error("Give each pause one of layer, height_mm, after_minutes or at");
	return { ...rest, after_minutes: minutesUntil(at, zone) };
}
/** With the clock time each pause comes at if the print starts now, unless `zone` is null. */
const describePauses = (pauses: Pause[], zone?: string | null) =>
	pauses.map(({ layer, height, minutes, reason }) => ({
		layer,
		...(reason ? { reason } : {}),
		height_mm: height,
		minutes_after_start: minutes,
		...(zone !== null && { clock_if_started_now: clockIn(minutes, zone) }),
	}));

function pickPrinter(id: number | undefined): Known {
	const printers = ownPrinters();
	const found = id === undefined ? (printers.length === 1 ? printers[0] : undefined) : ownPrinter(id);
	if (found) return found;
	throw new Error(
		`${id === undefined ? "Say which printer" : `There is no printer ${id}`}: ${printers.map((printer) => `${printer.id} is ${printer.name} (${printer.model})`).join(", ")}`,
	);
}

function pickProfile(profile: string | undefined): string {
	if (profile) return profile;
	const profiles = [...new Set(ownPrinters().map((printer) => printer.profile))];
	if (profiles.length === 1) return profiles[0]!;
	throw new Error(`Say which printer profile, since the printers differ: ${profiles.join(", ")}`);
}

const findPresets = defineTool({
	name: "find_presets",
	description: "Find slicer presets that fit a printer profile, by words in their name. Use exact names from here in slice_model.",
	parameters: obj({ kind: oneOf(["printer", "process", "filament"]), query: opt(str()), printer: printerProfile }),
	replay: "safe",
	execute: async ({ kind, query = "", printer }) => {
		const words = query.toLowerCase().split(/\s+/);
		const names = presetNames(kind, kind === "printer" ? "" : pickProfile(printer)).filter((name) => words.every((word) => name.toLowerCase().includes(word)));
		return text(names.length ? names.slice(0, 100).join("\n") : "No preset matches.", names.length === 0);
	},
});

const sliceFields = {
	file_id: int({ description: "Library file to slice" }),
	mode: oneOf(["prototype", "standard", "production"]),
	filament_presets: arr(str(), { description: "The exact name of one filament preset", minItems: 1, maxItems: 1 }),
	process_preset: opt(str({ description: "Exact process preset name, instead of the mode's" })),
	settings: opt(
		map(union([str(), num(), bool()]), {
			description: 'Process settings to change, for example {"enable_support": true}. Names as in Bambu Studio\'s process presets.',
		}),
	),
	build_plate: opt(oneOf(PLATES, { description: "Build plate on the printer. Default: Textured PEI Plate" })),
	pauses: opt(
		arr(obj(pauseAt("after the print starts")), {
			description:
				"Planned pauses, each said one way and with its reason. The printer waits before that layer until the user has done it and resumes. A clock time assumes the print starts now.",
		}),
	),
	spools: opt(
		arr(obj({ color: str({ description: "One of the design's colors, such as #d8232a, or 'rest' for what has none" }), tray_id: int() }), {
			description:
				"Print the colors of a saved design, each from a loaded AMS spool of the material of filament_presets. Name only the colors that need a certain spool: the others get the one that looks most like them, so [] chooses them all. Left out, it prints in one filament.",
		}),
	),
	...rotation,
};
const sliceParameters = obj({
	...sliceFields,
	printer: printerProfile,
	estimate_only: opt(bool({ description: "Return time, grams and warnings without saving anything." })),
});
const planFields = {
	...sliceFields,
	printer_id: printerId,
	tray_id: opt(int({ description: "Spool to check, from get_printer_status. Needed unless you give spools" })),
};
const plan = obj(planFields);

/** The version a slice was made from, as its card and the agent read it. */
export const sliceDesign = ({ id, version, plate }: DesignRef) => ({ design_id: id, version, ...(plate !== undefined && { plate }) });

/** The colors of a design and the loaded spool for each: the ones that were named, and the closest for the rest. */
function colorsFor(
	paint: Paint[] | undefined,
	named: { color: string; tray_id: number }[],
	preset: string,
	printerId: number | undefined,
	profile: string,
): { paint: Paint[]; spools: SpoolUse[] } {
	if (!paint)
		throw new Error(
			"Spools are for the colors of a saved design, and this has none. Slice it without spools, or give the design colors with set_colors and save it first.",
		);
	const known = colorsIn(paint);
	const keyOf = (color: string | null) => color?.toLowerCase() ?? "rest";
	const fitting = printerId === undefined ? ownPrinters().filter((printer) => printer.profile === profile) : [pickPrinter(printerId)];
	const [printer] = fitting;
	if (!printer || fitting.length > 1) throw new Error("Spools are those of one printer. Use assess_print or prepare_print with its printer_id.");
	if (!printer.status) throw new Error(`${printer.name} can't be reached, so its spools aren't known. ${printer.problem ?? ""}`);
	const { type } = filamentOf(pickPreset("filament", preset, profile));
	const loaded = spoolsFor(type, known.length, printer.status.trays);
	const have = loaded.map(({ id, name, color }) => `tray ${id} (${name}, ${colorName(color)} ${color ?? ""})`).join(", ") || "none";
	if (!loaded.length) throw new Error(`${printer.name} has no ${type} spool in its AMS for these colors. Slice it without spools, in one filament.`);
	for (const { color, tray_id } of named) {
		if (!known.some((own) => keyOf(own) === color.toLowerCase())) throw new Error(`The design has no color ${color}. It has ${known.map(keyOf).join(", ")}.`);
		if (!loaded.some(({ id }) => id === tray_id)) throw new Error(`Tray ${tray_id} can't print these colors in ${type}. These can: ${have}.`);
	}
	const spools = chooseSpools(known, loaded, (own) => named.find(({ color }) => color.toLowerCase() === keyOf(own))?.tray_id);
	return { paint, spools };
}

/** A printer only knows Bambu Studio's own filaments, so a person names another brand's spool there as a generic one. */
export function isNamedGeneric(filamentId: string | null, preset: string, profile: string): boolean {
	const there = presetOf(filamentId, profile);
	return !!there && filamentOf(there).vendor === "Generic" && filamentOf(preset).vendor !== "Bambu Lab";
}

async function slicePart(
	args: Static<typeof sliceParameters>,
	tool: ToolExecutionApi,
	context: Context,
	target?: { printerId: number; trayId: number | undefined },
) {
	const { mode } = args;
	const signal = context.abortSignal;
	const zone = (await tool.snapshot(ChatsDoc, context))?.chats[String(tool.conversationId)]?.zone;
	const file = getFile(args.file_id);
	if (!file) throw new Error(`There is no library file ${args.file_id}`);
	if (file.facts) throw new Error(`${file.name} is sliced already. Slice the model it was made from.`);
	const printer = pickProfile(args.printer);
	const data = readChecked(file);
	const source = await savedSource(file.name, data);
	const version = source && (await findVersion(source.design, source.version));
	const plate = version?.plates?.find(({ number }) => number === source?.plate);
	const paint = plate ? plate.paint : paintOf(version?.bodies);
	const colors = args.spools && colorsFor(paint, args.spools, args.filament_presets[0]!, target?.printerId, printer);
	let slice: Slice = {
		id: tool.callId,
		...("agentName" in tool ? { agent: String(tool.agentName) } : {}),
		chat: String(tool.conversationId),
		file: file.name,
		design: source ? refOf(source) : null,
		mode,
		profile: printer,
		filament: args.filament_presets[0]!,
		status: "slicing",
		stage: null,
		progress: null,
		minutes: null,
		grams: null,
		libraryFileId: null,
		at: new Date().toISOString(),
		...(colors && { spools: colors.spools }),
	};
	const show = (change: Partial<Slice>) => void putSlice((slice = { ...slice, ...change }));
	let isStarted = false;
	try {
		const base = file.name.replace(/\.[^.]+$/, "");
		const settings = settingsOf(args.settings);
		const model = await toStl(data, pathOf(file));
		const sliced = await runSlicer(
			model,
			base,
			{
				printer,
				mode,
				verification: (plate ?? version)?.verification,
				filament: args.filament_presets[0]!,
				process: args.process_preset,
				settings,
				plate: args.build_plate ?? "Textured PEI Plate",
				pauses: args.pauses?.map((at) => readAt(at, zone)),
				rotation: turnOf(args),
				colors,
			},
			(progress, stage) => {
				if (args.estimate_only) return;
				isStarted = true;
				if (stage !== slice.stage || progress !== slice.progress) show({ stage, progress });
			},
			signal,
		);
		const { facts, process } = sliced;
		const { warnings } = facts;
		const risks = [...(warnings ?? [])];
		if (target) {
			const current = pickPrinter(target.printerId);
			// Those chosen for the colors were loaded a moment ago, and are checked again for the approval.
			const tray = current.status?.trays.find((t) => t.id === (colors ? colors.spools[0]!.tray : target.trayId));
			const problem =
				misfit({ facts }, current.id) ?? current.problem ?? (!current.status ? "Printer offline; cannot check the spool." : filamentProblem({ facts }, tray));
			if (problem && !args.estimate_only) throw new Error(problem);
			if (problem) risks.push(problem);
			if (current.state === "busy") risks.push("Printer is busy.");
			if (tray && !presetOf(tray.filamentId, current.profile)) risks.push("Loaded filament preset is unknown. Check the spool.");
			else if (tray && tray.filamentId !== facts.filamentId && !isNamedGeneric(tray.filamentId, facts.filament, current.profile))
				risks.push("Loaded spool differs from the selected filament preset.");
		}
		const estimate = {
			...(sliced.toolpaths && { toolpaths: sliced.toolpaths }),
			print_time_minutes: facts.minutes,
			filament_grams: facts.grams,
			...(colors && {
				spools: colors.spools.map(({ design, tray, name, color }) => ({ color: design ?? "rest", tray_id: tray, tray: name, spool_color: color })),
			}),
			...(facts.colorCost && { color_changes_add: facts.colorCost }),
			...(!colors && paint && { note: "This prints in one filament. For the design's colors, slice it with spools." }),
		};
		if (args.estimate_only) return { ...estimate, warnings: risks };
		const { id, name } = addFile(`${base}.gcode.3mf`, sliced.file, { ...facts, mode, source });
		show({
			status: "done",
			progress: 100,
			minutes: facts.minutes,
			grams: facts.grams,
			libraryFileId: id,
			...(facts.colorCost && { colorCost: facts.colorCost }),
			...(warnings && { warnings }),
		});
		return {
			library_file_id: id,
			name,
			design: source ? sliceDesign(refOf(source)) : null,
			...estimate,
			process_preset: process,
			settings,
			build_plate: facts.plate,
			...(facts.rotation && { rotation_degrees: facts.rotation }),
			...(facts.pauses && { pauses: describePauses(facts.pauses, zone), time_zone: zoneName(zone) }),
			warnings: target ? risks : warnings,
		};
	} catch (error) {
		// A wrong preset name is between the agent and the slicer. It tries again.
		if (isStarted) {
			const reason = signal?.aborted ? ((signal.reason as { name?: unknown } | undefined)?.name === "TimeoutError" ? "Timed out" : "Stopped") : undefined;
			show({ status: "failed", error: reason ?? (error instanceof Error ? error.message : String(error)) });
		}
		throw error;
	}
}

const sliceModel = defineTool({
	name: "slice_model",
	description: `Slice an STL, STEP or 3MF from the library into a print-ready file, and get its print time and filament use. The model is printed in its saved orientation unless rotated, and in one filament unless you give spools. A pause stops it before a layer for something the user does by hand, such as loading another filament or putting a part in. Creates a new library file; prints nothing. Modes: prototype (0.28 mm layers, 2 walls, 8% infill), standard (Bambu's 0.20 mm defaults), production (0.08 mm high quality, 4 walls, 20% infill). ${ROTATION}`,
	parameters: sliceParameters,
	replay: "safe",
	execute: async (args, tool, context) => text(await slicePart(args, tool, context)),
});

async function plannedSlice({ printer_id, tray_id, ...args }: Static<typeof plan>, tool: ToolExecutionApi, context: Context, estimate_only: boolean) {
	const printer = pickPrinter(printer_id);
	if (tray_id === undefined && !args.spools) throw new Error("Give the tray_id to print from, or spools for the colors of the design.");
	const result = await slicePart({ ...args, printer: printer.profile, estimate_only }, tool, context, { printerId: printer.id, trayId: tray_id });
	return { printer_id: printer.id, ...(tray_id !== undefined && { tray_id }), ...result };
}

const assessPrint = defineTool({
	name: "assess_print",
	description: `Estimate a library model with the selected printer's profile. Check slicer warnings, printer and spool without saving or queuing. ${ROTATION}`,
	parameters: plan,
	replay: "safe",
	execute: async (args, tool, context) => text(await plannedSlice(args, tool, context, true)),
});
const optimizePrint = defineTool({
	name: "optimize_print",
	description: `Compare actual time, grams and warnings without saving. Each option replaces the rotation and support switch. Choose for strength and fit as well as cost; pass its plan to prepare_print only on request. ${ROTATION}`,
	parameters: obj({ ...planFields, options: arr(obj({ ...rotation, supports: bool() }), { minItems: 2, maxItems: 6 }) }),
	replay: "safe",
	execute: async ({ options, ...base }, tool, context) => {
		const results = [];
		for (const { supports, ...turn } of options) {
			context.abortSignal?.throwIfAborted();
			const selected = { ...base, rotate_x: 0, rotate_y: 0, rotate_z: 0, ...turn, settings: { ...base.settings, enable_support: supports } };
			try {
				const estimate = await plannedSlice(selected, tool, context, true);
				results.push({ plan: { ...selected, printer_id: estimate.printer_id }, ...estimate });
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				results.push({ error: error instanceof Error ? error.message : String(error) });
			}
		}
		return text({ options: results });
	},
});

/** What a printer does now, as the agent reads it: from get_printer_status, and with a wake-up it set. */
export const printerNow = ({ id, name, model, profile, state, problem, hasPhotos, status }: Known) => ({
	printer_id: id,
	name,
	model,
	profile,
	state,
	...(problem ? { problem } : {}),
	...(status
		? {
				says: status.state,
				...(state === "busy"
					? {
							printing: status.job.name,
							progress: status.progress,
							minutes_left: status.minutesLeft,
							layer: status.layer,
							layers: status.layers,
							...(plannedPause(id, status) && { waits_at_planned_pause: plannedPause(id, status) }),
							scheduled_pauses: listPauses({ printerId: id, print: printOf(status) })
								.filter((pause) => pause.state === "waiting")
								.map(({ id, layer, reason }) => ({ pause_id: id, layer, ...(reason ? { reason } : {}) })),
						}
					: {}),
			}
		: {}),
	camera: hasPhotos,
});

const printerStatus = defineTool({
	name: "get_printer_status",
	description: "What the printers do now, and which filament is loaded in which tray. Without an id, all of them.",
	parameters: obj({ printer_id: opt(int()) }),
	replay: "safe",
	execute: async ({ printer_id: id }) =>
		text(
			(id === undefined ? ownPrinters() : [pickPrinter(id)]).map((printer) => ({
				...printerNow(printer),
				...(printer.status && {
					trays: printer.status.trays.map((tray) => ({
						tray_id: tray.id,
						name: tray.name,
						filament: tray.type ?? "not known",
						color: tray.color,
						preset: presetOf(tray.filamentId, printer.profile) ?? null,
					})),
				}),
			})),
		),
});

const describeFile = ({ id, name, facts, createdAt }: LibraryFile) => ({
	library_file_id: id,
	name,
	...(facts
		? {
				print_ready_for: `${facts.model} ${facts.nozzle} nozzle`,
				filament: facts.filament,
				print_time_minutes: facts.minutes,
				filament_grams: facts.grams,
				...(facts.pauses && { pauses: describePauses(facts.pauses, null) }),
			}
		: {}),
	added: createdAt,
});
const listLibrary = defineTool({
	name: "list_files",
	description: "The models and print-ready files in the library, newest first.",
	parameters: obj({ query: opt(str({ description: "Words in the name" })) }),
	replay: "safe",
	execute: async ({ query = "" }) => {
		const words = query.toLowerCase().split(/\s+/);
		return text(
			listFiles()
				.filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)))
				.slice(0, 50)
				.map(describeFile),
		);
	},
});

const queueOverview = defineTool({
	name: "queue_overview",
	description: "The print queue: what waits for an approval, what prints, and how the last prints ended.",
	parameters: obj({}),
	replay: "safe",
	execute: async () => {
		const jobs = listJobs();
		const isOpen = ({ state }: (typeof jobs)[number]) => ["held", "sending", "printing"].includes(state);
		return text(
			[...jobs.filter(isOpen), ...jobs.filter((job) => !isOpen(job)).slice(0, 15)].map(
				({ id, fileId, printerId, printerName, trayName, state, note, endedAt }) => ({
					queue_item_id: id,
					file: getFile(fileId)?.name,
					library_file_id: fileId,
					printer_id: printerId,
					printer: printerName,
					tray: trayName,
					state: state === "held" ? "waits for request_print" : state === "unknown" ? "nobody knows how it ended" : state,
					...(note ? { note } : {}),
					...(endedAt ? { ended: endedAt } : {}),
				}),
			),
		);
	},
});

const addToQueue = defineTool({
	name: "add_to_queue",
	description: "Queue a print-ready file for a printer. It waits there: request_print asks the user to start it.",
	parameters: obj({
		library_file_id: int(),
		printer_id: printerId,
		tray_id: opt(
			int({
				description:
					"The spool to print from, see get_printer_status. Default: the one that holds the file's filament. A file sliced with spools prints from those",
			}),
		),
	}),
	execute: async ({ library_file_id, printer_id, tray_id }, tool, context) => {
		const file = getFile(library_file_id);
		if (!file) return text(`There is no library file ${library_file_id}.`, true);
		const printer = pickPrinter(printer_id);
		const wrong = misfit(file, printer.id);
		if (wrong) return text(wrong, true);
		if (!printer.status) return text(`${printer.name} can't be reached, so it isn't known which filament it holds. ${printer.problem ?? ""}`, true);
		const { trays } = printer.status;
		const list = (some: Tray[]) =>
			some.map(({ id, name, type, color }) => `tray ${id} (${name}): ${type ?? "filament not known"}${color ? ` ${color}` : ""}`).join(", ") || "nothing";
		let several: Tray[] | undefined;
		let tray: Tray;
		if (hasSeveralSpools(file)) {
			several = spoolsOf(file, trays);
			const wanted = file.facts!.filaments!.map(({ color }) => `${colorName(color)} ${color ?? ""}`).join(", ");
			if (!several) return text(`${printer.name} doesn't have the spools this was sliced for: ${wanted}. It holds ${list(trays)}. Slice it again.`, true);
			tray = several[0]!;
		} else if (tray_id !== undefined) {
			const found = trays.find(({ id }) => id === tray_id);
			if (!found) return text(`${printer.name} has no tray ${tray_id}. It holds ${list(trays)}.`, true);
			tray = found;
		} else {
			const fitting = trays.filter((tray) => !filamentProblem(file, tray));
			const same = fitting.filter(({ filamentId }) => filamentId === file.facts!.filamentId);
			const choice = same.length ? same : fitting;
			if (!choice.length)
				return text(
					`No spool on ${printer.name} holds ${file.facts!.filamentType}. It holds ${list(trays)}. Slice for one of these, or name a tray_id anyway.`,
					true,
				);
			if (choice.length > 1) return text(`More than one spool fits. Name the tray_id, and ask the user when the color matters: ${list(choice)}.`, true);
			tray = choice[0]!;
		}
		const facts = file.facts!;
		const previous =
			(await recallChats(tool, context)) &&
			previousProblem((await tool.snapshot(PrintsDoc, context))!.prints, printer.id, facts.plate, {
				fileId: file.id,
				nozzle: facts.nozzle,
				material: tray.type,
				...(facts.source && { source: facts.source }),
			});
		const { id } = addJob({ fileId: file.id, printerId: printer.id, printerName: printer.name, trays: several ?? [tray] });
		return text({
			queue_item_id: id,
			warnings: facts.warnings,
			previous_problem_job_id: previous?.job_id,
			file: file.name,
			printer: printer.name,
			...(several ? { trays: several.map(({ name, color }) => ({ name, color })) } : { tray: tray.name, color: tray.color }),
			filament_there: tray.type,
			state: "waits for request_print",
		});
	},
});

const preparePrint = defineTool({
	name: "prepare_print",
	description: `Only when asked to print: save one selected slice, hold it and show the human approval card. Return its URL. Never starts a print. ${ROTATION}`,
	parameters: plan,
	replay: "unsafe",
	execute: async (args, tool, context) => {
		const sliced = await plannedSlice(args, tool, context, false);
		if (!("library_file_id" in sliced)) throw new Error("No slice was saved.");
		const { library_file_id, printer_id } = sliced;
		const tray_id = sliced.spools?.[0]?.tray_id ?? sliced.tray_id;
		context.abortSignal?.throwIfAborted();
		const queued = unpack((await addToQueue.execute({ library_file_id, printer_id, tray_id }, tool, context)) as Output, []);
		const { queue_item_id } = queued;
		const asked = (await requestLanPrint.execute({ queue_item_id }, tool, context)) as Output;
		if (asked.isError)
			return text(`Queue item ${queue_item_id} is held. ${asked.output[0]?.type === "text" ? asked.output[0].text : "Review unavailable."}`, true);
		const url = await tool.commit((tx) => reviewPath(tx, queue_item_id), context);
		return text({ ...queued, ...sliced, state: "awaiting_approval", url });
	},
});

const deleteQueueItem = defineTool({
	name: "delete_queue_item",
	description: "Remove a job that waits in the queue. One that is printing is stopped with control_printer.",
	parameters: obj({ queue_item_id: int() }),
	execute: async ({ queue_item_id: id }) =>
		deleteJob(id)
			? text("Removed.")
			: text(getJob(id) ? `Queue item ${id} doesn't wait any more: it is ${getJob(id)!.state}.` : `There is no queue item ${id}.`, true),
});

async function order(id: number | undefined, command: Command) {
	const printer = pickPrinter(id);
	const answer = await reach(printer.id).control(command);
	if (!answer) return text(`${printer.name} didn't confirm it. Check its status.`, true);
	return answer.ok ? text(`${printer.name} took it.`) : text(`${printer.name} refused: ${answer.reason}`, true);
}
/** What control_printer sends. Pausing has a tool of its own, since it takes when and what for. */
const COMMANDS = [
	"resume",
	"stop",
	"light on",
	"light off",
	"speed silent",
	"speed standard",
	"speed sport",
	"speed ludicrous",
] as const satisfies readonly Command[];
const orders = [
	defineTool({
		name: "pause_print",
		description:
			"Pause the running print: now, or later when you give one of layer, height_mm, after_minutes or at, for something the user does at the printer. For a later pause the studio sends the same command once the printer starts that layer, and nothing else; the user resumes. It returns a pause_id that cancel_pause takes. For a print that hasn't started, slice the pause in instead (slice_model pauses): it is exact to the layer.",
		parameters: obj({ printer_id: printerId, ...pauseAt("from now") }),
		execute: async ({ printer_id, ...at }, tool, context) => {
			const isLater = [at.layer, at.height_mm, at.after_minutes, at.at].some((value) => value !== undefined);
			if (!isLater) return order(printer_id, "pause");
			const zone = (await tool.snapshot(ChatsDoc, context))?.chats[String(tool.conversationId)]?.zone;
			return text(schedulePause(pickPrinter(printer_id), readAt(at, zone), zone));
		},
	}),
	defineTool({
		name: "cancel_pause",
		description: "Cancel a later pause from pause_print that hasn't happened yet.",
		parameters: obj({ pause_id: int() }),
		execute: async ({ pause_id }) => (cancelPause(pause_id) ? text("Cancelled.") : text(`Pause ${pause_id} isn't waiting any more.`, true)),
	}),
	defineTool({
		name: "control_printer",
		description:
			"Send a printer one command. resume goes on with a paused print. stop ends the running print for good, only when the user asks. light on and light off turn its light. The speed commands change the speed of the running print.",
		parameters: obj({ printer_id: printerId, command: oneOf(COMMANDS) }),
		execute: async ({ printer_id, command }) => order(printer_id, command),
	}),
];

const cameraSnapshot = defineTool({
	name: "camera_snapshot",
	description: "Look through a printer's camera. The user sees the picture too. Works with the P1 and A1 models.",
	parameters: obj({ printer_id: printerId }),
	replay: "safe",
	execute: async ({ printer_id }) => {
		const printer = pickPrinter(printer_id);
		if (!printer.hasPhotos) return text(`The camera of a ${printer.model} can't be read here.`, true);
		try {
			return { output: [{ type: "image" as const, data: (await reach(printer.id).still()).toString("base64"), mimeType: "image/jpeg" }] };
		} catch {
			// What went wrong may name the printer's address.
			return text(`${printer.name}'s camera doesn't answer.`, true);
		}
	},
});

export const printerMethods: Tool[] = [
	designFile,
	findPresets,
	sliceModel,
	assessPrint,
	optimizePrint,
	recallPrints,
	preparePrint,
	printerStatus,
	listLibrary,
	queueOverview,
	addToQueue,
	deleteQueueItem,
];
export const printerControls: Tool[] = [...orders, cameraSnapshot];
