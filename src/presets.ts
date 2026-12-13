// What slicing offers, for the agent and for the slicer in the browser. Runs on both sides.
import type { Mode } from "./api.ts";

/** The printer profile used when nobody names one. A profile says what G-code fits. Which printer runs it is chosen per queued job. */
export const PRINTER = "Bambu Lab P1S 0.4 nozzle";
export const PLATES = ["Textured PEI Plate", "High Temp Plate", "Engineering Plate", "Cool Plate", "Supertack Plate"] as const;

/** `process` is the start of a Bambu process preset's name. */
export const MODES: Record<Mode, { process: string; settings: Record<string, string | number> }> = {
	prototype: { process: "0.28mm Extra Draft", settings: { wall_loops: 2, sparse_infill_density: "8%" } },
	standard: { process: "0.20mm Standard", settings: {} },
	production: { process: "0.08mm High Quality", settings: { wall_loops: 4, sparse_infill_density: "20%" } },
};
