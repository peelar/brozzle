import { arr, bool, int, map, obj, oneOf, opt, str, union, num } from "@earendil-works/pi-schema";
import { defineTool } from "@earendil-works/pi-durable";
import { api, BambuddyError, connectMcp, hasPrinter, type LibraryFile, picture } from "./bambuddy.ts";
import { MODES, PLATES, PRINTER } from "./presets.ts";
import type { Slice } from "./api.ts";
import { designOf, libraryFile, listDesigns } from "./designs.ts";
import { mcpTools, text, type Tool } from "./mcp.ts";
import { putSlice } from "./slices.ts";

/**
 * The Bambuddy MCP tools the agent gets. Left out on purpose: everything that starts a print, edits a queued job (an
 * approved one must not change), or moves and heats the printer directly.
 */
const MCP_TOOLS = [
	...["printer_overview", "get_printer_status", "list_loaded_spools", "get_available_filaments", "list_spools"],
	...["pause_print", "resume_print", "stop_print", "set_chamber_light", "set_print_speed"],
	...["queue_overview", "get_queue_item", "add_to_queue", "cancel_queue_item", "delete_queue_item", "stop_queue_item"],
	...["list_files", "get_file", "update_file", "delete_file", "list_folders", "create_folder", "move_files"],
	...["get_library_file_plates", "get_library_file_filament_requirements", "get_preset_values"],
	...["resolve_url", "import_instance", "list_archives"],
];
export async function bambuddyTools(): Promise<Tool[]> {
	if (!hasPrinter) return [];
	return mcpTools(await connectMcp(), MCP_TOOLS);
}

type Kind = "printer" | "process" | "filament";
type Preset = { id: string; name: string; source: string; filament_type: string | null; compatible_printers: string[] | null };
type Presets = Record<string, Record<Kind, Preset[]>>;

/** Presets of one kind that fit the printer profile, the user's own before the built-in ones. */
async function presetsFor(kind: Kind, printer: string): Promise<Preset[]> {
	const all = await api<Presets>("/slicer/presets");
	const presets = (kind: Kind) => ["local", "cloud", "orca_cloud", "standard"].flatMap((tier) => all[tier]?.[kind] ?? []);
	// The slicer also lists bare models, such as "Bambu Lab P1S" next to "Bambu Lab P1S 0.4 nozzle". No other preset fits those.
	const printers = presets("printer").filter(({ name }, _, all) => !all.some((other) => other.name.startsWith(`${name} `) && other.name.endsWith(" nozzle")));
	if (kind === "printer") return printers;
	pick(printers, printer, "printer");
	return presets(kind).filter((preset) => !preset.compatible_printers?.length || preset.compatible_printers.includes(printer));
}

function pick(presets: Preset[], name: string, kind: Kind): Preset {
	const found = presets.find((preset) => preset.name === name);
	if (found) return found;
	const words = name.toLowerCase().split(/\s+/);
	const score = (preset: Preset) => words.filter((word) => preset.name.toLowerCase().includes(word)).length;
	const close = presets.toSorted((a, b) => score(b) - score(a)).slice(0, 10).map((preset) => preset.name);
	throw new Error(`There is no ${kind} preset "${name}"${kind === "printer" ? "" : " for this printer"}. Closest: ${close.join("; ") || "none"}`);
}

const printerPreset = opt(str({ description: `Slicer printer profile. Default: ${PRINTER}` }));

const findPresets = defineTool({
	name: "find_presets",
	description: "Find slicer presets that fit a printer profile, by words in their name. Use exact names from here in slice_model.",
	parameters: obj({ kind: oneOf(["printer", "process", "filament"]), query: opt(str()), printer: printerPreset }),
	replay: "safe",
	execute: async ({ kind, query = "", printer = PRINTER }) => {
		const words = query.toLowerCase().split(/\s+/);
		const names = (await presetsFor(kind, printer)).map(({ name }) => name).filter((name) => words.every((word) => name.toLowerCase().includes(word)));
		return text(names.length ? names.slice(0, 100).join("\n") : "No preset matches.", names.length === 0);
	},
});

/** Real settings that a resolved preset leaves out while they have their default value. */
const UNLISTED_SETTINGS = ["brim_type"];

type SliceJob = {
	status: "pending" | "running" | "completed" | "failed";
	progress?: { stage?: string; total_percent?: number } | null;
	result?: { library_file_id: number; name?: string; print_time_seconds: number; filament_used_g: number; filament_used_mm: number };
	error_detail?: string | null;
};

const sliceModel = defineTool({
	name: "slice_model",
	description:
		"Slice an STL, STEP or 3MF from the library into a print-ready file, and get its print time and filament use. Creates a new library file; prints nothing. Modes: prototype (0.28 mm layers, 2 walls, 8% infill), standard (Bambu's 0.20 mm defaults), production (0.08 mm high quality, 4 walls, 20% infill).",
	parameters: obj({
		file_id: int({ description: "Library file to slice" }),
		mode: oneOf(["prototype", "standard", "production"]),
		filament_presets: arr(str(), { description: "Exact filament preset names, one per filament slot of the model", minItems: 1 }),
		process_preset: opt(str({ description: "Exact process preset name, instead of the mode's" })),
		settings: opt(map(union([str(), num(), bool()]), { description: "Process settings to change, for example {\"enable_support\": true}. Names as in get_preset_values." })),
		plate: opt(int({ description: "Plate of a multi-plate 3MF, from 1" })),
		build_plate: opt(oneOf(PLATES, { description: "Build plate on the printer. Default: Textured PEI Plate" })),
		auto_orient: opt(bool({ description: "Let the slicer choose the orientation" })),
		printer: printerPreset,
	}),
	replay: "safe",
	execute: async (args, tool, { abortSignal: signal }) => {
		const { printer = PRINTER, mode } = args;
		const { filename } = await api<LibraryFile>(`/library/files/${args.file_id}`, { signal });
		let slice: Slice = {
			id: tool.callId,
			file: filename,
			design: designOf(filename, await listDesigns()),
			mode,
			profile: printer,
			filament: args.filament_presets.join(", "),
			status: "slicing",
			stage: null,
			progress: null,
			minutes: null,
			grams: null,
			libraryFileId: null,
			at: new Date().toISOString(),
		};
		const show = (change: Partial<Slice>) => putSlice((slice = { ...slice, ...change }));
		let isStarted = false;
		try {
			const printerRef = pick(await presetsFor("printer", printer), printer, "printer");
			const processes = await presetsFor("process", printer);
			const process = args.process_preset
				? pick(processes, args.process_preset, "process")
				: (processes.find(({ name }) => name.startsWith(MODES[mode].process)) ?? pick(processes, MODES[mode].process, "process"));
			const filaments = await presetsFor("filament", printer);
			const settings = { ...MODES[mode].settings, ...args.settings };

			// Bambuddy silently drops settings it does not know.
			const query = new URLSearchParams({ source: process.source, id: process.id, slot: "process" });
			const { values } = await api<{ values: Record<string, unknown> }>(`/slicer/preset-values?${query}`);
			const unknown = Object.keys(settings).filter((key) => !(key in values) && !UNLISTED_SETTINGS.includes(key));
			if (unknown.length) throw new Error(`Unknown process settings: ${unknown.join(", ")}. All settings: ${Object.keys(values).join(", ")}`);

			const ref = ({ source, id }: Preset) => ({ source, id });
			const plate = args.build_plate ?? "Textured PEI Plate";
			const { job_id: jobId } = await api<{ job_id: number }>(`/library/files/${args.file_id}/slice`, {
				method: "POST",
				signal,
				body: {
					printer_preset: ref(printerRef),
					process_preset: ref(process),
					filament_presets: args.filament_presets.map((name) => ref(pick(filaments, name, "filament"))),
					process_overrides: settings,
					bed_type: plate,
					auto_orient: args.auto_orient ?? false,
					export_3mf: true,
					...(args.plate === undefined ? {} : { plate: args.plate }),
				},
			});
			isStarted = true;
			show({});
			for (;;) {
				const job = await api<SliceJob>(`/slice-jobs/${jobId}`, { signal }).catch((error) => {
					if (error instanceof BambuddyError && error.status === 404) throw new Error("Bambuddy restarted while slicing. Slice again.");
					throw error;
				});
				if (job.status === "failed") throw new Error(`Slicing failed: ${job.error_detail ?? "no reason given"}`);
				if (job.status === "completed") {
					const { library_file_id, name, print_time_seconds, filament_used_g } = job.result!;
					if (!filament_used_g) throw new Error(`The sliced file ${library_file_id} reports no filament use, so its filament preset is wrong. Don't print it.`);
					show({ status: "done", progress: 100, minutes: Math.round(print_time_seconds / 60), grams: filament_used_g, libraryFileId: library_file_id });
					return text({
						library_file_id,
						name,
						print_time_minutes: Math.round(print_time_seconds / 60),
						filament_grams: filament_used_g,
						process_preset: process.name,
						settings,
						build_plate: plate,
					});
				}
				const { stage = null, total_percent: progress = null } = job.progress ?? {};
				if (stage !== slice.stage || progress !== slice.progress) show({ stage, progress });
				await new Promise((resolve) => setTimeout(resolve, 1_000));
			}
		} catch (error) {
			// A wrong preset name is between the agent and Bambuddy. It tries again.
			if (isStarted) show({ status: "failed", error: signal?.aborted ? "Stopped" : error instanceof Error ? error.message : String(error) });
			throw error;
		}
	},
});

const cameraSnapshot = defineTool({
	name: "camera_snapshot",
	description: "Look through a printer's camera. The user sees the picture too.",
	parameters: obj({ printer_id: int() }),
	replay: "safe",
	execute: async ({ printer_id }, _tool, { abortSignal: signal }) => {
		const { data, mimeType } = await picture(`/printers/${printer_id}/camera/snapshot`, signal);
		return { output: [{ type: "image" as const, data: data.toString("base64"), mimeType }] };
	},
});

const designFile = defineTool({
	name: "design_file",
	description: "Get the library file id of a saved design's STL, for slice_model. The user also saves designs, so their newest version may be one you haven't seen.",
	parameters: obj({ design_id: opt(str({ description: "Omit to list the designs" })), version: opt(int({ description: "Default: the newest" })) }),
	execute: async ({ design_id: id, version }) => {
		const designs = await listDesigns();
		const found = designs.find((design) => design.id === id)?.versions.find(({ number }) => version === undefined || number === version);
		if (found) return text({ design_id: id, version: found.number, note: found.note, size_mm: found.size, library_file_id: await libraryFile(id!, found.number) });
		return text({ designs: designs.map(({ id, name, versions }) => ({ id, name, newest: versions[0]!.number })) }, id !== undefined);
	},
});

export const customTools: Tool[] = hasPrinter ? [designFile, findPresets, sliceModel, cameraSnapshot] : [];
