import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { defineTool } from "@earendil-works/pi-durable";
import { compile, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { SavedVersion } from "./api.ts";
import { command, measurePrintable, run } from "./cad.ts";
import { createQueue, DESIGNS, listDesigns, oneAtATime, versionFile, versionNumbers, withCad, writeVersion } from "./designs.ts";
import { text } from "./mcp.ts";
import { cleanText, Refused } from "./portable.ts";
import { adoptDesign } from "./projects.ts";
import type { analyse } from "./remix-geometry.ts";
import type { Hole, MeshReport, RemixPreview, RemixRequest, RemixSave, RemixTarget } from "./remix-types.ts";

const maxBytes = 8 * 1024 * 1024;
const saved = {
	design: str({ pattern: "^[a-z0-9][a-z0-9-]{0,99}$", description: "Design id from list_designs" }),
	version: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};
const upload = { stl: str({ maxLength: 4 * Math.ceil(maxBytes / 3), minLength: 4 }) };
const edit = {
	operation: oneOf(["repair", "scale", "hole"]),
	percent: opt(num({ minimum: 1, maximum: 1000, description: "Uniform scale in percent, e.g. 110 for 10% larger" })),
	hole: opt(int({ minimum: 0, maximum: 31, description: "Zero-based index from inspect_mesh" })),
	x: opt(num({ minimum: -10000, maximum: 10000, description: "New absolute X centre in mm" })),
	y: opt(num({ minimum: -10000, maximum: 10000, description: "New absolute Y centre in mm" })),
	diameter: opt(num({ minimum: 0.2, maximum: 10000, description: "Hole diameter in mm" })),
};
const copy = {
	hash: str({ pattern: "^[a-f0-9]{64}$", description: "Exact hash from preview_remix" }),
	name: str({ pattern: "\\S", maxLength: 80 }),
	request: str({ pattern: "^[a-zA-Z0-9_-]{8,64}$", description: "A new unique save id. Reuse only on a retry." }),
};
const inspect = [compile(obj(saved)), compile(obj(upload))];
const preview = [compile(obj({ ...saved, ...edit })), compile(obj({ ...upload, ...edit }))];
const save = [compile(obj({ ...saved, ...edit, ...copy })), compile(obj({ ...upload, ...edit, ...copy }))];

// The studio's browser can upload a binary STL for repair before SolidCraft would accept it.
// Agent schemas above accept only immutable workspace versions.
async function source(input: RemixTarget) {
	if ("stl" in input) {
		const bytes = Buffer.from(input.stl, "base64");
		if (bytes.length > maxBytes || bytes.toString("base64") !== input.stl) throw new Refused("Choose a binary STL up to 8 MB.");
		return bytes;
	}
	if (!(await versionNumbers(input.design)).includes(input.version)) throw new Refused("Choose a saved design version.");
	const path = join(DESIGNS, input.design, "v" + input.version, "model.stl");
	if ((await stat(path)).size > maxBytes) throw new Refused("Use a mesh up to 8 MB.");
	return readFile(path);
}

const queue = createQueue();
async function mesh(stl: Uint8Array, scale?: number) {
	const worker = new Worker(new URL("./remix-worker.ts", import.meta.url), {
		workerData: { stl, scale },
		env: {},
		execArgv: [],
		resourceLimits: { maxOldGenerationSizeMb: 320 },
	});
	const timer = setTimeout(() => void worker.terminate(), 20_000);
	try {
		return await new Promise<ReturnType<typeof analyse>>((resolve, reject) => {
			worker.once("message", (result) => (result.error ? reject(new Refused(result.error)) : resolve(result)));
			worker.once("error", reject);
			worker.once("exit", () => reject(new Refused("Mesh inspection stopped. Try a smaller file.")));
		});
	} finally {
		clearTimeout(timer);
		await worker.terminate();
	}
}

export async function inspectRemix(input: unknown): Promise<MeshReport> {
	if (!inspect[0].check(input) && !inspect[1].check(input)) throw new Refused("Choose a saved version or a binary STL up to 8 MB.");
	return queue(async () => (await mesh(await source(input))).report);
}

function holesFor(input: RemixRequest, report: MeshReport): Hole[] {
	const { hole, x, y, diameter } = input;
	const { plate, holes } = report;
	if (report.canRepair || !plate || hole === undefined || !holes[hole]) throw new Refused("Choose a detected through-hole on a clean rectangular plate.");
	const previous = holes[hole];
	const next = { x: x ?? previous.x, y: y ?? previous.y, diameter: diameter ?? previous.diameter };
	if (next.x === previous.x && next.y === previous.y && next.diameter === previous.diameter) throw new Refused("Change the hole centre or diameter.");
	const radius = next.diameter / 2;
	const left = next.x - plate.x,
		front = next.y - plate.y;
	if (Math.min(left, front, plate.width - left, plate.depth - front) <= radius) throw new Refused("Keep the hole inside the plate.");
	if (holes.some((h, i) => i !== hole && Math.hypot(next.x - h.x, next.y - h.y) <= radius + h.diameter / 2)) throw new Refused("Keep the holes separate.");
	return holes.map((h, i) => (i === hole ? next : h));
}

async function build(input: RemixRequest, save?: RemixSave, author?: string): Promise<RemixPreview | SavedVersion> {
	const { operation, percent } = input;
	if (operation !== "hole" && [input.hole, input.x, input.y, input.diameter].some((v) => v !== undefined))
		throw new Refused("Only hole edits take hole measurements.");
	if (operation === "scale" ? percent === undefined || percent === 100 : percent !== undefined)
		throw new Refused("Only scaling takes a percentage. Choose a scale other than 100%.");
	const original = await source(input);
	const scale = operation === "hole" ? undefined : operation === "repair" ? 1 : percent! / 100;
	const { report, z, bytes } = await mesh(original, scale);
	const holes = operation === "hole" ? holesFor(input, report) : undefined;
	const origin = "design" in input ? input.design + " v" + input.version : "imported STL";
	const old = holes && report.holes[input.hole!];
	const note =
		(old
			? "Hole " +
				(input.hole! + 1) +
				" · " +
				(["x", "y", "diameter"] as const)
					.filter((field) => input[field] !== undefined && old[field] !== input[field])
					.map((field) => (field === "diameter" ? "Ø" : field.toUpperCase()) + " " + old[field] + " → " + input[field] + " mm")
					.join(" · ")
			: operation === "repair"
				? "Repaired mesh"
				: "Scaled to " + percent + "%") +
		" from " +
		origin +
		".";
	return withCad(async (client, folder) => {
		const path = join(folder, "preview.stl");
		if (holes) {
			const { x, y, width, depth, thickness } = report.plate!;
			await command(client, "solid.box", { corner: [x, y, z], length: width, width: depth, height: thickness });
			for (const [i, h] of holes.entries()) {
				const parameter = "hole" + (i + 1);
				const changes = { [parameter + "X"]: h.x + " mm", [parameter + "Y"]: h.y + " mm", [parameter + "Diameter"]: h.diameter + " mm" };
				for (const [name, expression] of Object.entries(changes)) await command(client, "parameters.add", { name, expression });
				await command(client, "solid.cylinder", {
					base: [parameter + "X", parameter + "Y", z],
					radius: parameter + "Diameter / 2",
					height: thickness,
					operation: "cut",
				});
			}
		} else {
			const inputFile = join(folder, "remix.stl");
			await writeFile(inputFile, bytes!);
			await run(client, "open", { path: inputFile });
		}
		await measurePrintable(client);
		await run(client, "export", { path });
		const stl = await readFile(path);
		const after = (await mesh(stl)).report;
		if (!after.closed || after.canRepair) throw new Refused("Could not verify a clean, closed result.");
		if (
			holes &&
			(!after.plate ||
				holes.length !== after.holes.length ||
				holes.some((h) => !after.holes.some((a) => Math.hypot(h.x - a.x, h.y - a.y, h.diameter - a.diameter) < 0.001)))
		)
			throw new Refused("The rebuilt plate did not match all requested holes.");
		const hash = createHash("sha256").update(original).update(note).update(stl).digest("hex");
		if (!save) return { report: after, stl: stl.toString("base64"), hash, note };
		if (hash !== save.hash) throw new Refused("The mesh differs from the preview. Preview this change again.");
		const name = cleanText(save.name, 80);
		const key = "remix:" + save.request + ":";
		const request = key + hash;
		return oneAtATime(async () => {
			for (const { id } of await listDesigns()) {
				const first = await versionFile(id, 1);
				if (first.request?.startsWith(key)) {
					if (first.request !== request) throw new Refused("This save id was already used for a different remix.");
					return { design: id, version: 1 };
				}
			}
			// A remix of someone else's model still credits them.
			const credit = "design" in input ? (await versionFile(input.design, input.version)).credit : undefined;
			const { design, version } = await writeVersion(client, { design: null, name, kind: "one-off", note, request, author, ...(credit && { credit }) });
			return { design, version };
		});
	});
}

export async function previewRemix(input: unknown): Promise<RemixPreview> {
	if (!preview[0].check(input) && !preview[1].check(input)) throw new Refused("Check the source, operation and measurements.");
	return queue(async () => (await build(input)) as RemixPreview);
}

export async function saveRemix(input: unknown, author?: string): Promise<SavedVersion> {
	if (!save[0].check(input) && !save[1].check(input)) throw new Refused("Preview first and supply the hash, name and a unique request id.");
	return queue(async () => (await build(input, input, author)) as SavedVersion);
}

async function response(action: () => Promise<unknown>) {
	try {
		return text(await action());
	} catch (error) {
		if (error instanceof Refused) return text(error.message, true);
		throw error;
	}
}

export const inspectMesh = defineTool({
	name: "inspect_mesh",
	description:
		"Inspect one saved STL for defects and through-holes on a rectangular plate. Hole coordinates are absolute mm. Closed describes one connected shell, not physical fit.",
	parameters: obj(saved),
	replay: "safe",
	execute: (input) => response(() => inspectRemix(input)),
});
export const previewMesh = defineTool({
	name: "preview_remix",
	description:
		"After inspect_mesh, preview a repair, uniform scale, or change one plate hole. Rectangular plates are rebuilt with editable hole dimensions. No save. Use the returned hash with save_remix.",
	parameters: obj({ ...saved, ...edit }),
	replay: "safe",
	execute: (input) =>
		response(async () => {
			const { report, hash, note } = await previewRemix(input);
			return { report, hash, note };
		}),
});
export const saveMesh = defineTool({
	name: "save_remix",
	description:
		"Save a reviewed preview as a separate design. Supply the same operation and values, its preview hash, a name and a unique request id. Original versions are unchanged.",
	parameters: obj({ ...saved, ...edit, ...copy }),
	replay: "unsafe",
	executionMode: "sequential",
	execute: (input, tool, context) =>
		response(async () => {
			const saved = await saveRemix(input, "agentName" in tool && typeof tool.agentName === "string" ? tool.agentName : "Brozzle");
			const project = await tool.commit((tx) => adoptDesign(tx, { design: saved.design, name: input.name, chat: String(tool.conversationId) }), context);
			return { ...saved, project };
		}),
});
