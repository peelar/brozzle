import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { FitRequest } from "./api.ts";
import { joinStls } from "./bodies.ts";
import { command, measureBodies, read, run } from "./cad.ts";
import { sampleIndex } from "./fit-strip.ts";
import { Refused } from "./portable.ts";
import { printability } from "./printability.ts";
import { stlCorners } from "./project.ts";

type Region = NonNullable<FitRequest["sample"]>;

type Topology = {
	edges: { length: number; start: number[]; mid: number[]; end: number[] }[];
	faces: { area: number; centroid: number[]; surface_type: string; plane_normal?: number[]; cylinder?: { radius: number; axis: number[] } }[];
};

/** A conservative key for looking up earlier samples. Compare the CAD surfaces and boundaries:
 * even an identical round hole can be triangulated differently after a move. Keep the print axes.
 */
async function signature(client: Client, part: Awaited<ReturnType<typeof measureBodies>>[number]) {
	const { edges, faces } = await read<Topology>(client, "body_topology", { body: part.name });
	const round = (n: number) => Math.round(n * 10000);
	const local = (v: number[]) => v.map((n, i) => round(n - part.bbox.min[i]));
	const boundaries = edges
		.map(({ length, mid, start, end }) => JSON.stringify([round(length), local(mid), [local(start).join(","), local(end).join(",")].sort()]))
		.sort();
	const surfaces = faces
		.map(({ area, centroid, surface_type, plane_normal, cylinder }) =>
			JSON.stringify([surface_type, round(area), local(centroid), plane_normal?.map(round), cylinder && [round(cylinder.radius), cylinder.axis.map(round)]]),
		)
		.sort();
	return createHash("sha256")
		.update(JSON.stringify([round(part.volume_mm3), boundaries, surfaces]))
		.digest("hex");
}

/** Cut the selected body after each rebuild, in the coordinates the designer used. */
async function crop(client: Client, file: string, { at, size, body }: Region, nozzle: number) {
	const [length, width, height] = size;
	const bodies = await measureBodies(client);
	const selected = body ? bodies.find((b) => b.name === body) : bodies.length === 1 ? bodies[0] : undefined;
	if (!selected) throw new Refused("Choose one named body for the samples.");
	if (bodies.length > 1) await command(client, "solid.remove", { bodies: bodies.filter((b) => b !== selected).map((b) => b.name) });
	await command(client, "solid.box", { corner: at, length, width, height, operation: "intersect" });
	const cropped = await measureBodies(client);
	const part = cropped[0];
	if (
		cropped.length !== 1 ||
		!part?.closed ||
		!(part.volume_mm3 > 0) ||
		at.some((start, i) => part.bbox.min[i] < start - 0.001 || part.bbox.max[i] > start + size[i] + 0.001)
	) {
		throw new Refused("The section needs to cut one closed solid out of the selected body.");
	}
	await run(client, "export", { path: file });
	const stl = await readFile(file);
	const warning = printability(stl, nozzle).find((check) => check.kind !== "warping" && check.status !== "pass");
	if (warning) throw new Refused("Choose a section with a flat, supported base. " + warning.detail);
	const points = stlCorners(stl);
	const low = [Infinity, Infinity, Infinity],
		high = [-Infinity, -Infinity, -Infinity];
	for (const [i, n] of points.entries()) {
		low[i % 3] = Math.min(low[i % 3], n);
		high[i % 3] = Math.max(high[i % 3], n);
	}
	const key = await signature(client, part);
	return { stl, key, low, size: high.map((n, i) => n - low[i]) };
}

/** Translate only, keeping every feature in its modeled print orientation. */
function place({ stl, low }: Awaited<ReturnType<typeof crop>>, x: number, y: number) {
	const shift = [x - low[0], y - low[1], -low[2]];
	for (let i = 84; i < stl.length; i += 50) {
		for (let j = 0; j < 9; j++) {
			const offset = i + 12 + j * 4;
			stl.writeFloatLE(stl.readFloatLE(offset) + shift[j % 3], offset);
		}
	}
	return stl;
}

export async function makeSamples(
	client: Client,
	folder: string,
	sample: Region,
	widths: number[],
	original: number,
	nozzle: number,
	rebuild: (value: number) => Promise<void>,
) {
	const pieces = [];
	let sampleKey: string | undefined;
	for (const value of new Set([...widths, original])) {
		await rebuild(value);
		const piece = await crop(client, join(folder, "sample-" + pieces.length + ".stl"), sample, nozzle);
		if (value === original) sampleKey = piece.key;
		if (widths.includes(value)) pieces.push(piece);
	}
	if (new Set(pieces.map((p) => p.key)).size !== 3)
		throw new Refused("At least two samples have the same shape. Include the feature that changes with this parameter.");
	// Long rails run side by side along their short axis without having to turn them.
	const width = Math.max(...pieces.map((p) => p.size[0]));
	const depth = Math.max(...pieces.map((p) => p.size[1]));
	const column = width > 50 && width > depth;
	const pitch = Math.max(12, Math.ceil(column ? depth : width) + 4);
	const rail = await sampleIndex(client, folder, pitch, column);
	const parts = pieces.map((p, i) => place(p, column ? 12 : (i + 0.5) * pitch - p.size[0] / 2, column ? (2.5 - i) * pitch - p.size[1] / 2 : 12));
	return { stl: Buffer.from(joinStls([...parts, rail])), sampleKey };
}
