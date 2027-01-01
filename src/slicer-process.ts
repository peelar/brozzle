// Runs Bambu Studio's slicing engine once and exits. The engine is a separate program under the AGPL, loaded from where
// `npm run engines` put it. In a process of its own, a crash or a model that takes too long can't take the studio along.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { archiveWith, engineFile, type Preset } from "./profiles.ts";

export type SlicerAnswer =
	| { kind: "progress"; percent: number; stage: string }
	| { kind: "done"; gcode: Uint8Array | undefined; info: SliceInfo | undefined; error: string | undefined }
	| { kind: "error"; message: string };

export type SliceInfo = {
	prediction: string;
	weight: string;
	first_layer_time: string;
	outside: boolean;
	support_used: boolean;
	label_object_enabled: boolean;
	nozzle_diameters: string;
	filaments: { id: number; tray_info_idx: string; type: string; color: string; used_m: number; used_g: number }[];
	objects: { identify_id: number; name: string }[];
	warnings: { msg?: string }[];
	bbox?: { x: number; y: number; width: number; depth: number };
};

type Run = (
	create: unknown,
	job: object,
) => Promise<{
	plates: { gcode: Uint8Array; info: { slice_info: SliceInfo; objects?: { bbox: NonNullable<SliceInfo["bbox"]> }[] } }[];
	result: { return_code: number; error_string?: string };
}>;

const answer = (message: SlicerAnswer) => new Promise<void>((resolve) => process.send!(message, () => resolve()));

process.once("message", async ({ input, filaments }: { input: Uint8Array; filaments: Preset[] }) => {
	// The engine's loader has to be a file, and is kept compressed.
	const folder = mkdtempSync(join(tmpdir(), "brozzle-slicer-"));
	try {
		for (const name of ["bambu-engine-core.mjs", "engine-st.mjs"]) writeFileSync(join(folder, name), engineFile(name));
		const load = (name: string) => import(pathToFileURL(join(folder, name)).href);
		const { runSlice } = (await load("bambu-engine-core.mjs")) as { runSlice: Run };
		const { default: create } = await load("engine-st.mjs");
		let last = "";
		const { plates, result } = await runSlice(create, {
			wasmModule: await WebAssembly.compile(new Uint8Array(engineFile("engine-st.wasm"))),
			profiles: archiveWith(filaments),
			input,
			plate: 1,
			presets: "resolve",
			logLevel: 1,
			onProgress(percent: number, stage: string) {
				const name = stage.replace(/: layer \d+$/, "");
				if (last !== (last = `${percent} ${name}`)) void answer({ kind: "progress", percent: Math.max(0, Math.round(percent)), stage: name });
			},
		});
		const [plate] = plates;
		const bbox = plate?.info.objects?.[0]?.bbox;
		await answer({
			kind: "done",
			gcode: plate?.gcode,
			info: plate && { ...plate.info.slice_info, ...(bbox ? { bbox } : {}) },
			error: result.return_code === 0 ? undefined : result.error_string || "The slicer failed",
		});
	} catch (error) {
		await answer({ kind: "error", message: error instanceof Error ? error.message : String(error) });
	} finally {
		rmSync(folder, { recursive: true, force: true });
		process.exit();
	}
});
