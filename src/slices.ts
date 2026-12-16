// What the agent slices, kept so that the page can show it while it runs and afterwards.
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Slice } from "./api.ts";
import { DATA_DIR } from "./auth.ts";

const FILE = join(DATA_DIR, "slices.json");
const KEPT = 50;

function load(): Slice[] {
	try {
		// The agent repeats a slicing that a restart cut short, under the same id.
		return (JSON.parse(readFileSync(FILE, "utf8")) as Slice[]).map((slice) =>
			slice.status === "slicing" ? { ...slice, status: "failed", error: "Interrupted by a restart" } : slice,
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return [];
	}
}

let slices = load();
const changed = new Set<() => void>();
export function onSlicesChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}
export const getSlices = () => slices;

let writing: Promise<void> = Promise.resolve();
/** Adds a slicing, or changes the one with the same id. */
export function putSlice(slice: Slice): Promise<void> {
	const isKnown = slices.some(({ id }) => id === slice.id);
	slices = isKnown ? slices.map((other) => (other.id === slice.id ? slice : other)) : [slice, ...slices].slice(0, KEPT);
	for (const listener of changed) listener();
	const pending = writing
		.then(() => mkdir(DATA_DIR, { recursive: true }))
		.then(() => writeFile(`${FILE}.tmp`, JSON.stringify(slices)))
		.then(() => rename(`${FILE}.tmp`, FILE));
	writing = pending.catch((error) => console.error("The slicings weren't saved:", error));
	return pending;
}
