// Runs Bambu Studio's slicing engine in the browser. It is a separate program under the AGPL, loaded from /engines at
// run time and never part of this bundle.
import type { Verification } from "../../../src/api.ts";
import { type Layer } from "./gcode.ts";
import { project, type SliceSettings } from "../../../src/project.ts";

export type Sliced = { minutes: number; grams: number; layers: number; gcode: Uint8Array<ArrayBuffer>; warnings: string[] };

type Answer =
	| { kind: "progress"; percent: number; stage: string }
	| {
			kind: "done";
			plates: {
				gcode: Uint8Array<ArrayBuffer>;
				info: { slice_info?: { prediction?: string; weight?: string; outside?: boolean; warnings?: { msg?: string }[] } };
			}[];
			result: { return_code: number; error_string?: string };
	  }
	| { kind: "error"; message: string };

const ENGINE = () => new URL("/engines/slicer/", location.href).href;
let loading: Promise<[WebAssembly.Module, ArrayBuffer]> | undefined;

function load(): Promise<[WebAssembly.Module, ArrayBuffer]> {
	loading ??= Promise.all([
		WebAssembly.compileStreaming(fetch(`${ENGINE()}engine-st.wasm`)),
		fetch(`${ENGINE()}profiles.tar`).then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error("The printer profiles are missing")))),
	]).catch((error) => {
		loading = undefined;
		throw error;
	});
	return loading;
}

export async function slice(
	stl: Uint8Array,
	settings: SliceSettings,
	onProgress: (percent: number, stage: string) => void,
	signal: AbortSignal,
	verification?: Verification,
): Promise<Sliced> {
	onProgress(0, "Loading the slicer");
	const input = project(stl, settings);
	const [compiled, profiles] = await load();
	signal.throwIfAborted();
	const worker = new Worker(`${ENGINE()}bambu-engine-worker.mjs`, { type: "module" });
	const stop = () => worker.terminate();
	signal.addEventListener("abort", stop);
	try {
		const { plates, result } = await new Promise<Extract<Answer, { kind: "done" }>>((resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason));
			worker.onerror = ({ message }) => reject(new Error(message || "The slicer didn't start"));
			worker.onmessage = ({ data }: MessageEvent<Answer>) => {
				if (data.kind === "progress") onProgress(Math.max(0, Math.round(data.percent)), data.stage);
				else if (data.kind === "done") resolve(data);
				else reject(new Error(data.message));
			};
			worker.postMessage({ compiled, variant: "st", baseUrl: ENGINE(), profiles, input, plate: 1, presets: "resolve", logLevel: 1 });
		});
		const [plate] = plates;
		const info = plate?.info.slice_info;
		const grams = Number(info?.weight);
		if (result.return_code !== 0 || !plate || !grams) throw new Error(result.error_string || "The slicer made no print of this model");
		if (info?.outside) throw new Error("The model doesn't fit on the plate");
		worker.terminate();
		const targets = verification?.targets;
		const checked = targets?.toolpaths?.length || targets?.mechanics?.length || targets?.support_free;
		const own = (info?.warnings ?? []).flatMap(({ msg }) => (msg ? [msg] : []));
		const total = /^; total layer number: (\d+)/m.exec(new TextDecoder().decode(plate.gcode.subarray(0, 4096)));
		// The check takes the G-code with it, so nothing reads it after this.
		const { gcode, warnings } = checked ? await verify(plate.gcode, stl, settings.profile, verification!, signal) : { gcode: plate.gcode, warnings: [] };
		return {
			minutes: Math.max(1, Math.round(Number(info?.prediction) / 60)),
			grams,
			layers: Number(total?.[1] ?? 0),
			gcode,
			warnings: [...warnings, ...own],
		};
	} finally {
		signal.removeEventListener("abort", stop);
		worker.terminate();
	}
}

// Only load the checks when the design has requirements. Keep large G-code off the UI thread.
async function verify(
	gcode: Sliced["gcode"],
	stl: Uint8Array,
	profile: string,
	verification: Verification,
	signal: AbortSignal,
): Promise<Pick<Sliced, "gcode" | "warnings">> {
	signal.throwIfAborted();
	const worker = new Worker(new URL("./verify-worker.ts", import.meta.url), { type: "module" });
	try {
		return await new Promise((resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason));
			worker.onerror = ({ message }) => reject(new Error(message));
			worker.onmessage = ({ data }: MessageEvent<{ gcode?: Sliced["gcode"]; warnings?: string[]; error?: string }>) =>
				data.gcode ? resolve({ gcode: data.gcode, warnings: data.warnings ?? [] }) : reject(new Error(data.error));
			worker.postMessage({ gcode, stl, profile, verification }, [gcode.buffer]);
		});
	} finally {
		worker.terminate();
	}
}

export async function readLayers(source: string | Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Layer[]> {
	const worker = new Worker(new URL("./gcode-worker.ts", import.meta.url), { type: "module" });
	try {
		return await new Promise((resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason));
			worker.onerror = ({ message }) => reject(new Error(message));
			worker.onmessage = ({ data }: MessageEvent<{ layers?: Layer[]; error?: string }>) => (data.layers ? resolve(data.layers) : reject(new Error(data.error)));
			worker.postMessage(source);
		});
	} finally {
		worker.terminate();
	}
}
