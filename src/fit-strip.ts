import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { FitRequest } from "./api.ts";
import { run } from "./cad.ts";
import { stripGeometry } from "./fit-geometry.ts";
import { Refused } from "./portable.ts";

// Rectangular strokes, in mm. Cutting into the face keeps the letters on the same
// side as the plug, with no font or external asset required on the studio host.
const labels = [
	[
		[0, 0, 1, 5],
		[3, 0, 1, 5],
		[1, 4, 2, 1],
		[1, 2, 2, 1],
	],
	[
		[0, 0, 1, 5],
		[1, 4, 2.5, 1],
		[1, 2, 2.5, 1],
		[1, 0, 2.5, 1],
		[3, 3, 1, 1],
		[3, 1, 1, 1],
	],
	[
		[0, 0, 1, 5],
		[1, 4, 3, 1],
		[1, 0, 3, 1],
	],
] as const;

/** Build an upright wall with three through openings and a rear foot on the bed. */
export async function makeStrip(client: Client, folder: string, { widths, height, wall }: FitRequest): Promise<Buffer> {
	const { pitch, length, top, foot } = stripGeometry({ widths, height, wall });
	const box = (corner: number[], length: number, width: number, height: number, operation: "new" | "join" | "cut") => ({
		command: "solid.box",
		params: { corner, length, width, height, operation },
	});
	const commands = [box([0, 0, 0], length, wall, top, "new"), box([0, wall, 0], length, foot, 1.6, "join")];
	let volume = length * (wall * top + foot * 1.6);
	for (const [i, width] of widths.entries()) {
		const x = (i + 0.5) * pitch;
		commands.push(box([x - width / 2, -1, 5], width, wall + 2, height, "cut"));
		volume -= width * wall * height;
		for (const [dx, dz, w, h] of labels[i]) {
			commands.push(box([x - 2 + dx, -1, top - 7 + dz], w, 1.5, h, "cut"));
			volume -= w * h * 0.5;
		}
	}
	await run(client, "new_design", { name: "Fit test" });
	await run(client, "batch", { commands });
	// SolidCraft can report success on a missed cut. Check the finished solid before export.
	const [measurement] = (await run(client, "measure", {})).output;
	const { bodies, total } = JSON.parse(measurement.type === "text" ? measurement.text : "{}");
	if (bodies?.length !== 1 || !bodies[0].closed || !(Math.abs(total?.volume_mm3 - volume) < 0.01))
		throw new Refused("Couldn’t verify the fit strip. Try different dimensions.");
	const path = join(folder, "strip.stl");
	await run(client, "export", { path });
	return readFile(path);
}
