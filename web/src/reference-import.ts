import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import type { Reference } from "../../src/api.ts";
import { post } from "./studio.ts";

export type Imported = Pick<Reference, "width" | "depth" | "height"> & { mesh: string };

export const ImportStep = Command.make("ImportStep", { args: { file: Schema.instanceOf(File) } }, ({ file }) =>
	Effect.tryPromise({
		try: (signal) => {
			const form = new FormData();
			form.set("file", file);
			return post<Imported>("projects/reference", form, signal);
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (model) => ({ model, error: "" }), onFailure: (error) => ({ model: null, error }) })),
);

/** Load one display mesh per distinct STEP import. The printable STL stays separate. */
export async function loadReferences(parts: Reference[], signal: AbortSignal) {
	const files = new Map<string, Uint8Array>();
	const ids = new Set(parts.flatMap((part) => (part.mesh ? [part.mesh] : [])));
	await Promise.all(
		Array.from(ids, async (id) => {
			try {
				const response = await fetch("/api/projects/reference/" + id + ".stl", { signal });
				if (!response.ok) return;
				const data = await response.arrayBuffer();
				if (data.byteLength > 84 && data.byteLength === 84 + 50 * new DataView(data).getUint32(80, true)) files.set(id, new Uint8Array(data));
			} catch {
				// A missing file still has a useful bounding box. The viewer identifies these parts.
			}
		}),
	);
	return files;
}
