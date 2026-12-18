// How a design grew. The designer sends many steps at once, so the page would see the part jump to its end. A second
// CAD program goes through the same steps on a copy, and the designer doesn't wait for it.
import { randomUUID } from "node:crypto";
import { copyFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { openCad, run } from "./cad.ts";

/** More steps than this are too many to watch, so some are left out. The last never is. */
const MAX_STEPS = 24;
const MAX_BYTES = 48 * 1024 * 1024;
/** A part that takes longer to go through is shown as it is in the end. */
const LIMIT = 3_000;

/** The places in the history to stop at, after `from` and up to `to`. */
export function stops(from: number, to: number, most = MAX_STEPS): number[] {
	const all = to - from;
	const count = Math.min(all, most);
	return Array.from({ length: count }, (_, i) => from + Math.round(((i + 1) * all) / count));
}

/**
 * Copies the file at once and answers with a function that makes an STL of every shape on the way. It answers with
 * nothing when there is no more than one shape to see, or when it takes too long.
 */
export async function growth(folder: string, file: string, from: number, to: number): Promise<() => Promise<Buffer[]>> {
	const id = randomUUID();
	const copy = join(folder, `${id}-growth.sc`);
	const path = join(folder, `${id}-growth.stl`);
	await copyFile(file, copy);
	return async () => {
		const client = await openCad([folder]).catch(() => undefined);
		const timer = setTimeout(() => void client?.close(), LIMIT);
		const shapes: Buffer[] = [];
		let size = 0;
		try {
			if (!client) return [];
			await run(client, "open", { path: copy });
			for (const position of stops(from, to)) {
				await run(client, "call_command", { id: "timeline.roll_to", params: { position } });
				await rm(path, { force: true });
				// A sketch before the first body leaves nothing to export.
				const isShape = await run(client, "export", { path }).then(
					() => true,
					() => false,
				);
				const shape = isShape && (await readFile(path));
				// A sketch or a plane changes nothing that can be seen.
				if (!shape || shapes.at(-1)?.equals(shape)) continue;
				shapes.push(shape);
				if ((size += shape.length) > MAX_BYTES) return [];
			}
			return shapes.length > 1 ? shapes : [];
		} catch {
			return [];
		} finally {
			clearTimeout(timer);
			await client?.close().catch(() => undefined);
			for (const left of [copy, path]) await rm(left, { force: true });
		}
	};
}
