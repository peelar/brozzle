// The everyday object a picture of a print has beside it, so that it shows how large the print is.
import type { Scene } from "./api.ts";

/** By the longest side of the print in mm. A small print next to a mug, or a large one next to a battery, would say little. */
export const besideOf = (longest: number): Exclude<Scene["beside"], "switch"> => (longest <= 70 ? "battery" : longest <= 140 ? "pencil" : "mug");
