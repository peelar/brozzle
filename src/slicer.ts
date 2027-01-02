// Slices a model into a file a Bambu Lab printer takes, without any other server.
import { createHash } from "node:crypto";
import type { ColorCost, Mode, Paint, SpoolUse, Verification } from "./api.ts";
import { colorName, colorsIn, type Piece, piecesOf } from "./colors.ts";
import { configOf, verifySlice } from "./check-slice.ts";
import { MODES } from "./presets.ts";
import { addedPresets, filamentOf, machineOf, pickPreset, presetNames, processSettings } from "./profiles.ts";
import { pack, type Place, type Presets, type Rotation, standingOf, stlCorners, towerPlaces, towerSize } from "./project.ts";
import { spawnWorker } from "./runtime.ts";
import type { SliceInfo, SlicerAnswer } from "./slicer-process.ts";
import { zipFiles } from "./zip.ts";

const MAIN = new URL("./slicer-process.ts", import.meta.url);
const LIMIT = 15 * 60_000;

type Progress = (percent: number, stage: string) => void;

function run(input: Uint8Array, onProgress: Progress, signal?: AbortSignal): Promise<Extract<SlicerAnswer, { kind: "done" }>> {
	signal?.throwIfAborted();
	const { PATH = "", ENGINES_DIR, TMPDIR } = process.env;
	// Nothing else of the environment, so that no key reaches the slicer.
	const child = spawnWorker("slicer", MAIN, {
		serialization: "advanced",
		env: { PATH, ...(ENGINES_DIR ? { ENGINES_DIR } : {}), ...(TMPDIR ? { TMPDIR } : {}) },
	});
	const stop = () => child.kill("SIGKILL");
	signal?.addEventListener("abort", stop);
	const timer = setTimeout(stop, LIMIT);
	return new Promise<Extract<SlicerAnswer, { kind: "done" }>>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", () => reject(signal?.aborted ? signal.reason : new Error("The slicer stopped before it was done")));
		child.on("message", (answer: SlicerAnswer) => {
			if (answer.kind === "progress") onProgress(answer.percent, answer.stage);
			else if (answer.kind === "done") resolve(answer);
			else reject(new Error(answer.message));
		});
		// Only those of one slice would do, but there are few of them.
		child.send({ input, filaments: addedPresets() });
	}).finally(() => {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stop);
		stop();
	});
}

/** What the print-ready file says about itself. The approval card shows these, never what the model claims. */
export type PrintFacts = {
	warnings?: string[];
	/** For example `Bambu Lab P1S`, and the diameter of its nozzle. */
	model: string;
	nozzle: string;
	minutes: number;
	grams: number;
	/** For example `PLA`, its Bambu filament id, and the preset it was sliced with. */
	filamentType: string;
	filamentId: string;
	filament: string;
	layer: string;
	plate: string;
	/** Where the file pauses, read from its G-code, each with what whoever planned it said it is for. */
	pauses?: Pause[];
	/** How the model was turned on the plate, when it was. */
	rotation?: Rotation;
	/** What it prints with, in the order the G-code numbers them, when spools were chosen for the colors of the design. */
	filaments?: SlicedFilament[];
	colorCost?: ColorCost;
};
/** One filament of a file: the spool it was sliced for, and the colors of the design it prints. */
export type SlicedFilament = { tray: number; color: string | null; grams: number; design: (string | null)[] };
/**
 * A pause before a layer starts. `height` is that layer's top in mm, `minutes` the estimate from the start of the print
 * to it, and `reason` what the person does there, such as "Load the white filament".
 */
export type Pause = { layer: number; height: number; minutes: number; reason?: string };
/** Where to pause, said one way: a layer, a height in mm, or minutes after the start. A clock time is turned into minutes before. */
export type PauseAt = { layer?: number | undefined; height_mm?: number | undefined; after_minutes?: number | undefined; reason?: string | undefined };
/** A reason as the page and a notification write it: one short line that starts with a capital and has no full stop. */
export function reasonOf(said: string | undefined): string | undefined {
	const reason = said
		?.replace(/\s+/g, " ")
		.trim()
		.replace(/[.!\s]+$/, "")
		.slice(0, 80);
	return reason ? reason[0]!.toUpperCase() + reason.slice(1) : undefined;
}
export type SliceJob = {
	verification?: Verification | undefined;
	printer: string;
	mode: Mode;
	filament: string;
	process?: string | undefined;
	settings?: Record<string, string> | undefined;
	plate: string;
	pauses?: PauseAt[] | undefined;
	rotation?: Rotation | undefined;
	/** The colors of the model, and the spool for each of them. All of one material. */
	colors?: { paint: readonly Paint[]; spools: SpoolUse[] } | undefined;
};

type Change = { layer: number; filament: number };
/**
 * The layers in Bambu's G-code with the estimated minutes from the start of the print to each, the layers it pauses
 * before, and those that begin with another filament.
 */
export function layersOf(gcode: string): { layers: Pause[]; pauses: number[]; changes: Change[] } {
	const layers: Pause[] = [];
	const pauses: number[] = [];
	const changes: Change[] = [];
	let total: number | undefined;
	let left = 0;
	let height = 0;
	for (const line of gcode.split("\n")) {
		if (line.startsWith("M73 ")) {
			const remaining = /^M73 P\d+ R(\d+)/.exec(line)?.[1];
			if (remaining) left = Number(remaining);
			if (remaining) total ??= left;
			const layer = Number(/^M73 L(\d+)/.exec(line)?.[1]);
			if (layer > layers.length) layers.push({ layer, height, minutes: (total ?? 0) - left });
		} else if (line.startsWith("; Z_HEIGHT: ")) height = Number(line.slice(12));
		else if (line === "; PAUSE_PRINTING" && layers.length) pauses.push(layers.length);
		// T255 and the like end the print.
		else if (/^T\d{1,2}$/.test(line) && layers.length) changes.push({ layer: layers.length, filament: Number(line.slice(1)) });
	}
	return { layers, pauses, changes };
}

/** What each spool prints, numbered as the G-code will. */
function spread(corners: Float32Array, { paint, spools }: NonNullable<SliceJob["colors"]>) {
	const filaments: Omit<SlicedFilament, "grams">[] = [];
	for (const color of colorsIn(paint)) {
		const spool = spools.find(({ design }) => design === color);
		if (!spool) throw new Error(`Choose a spool for ${colorName(color)}`);
		const known = filaments.find(({ tray }) => tray === spool.tray);
		if (known) known.design.push(color);
		else filaments.push({ tray: spool.tray, color: spool.color, design: [color] });
	}
	return { filaments, pieces: piecesOf(corners, paint, (color) => filaments.findIndex(({ design }) => design.includes(color))) };
}
/** The most filaments one layer needs. A piece that lies between the middles of two layers would be left out without a word. */
function mostInLayer(layers: Pause[], bottom: number, all: Piece[], rotation: Rotation | undefined): number {
	const pieces = all.map(({ filament, color, corners }) => ({ filament, color, ...standingOf(corners, rotation) }));
	const middles = layers.map(({ height }, n) => bottom + (height + (layers[n - 1]?.height ?? 0)) / 2);
	const thin = pieces.find(({ low, high }) => !middles.some((middle) => middle >= low && middle <= high));
	if (thin) throw new Error(`Something ${colorName(thin.color)} is thinner than a layer, so it can't be printed. Choose a finer quality.`);
	return Math.max(...middles.map((middle) => new Set(pieces.filter(({ low, high }) => middle >= low && middle <= high).map(({ filament }) => filament)).size));
}
/** What the engine says when the tower and the part are in each other's way or over the edge of the plate. */
const NO_PLACE = /conflict|outside the printable|exclusion area/i;

/**
 * The layer a pause asks for. A time counts from `since`, the minutes the print has been going. A height goes to the
 * first layer that reaches it, as in Bambu Studio.
 */
export function pauseLayer(at: PauseAt, layers: Pause[], since = 0): number {
	const said = [at.layer, at.height_mm, at.after_minutes].filter((value) => value !== undefined);
	if (said.length !== 1) throw new Error("Give each pause one of layer, height_mm, after_minutes or at");
	const found =
		at.layer !== undefined
			? layers.find(({ layer }) => layer === at.layer)
			: at.height_mm !== undefined
				? layers.find(({ height }) => height >= at.height_mm! - 0.001)
				: layers.find(({ minutes }) => minutes >= since + at.after_minutes!);
	const last = layers.at(-1);
	if (!found || !last)
		throw new Error(
			`There is no such point in the print: it has ${layers.length} layers up to ${last?.height ?? 0} mm, and reaches the last one after about ${last?.minutes ?? 0} min.`,
		);
	if (found.layer === 1) throw new Error("A pause before the first layer changes nothing. That is done before the print starts.");
	return found.layer;
}
const reasonIn = (pause: Pause | undefined) => (pause?.reason ? { reason: pause.reason } : {});
export type Sliced = { file: Buffer; facts: PrintFacts; process: string; toolpaths?: Verification["checks"] };

/** The process preset of a mode. Not every printer has Bambu's thickest one. */
function processOf(mode: Mode, printer: string): string {
	const names = presetNames("process", printer);
	const found = names.find((name) => name.startsWith(MODES[mode].process));
	if (found || mode !== "prototype") return found ?? pickPreset("process", MODES[mode].process, printer);
	return (
		names.filter((name) => / @BBL \w+$/.test(name)).toSorted((a, b) => parseFloat(b) - parseFloat(a))[0] ?? pickPreset("process", MODES[mode].process, printer)
	);
}

function preflight(
	gcode: Buffer,
	config: Map<string, string>,
	info: SliceInfo,
	verification: Verification | undefined,
	failed: Verification["checks"],
	turned: boolean,
) {
	const warnings = new Set<string>();
	// The CAD overhang check measured the saved orientation. A turned part has only the slicer's evidence.
	const checks =
		verification?.checks.filter(
			(check) =>
				(check.status === "warning" || check.unmet) &&
				!(check.kind === "mechanics" && verification.targets?.mechanics?.length) &&
				!(check.kind === "toolpath" && verification.targets?.toolpaths?.length) &&
				!(turned && ["overhang", "warping", "floating", "stability"].includes(check.kind)),
		) ?? [];
	// The engine reports support_used even when supports were enabled but none were generated.
	const overhang = checks.some(({ kind }) => kind === "overhang") || gcode.includes("\n; FEATURE: Overhang wall");
	if (overhang && !gcode.includes("\n; FEATURE: Support")) {
		warnings.add(
			config.get("enable_support") === "1"
				? "The slicer added no supports under the overhang. Check the layers or rotate the part."
				: "The overhang may sag. Try turning on supports or rotating the part.",
		);
	}
	const advice = {
		visual: "Check the shape against the request.",
		mechanics: "Check the mechanical fit.",
		toolpath: "Check the sliced layers.",
		thickness: "Check the thin wall in the layer preview.",
		interference: "Check that these parts should fuse.",
		dimensions: "Check the size before printing.",
		holes: "Check the mounting holes.",
		match: "Check the matching part.",
		length: "Check the dimensions.",
		clearance: "Check the clearance.",
		motion: "Check the travel.",
		assembly: "Check the assembly.",
		stability: "The part may tip.",
		warping: "The corners may lift.",
		floating: "Check the first layers.",
	};
	for (const { kind, detail } of [...checks, ...failed]) if (kind !== "overhang") warnings.add(`${advice[kind]} ${detail}`);
	// This flow never requests a timelapse.
	for (const { msg } of info.warnings) if (msg && msg !== "not_support_traditional_timelapse") warnings.add(msg);
	return [...warnings];
}

export async function slice(stl: Uint8Array, name: string, job: SliceJob, onProgress: Progress = () => undefined, signal?: AbortSignal): Promise<Sliced> {
	const machine = machineOf(job.printer);
	const process = job.process ? pickPreset("process", job.process, job.printer) : processOf(job.mode, job.printer);
	const filament = pickPreset("filament", job.filament, job.printer);
	const settings = { ...Object.fromEntries(Object.entries(MODES[job.mode].settings).map(([name, value]) => [name, String(value)])), ...job.settings };
	const unknown = Object.keys(settings).filter((name) => !processSettings().has(name));
	if (unknown.length) throw new Error(`Unknown process settings: ${unknown.join(", ")}. All settings: ${[...processSettings()].join(", ")}`);

	const { type } = filamentOf(filament);
	const presets: Presets = {
		printer: job.printer,
		model: machine.model,
		nozzle: machine.nozzle,
		space: machine.space,
		process,
		filaments: [{ preset: filament, type }],
		plate: job.plate,
		settings,
		...(job.rotation && { rotation: job.rotation }),
	};
	const colors = job.colors && spread(stlCorners(stl), job.colors);
	const isMixed = !!colors && colors.filaments.length > 1;
	if (isMixed && colors.pieces.length > job.colors!.paint.length && (job.rotation?.[0] || job.rotation?.[1]))
		throw new Error("The stripes lie in the layers only as the design stands. Turn it about Z only.");
	// A pause goes before a layer, so the layers come first: from the same slice in one filament and without pauses.
	const isPlanned = !!job.pauses?.length || isMixed;
	let wanted: Pause[] = [];
	let places: Place[] = [];
	let single: ColorCost | undefined;
	if (isPlanned) {
		const plain = await run(pack(stl, presets), (percent, stage) => onProgress(percent / 2, stage), signal);
		if (plain.error || !plain.gcode || !plain.info) throw new Error(plain.error?.trim() ?? "The slicer made no print of this model");
		if (plain.info.outside) throw new Error("The model doesn't fit on the plate");
		const { layers } = layersOf(Buffer.from(plain.gcode).toString());
		single = { minutes: Number(plain.info.prediction) / 60, grams: Number(plain.info.weight) };
		if (isMixed) {
			const { size, low } = standingOf(stlCorners(stl), job.rotation);
			const most = mostInLayer(layers, low, colors.pieces, job.rotation);
			places = towerPlaces(size, machine.space, towerSize(most, Number(configOf(Buffer.from(plain.gcode)).get("layer_height"))));
		}
		// Two pauses that fall on one layer are one, for both reasons.
		const reasons = new Map<number, string[]>();
		for (const at of job.pauses ?? []) {
			const layer = pauseLayer(at, layers);
			const reason = reasonOf(at.reason);
			reasons.set(layer, [...(reasons.get(layer) ?? []), ...(reason ? [reason] : [])]);
		}
		wanted = [...reasons].sort(([a], [b]) => a - b).map(([layer, said]) => ({ ...layers[layer - 1]!, ...(said.length ? { reason: said.join(", ") } : {}) }));
	}
	if (colors) presets.filaments = colors.filaments.map(({ color }) => ({ preset: filament, type, ...(color && { color }) }));
	const parts = isMixed
		? colors.filaments.map((_, n) => {
				const own = colors.pieces.filter((piece) => piece.filament === n).map((piece) => piece.corners);
				const all = new Float32Array(own.reduce((sum, { length }) => sum + length, 0));
				own.reduce((at, piece) => (all.set(piece, at), at + piece.length), 0);
				return all;
			})
		: undefined;
	const attempt = (place?: Place) =>
		run(
			pack(stl, { ...presets, place, parts, pauses: wanted.map(({ height }) => height) }),
			isPlanned ? (percent, stage) => onProgress(50 + percent / 2, stage) : onProgress,
			signal,
		);
	let made: Awaited<ReturnType<typeof run>> | undefined;
	let placement: Place | undefined;
	if (isMixed) {
		for (const place of places) {
			made = await attempt(place);
			if (made.gcode && !made.info?.outside) {
				placement = place;
				break;
			}
			if (made.error && !NO_PLACE.test(made.error)) throw new Error(made.error.trim());
			made = undefined;
		}
		if (!made) {
			throw new Error(
				"There is no room on the plate for the waste tower that color changes need. Print it from one spool, make it smaller or use a larger printer.",
			);
		}
	} else made = await attempt();
	const { gcode, info, error } = made;
	if (error || !gcode || !info) throw new Error(error?.trim() ?? "The slicer made no print of this model");
	if (info.outside) throw new Error("The model doesn't fit on the plate");
	const grams = Number(info.weight);
	if (!grams) throw new Error("The sliced file reports no filament use, so its filament preset is wrong");

	const bytes = Buffer.from(gcode.buffer, gcode.byteOffset, gcode.byteLength);
	const turned = !!job.rotation?.some(Boolean);
	const config = configOf(bytes);
	const ignored = Object.keys(settings).filter((name) => !config.has(name));
	if (ignored.length) throw new Error(`The slicer doesn't know these settings: ${ignored.join(", ")}`);
	// What the card shows comes from the G-code, not from what was asked.
	const { layers, pauses, changes } = layersOf(bytes.toString());
	if (pauses.join() !== wanted.map(({ layer }) => layer).join()) throw new Error("The slicer didn't put the pauses where they were asked for");
	if (isMixed !== changes.length > 0) throw new Error("The slicer didn't change the filament where it was asked to");
	const filaments = colors?.filaments.map((spool, n) => ({
		...spool,
		grams: Math.round((info.filaments.find(({ id }) => id === n + 1)?.used_g ?? 0) * 10) / 10,
	}));
	if (filaments?.some(({ grams }) => !grams)) throw new Error("One of the colors is too small to print. Choose a finer quality or make it larger.");
	const minutes = Math.max(1, Math.round(Number(info.prediction) / 60));
	if (pauses.length && !config.get("machine_pause_gcode")?.trim()) throw new Error(`The ${machine.model} profile has no pause G-code`);
	const facts: PrintFacts = {
		model: config.get("printer_model") ?? "",
		nozzle: config.get("nozzle_diameter") ?? "",
		minutes,
		grams,
		filamentType: config.get("filament_type")?.split(";")[0] ?? "",
		filamentId: info.filaments[0]?.tray_info_idx ?? "",
		filament,
		layer: `${config.get("layer_height")} mm`,
		plate: config.get("curr_bed_type") ?? "",
		// Where it pauses is the G-code's. Why is only what was asked for.
		...(pauses.length ? { pauses: pauses.map((layer, index) => ({ ...layers[layer - 1]!, ...reasonIn(wanted[index]) })) } : {}),
		...(filaments && { filaments }),
		...(isMixed &&
			single && {
				colorCost: { minutes: Math.max(0, minutes - Math.round(single.minutes)), grams: Math.max(0, Math.round((grams - single.grams) * 10) / 10) },
			}),
		...(turned && { rotation: job.rotation }),
	};
	if (facts.model !== machine.model || facts.nozzle !== machine.nozzle || !facts.filamentType) throw new Error("The slicer made a file for another printer");
	const { toolpaths, failed } = verifySlice(bytes, stl, { ...presets, place: placement }, job.verification, config, bytes.includes("\n; FEATURE: Support"));
	const warnings = preflight(bytes, config, info, job.verification, failed, turned);
	if (warnings.length) facts.warnings = warnings;
	return { file: printFile(gcode, info, facts, name), facts, process, ...(toolpaths.length && { toolpaths }) };
}

const escape = (text: string) => text.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
/** What Bambu Studio writes for each model. */
const MODEL_IDS: Record<string, string> = {
	"Bambu Lab X1 Carbon": "BL-P001",
	"Bambu Lab X1": "BL-P002",
	"Bambu Lab X1E": "C13",
	"Bambu Lab P1P": "C11",
	"Bambu Lab P1S": "C12",
	"Bambu Lab P2S": "N7",
	"Bambu Lab A1": "N2S",
	"Bambu Lab A1 mini": "N1",
	"Bambu Lab A2L": "N9",
	"Bambu Lab H2S": "O1S",
};

const PLATE_IDS: Record<string, string> = {
	"Textured PEI Plate": "textured_plate",
	"High Temp Plate": "hot_plate",
	"Engineering Plate": "eng_plate",
	"Cool Plate": "cool_plate",
	"Supertack Plate": "supertack_plate",
};

/** Only diagnostic settings from the slice. The config also contains scripts and temperatures for other plates. */
export function diagnosticSettings(gcode: Buffer) {
	const config = configOf(gcode);
	const plate = PLATE_IDS[config.get("curr_bed_type") ?? ""];
	const keys = [
		"printer_model",
		"layer_height",
		"initial_layer_print_height",
		"initial_layer_line_width",
		"initial_layer_speed",
		"initial_layer_infill_speed",
		"brim_type",
		"brim_width",
		"brim_object_gap",
		"nozzle_temperature_initial_layer",
		"nozzle_temperature",
		...(plate ? [`${plate}_temp_initial_layer`, `${plate}_temp`] : []),
		"filament_flow_ratio",
		"close_fan_the_first_x_layers",
		"fan_min_speed",
		"fan_max_speed",
		"retraction_length",
		"retraction_speed",
		"outer_wall_speed",
		"bridge_speed",
		"wall_loops",
		"top_shell_layers",
		"sparse_infill_density",
		"sparse_infill_pattern",
		"enable_support",
		...(config.get("enable_support") === "1" ? ["support_type", "support_threshold_angle", "support_top_z_distance", "support_on_build_plate_only"] : []),
	];
	const settings = [...config].filter(([key]) => keys.includes(key));
	return settings.length ? Object.fromEntries(settings) : null;
}

/** The `.gcode.3mf` the printer opens, with the same parts Bambu Studio puts into one. The model itself stays out. */
function printFile(gcode: Uint8Array, info: SliceInfo, facts: PrintFacts, name: string): Buffer {
	const data = (key: string, value: string | number | boolean) => `<metadata key="${key}" value="${escape(String(value))}"/>`;
	const { x = 0, y = 0, width = 0, depth = 0 } = info.bbox ?? {};
	const id = info.objects[0]?.identify_id ?? 1;
	const box = [x, y, x + width, y + depth];
	return zipFiles({
		"[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="gcode" ContentType="text/x.gcode"/></Types>`,
		"_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
		"3D/3dmodel.model": `${XML}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"><metadata name="Application">BambuStudio-02.08.02.61</metadata><metadata name="BambuStudio:3mfVersion">1</metadata><resources></resources><build/></model>`,
		"Metadata/plate_1.gcode": gcode,
		"Metadata/plate_1.gcode.md5": createHash("md5").update(gcode).digest("hex").toUpperCase(),
		"Metadata/plate_1.json": JSON.stringify({
			bbox_all: box,
			bbox_objects: [{ area: width * depth, bbox: box, id, layer_height: parseFloat(facts.layer), name }],
			bed_type: PLATE_IDS[facts.plate] ?? "",
			filament_colors: info.filaments.map(({ color }) => color),
			filament_ids: info.filaments.map(({ id }) => id - 1),
			first_extruder: 0,
			first_layer_time: Number(info.first_layer_time),
			is_seq_print: false,
			nozzle_diameter: Number(facts.nozzle),
			version: 2,
		}),
		"Metadata/model_settings.config": `${XML}<config><plate>${data("plater_id", 1)}${data("plater_name", "")}${data("locked", false)}${data("filament_map_mode", "Auto For Flush")}${data("filament_maps", info.filaments.map(() => 1).join(" "))}${data("gcode_file", "Metadata/plate_1.gcode")}</plate></config>`,
		"Metadata/_rels/model_settings.config.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/Metadata/plate_1.gcode" Id="rel-1" Type="http://schemas.bambulab.com/package/2021/gcode"/></Relationships>`,
		"Metadata/slice_info.config": `${XML}<config><header><header_item key="X-BBL-Client-Type" value="slicer"/><header_item key="X-BBL-Client-Version" value="02.08.02.61"/></header><plate>${data("index", 1)}${data("extruder_type", 0)}${data("nozzle_volume_type", 0)}${data("printer_model_id", MODEL_IDS[facts.model] ?? "")}${data("nozzle_diameters", facts.nozzle)}${data("timelapse_type", 0)}${data("prediction", info.prediction)}${data("weight", info.weight)}${data("first_layer_time", info.first_layer_time)}${data("outside", false)}${data("support_used", info.support_used)}${data("label_object_enabled", info.label_object_enabled)}${data("filament_maps", info.filaments.map(() => 1).join(" "))}<object identify_id="${id}" name="${escape(name)}" skipped="false"/>${info.filaments
			.map(
				(filament) =>
					`<filament id="${filament.id}" tray_info_idx="${escape(filament.tray_info_idx)}" type="${escape(filament.type)}" color="${escape(filament.color)}" used_m="${filament.used_m.toFixed(2)}" used_g="${filament.used_g.toFixed(2)}"/>`,
			)
			.join("")}</plate></config>`,
	});
}
