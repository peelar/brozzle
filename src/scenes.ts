// What a saved version looks like in use: the real bodies in their filament, the bought parts around them at their real
// size, and a table or wall. The agent says what is there. CAD exports the saved shapes and checks where the bought parts
// sit, and the page draws it with light and shadow. No image model takes part, so the print can't come out different.
// A version that has one opens on it. One without shows the same way as it is saved, which the page does by itself.
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, compile, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { PlateArea, Scene } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { besideOf } from "./beside.ts";
import { boughtFor, lying, resizedIn } from "./bought.ts";
import { command, measureBodies, measurePrintable, run } from "./cad.ts";
import { colorsOf, oneAtATime, readJson, versionFile, withCad } from "./designs.ts";
import { layersOf, nearest, overlaps, place, placement, savedVersion, standing, target } from "./instructions.ts";
import type { Output } from "./mcp.ts";
import { movesTogether } from "./plates.ts";
import { cleanText, Refused } from "./portable.ts";

const folder = resolve(DATA_DIR, "scenes");
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Bought parts may stand this far off the print, in mm, before the agent hears of it. */
const GAP = 1;
const MOST = 60;

const color = str({ pattern: "^#[0-9a-fA-F]{6}$", description: "#rrggbb" });
const mm = (description: string, minimum = -2000) => arr(num({ minimum, maximum: 2000 }), { minItems: 3, maxItems: 3, description });
const parameters = obj({
	...target,
	filament: {
		...color,
		description:
			"#rrggbb of the filament: the one the user named, else the loaded spool's, else a guess you name as one. Bodies with colors of their own keep those",
	},
	bodies: opt(
		arr(obj({ body: str({ minLength: 1, maxLength: 200 }), color: opt(color), ...placement }), {
			maxItems: 50,
			description: "Only for bodies in another filament, or that go somewhere else than where they lie for printing, as in make_instructions",
		}),
	),
	stands: opt(
		mm(
			"Degrees about X, then Y, then Z, that turn the whole from how it is printed to how it is used. Its front then faces -Y and up is +Z. Default: as printed",
		),
	),
	setting: oneOf(["table", "wall"], { description: "On a table, or with its back (+Y once turned) against a wall" }),
	bought: arr(
		obj({
			name: str({ pattern: "\\S", maxLength: 60, description: "One of them, e.g. Keycap" }),
			shape: oneOf(["box", "cylinder", "keycap"], { description: "A keycap is a box that narrows to the top" }),
			size: mm(
				"Real outer size along X, Y and Z in mm, before `turn`. A cylinder stands along Z. A part whose size the project knows is drawn at that size",
				0.1,
			),
			radius: opt(num({ minimum: 0, maximum: 100, description: "Of a box's edges, in mm" })),
			color,
			finish: opt(oneOf(["plastic", "paper", "metal"])),
			at: arr(mm("The centre of its underside, in the coordinates of the saved model"), { minItems: 1, maxItems: MOST, description: "One place for each" }),
			turn: opt(mm("Degrees about X, then Y, then Z, about `at`")),
			labels: opt(arr(str({ maxLength: 40 }), { maxItems: MOST, description: "What the top of each shows: a few words or an emoji, one for each place" })),
		}),
		{
			maxItems: 20,
			description:
				"What the print holds or the user adds to it in use, such as a phone, keycaps, cards or a display, and only what the user or the project names. Leave out what stays hidden inside",
		},
	),
});
const schema = compile(parameters);
type Request = Static<typeof parameters>;
type Bought = Request["bought"][number];

const changed = new Set<() => void>();
export function onScenesChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

export async function listScenes(): Promise<Scene[]> {
	const names = await readdir(folder).catch((error) => {
		if (!missing(error)) throw error;
		return [];
	});
	const all = await Promise.all(names.filter(isId).map((id) => readJson<Scene>(join(folder, id, "scene.json"))));
	const scenes = all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return Promise.all(scenes.map(async (scene) => ({ ...scene, ...resizedIn(await boughtFor(scene.design, 60), scene.bought) })));
}

/** Gives a design's copy the pictures in use of the original. */
export async function copyScenes(design: string, copy: string): Promise<void> {
	for (const { resized: _resized, ...scene } of await listScenes()) {
		if (scene.design !== design) continue;
		const id = randomUUID().replaceAll("-", "");
		const work = join(folder, `.${id}`);
		await cp(join(folder, scene.id), work, { recursive: true });
		await writeFile(join(work, "scene.json"), JSON.stringify({ ...scene, id, design: copy }));
		await rename(work, join(folder, id));
		for (const listener of changed) listener();
	}
}

export async function scenePart(id: string, index: number): Promise<Buffer | undefined> {
	if (!isId(id)) return undefined;
	return readFile(join(folder, id, `${index}.stl`)).catch((error) => {
		if (!missing(error)) throw error;
		return undefined;
	});
}

const round = (n: number) => Number(n.toFixed(1));
const AXES = [
	[1, 0, 0],
	[0, 1, 0],
	[0, 0, 1],
];
async function turnAbout(client: Client, bodies: string[], turn: readonly number[] | undefined, origin: readonly number[]) {
	for (const [i, angle] of (turn ?? []).entries()) if (angle) await command(client, "solid.move", { bodies, axis: AXES[i], angle: `${angle} deg`, origin });
}

/** Puts a stand-in for each bought part into the open design, and says which body stands for which. */
async function add(client: Client, bought: Bought[]): Promise<Map<string, string>> {
	const names = new Map<string, string>();
	for (const [i, part] of bought.entries()) {
		const [length, width, height] = part.size as [number, number, number];
		for (const [n, at] of part.at.entries()) {
			const body = `bought-${i}-${n}-${randomUUID().slice(0, 8)}`;
			const [x, y, z] = at as [number, number, number];
			await command(
				client,
				part.shape === "cylinder" ? "solid.cylinder" : "solid.box",
				part.shape === "cylinder"
					? { base: at, radius: Math.min(length, width) / 2, height, body_name: body, operation: "new" }
					: { corner: [x - length / 2, y - width / 2, z], length, width, height, body_name: body, operation: "new" },
			);
			await turnAbout(client, [body], part.turn, at);
			await command(client, "appearance.assign", { bodies: [body], color: part.color });
			names.set(body, part.at.length > 1 ? `${part.name} ${n + 1}` : part.name);
		}
	}
	return names;
}

/** Brings the plates of a design with several close together, each with the bought parts that are on it, and says where those are then. */
async function closeUp(client: Client, bought: Bought[], plates: readonly PlateArea[] = []): Promise<Bought[]> {
	if (!plates.length) return bought;
	const bodies = await measureBodies(client);
	const places = bought.flatMap(({ size, at }) => at.map((place) => ({ size, place })));
	const moves = movesTogether(
		plates.map(({ area }) => area),
		[
			...bodies.map(({ bbox: { min, max } }) => [min[0]!, min[1]!, max[0]!, max[1]!] as const),
			...places.map(({ size: [length = 0, width = 0], place: [x = 0, y = 0] }) => [x - length / 2, y - width / 2, x + length / 2, y + width / 2] as const),
		],
	);
	for (const [i, { name }] of bodies.entries()) await command(client, "solid.move", { bodies: [name], translate: [...moves[i]!, 0] });
	let next = bodies.length;
	return bought.map((part) => ({
		...part,
		at: part.at.map(([x = 0, y = 0, z = 0]) => {
			const [dx, dy] = moves[next++]!;
			return [x + dx, y + dy, z];
		}),
	}));
}

/** What doesn't sit right, in sentences. The person sees those that stay. */
async function check(client: Client, printed: string[], names: Map<string, string>): Promise<string[]> {
	const bought = [...names.keys()];
	if (!bought.length) return [];
	const { found, complete } = await overlaps(client, { bodies: bought, against: "*" });
	const name = (body: string) => names.get(body) ?? body;
	const warnings = found.map(({ a, b, volume_mm3 }) => `${name(a)} and ${name(b)} overlap by ${round(volume_mm3)} mm³.`);
	if (!complete) warnings.push("Not every part could be checked for overlaps.");
	const gaps = await nearest(client, bought, printed);
	let isMeasured = true;
	for (const body of bought) {
		const others = bought.filter((other) => other !== body);
		const toPrint = gaps.get(body);
		// It may rest on another bought part instead.
		const toOthers = toPrint === undefined || toPrint > GAP ? await nearest(client, [body], others) : undefined;
		const gap = Math.min(toPrint ?? Infinity, toOthers?.get(body) ?? Infinity);
		if (gap <= GAP) continue;
		if (toPrint === undefined || (others.length && !toOthers?.has(body))) isMeasured = false;
		else warnings.push(`${name(body)} is ${round(gap)} mm away from everything else.`);
	}
	if (complete && !isMeasured) warnings.push("Not every part could be checked for gaps.");
	return warnings;
}

export async function makeScene(input: unknown, taskId?: string): Promise<{ scene: Scene; picture?: Buffer | undefined }> {
	if (!schema.check(input)) {
		const issue = schema.errors(input)[0]!;
		throw new Refused(`Invalid field ${issue.path || "scene"} (${issue.message}).`);
	}
	const { design, version, filament, bodies = [], setting, stands = [0, 0, 0] } = input;
	const known = await boughtFor(design, 60);
	let bought: Bought[] = input.bought.map((part) => {
		const reference = known(part.name);
		return reference ? { ...part, size: lying(reference, part.size) } : part;
	});
	if (bought.reduce((sum, { at }) => sum + at.length, 0) > MOST) throw new Refused(`Show at most ${MOST} bought parts.`);
	for (const { name, labels, at } of bought) {
		if (labels && labels.length !== at.length) throw new Refused(`${name} has ${at.length} places and ${labels.length} labels. Give one for each.`);
	}
	const source = await savedVersion(design, version);
	const id = createHash("sha256")
		.update(JSON.stringify([taskId ?? randomUUID(), input]))
		.digest("hex")
		.slice(0, 32);
	const work = join(folder, `.${id}`);
	return oneAtATime(async () => {
		const existing = await readJson<Scene>(join(folder, id, "scene.json")).catch(() => undefined);
		// Only the agent looks at this one, so what the person sees doesn't wait for it.
		const checkPicture = () => readFile(join(folder, id, "check.png")).catch(() => undefined);
		if (existing) return { scene: existing, picture: await checkPicture() };
		await rm(work, { recursive: true, force: true });
		await mkdir(work, { recursive: true });
		try {
			const made = await withCad(async (client, scratch) => {
				await run(client, "open", { path: source });
				const stood = await measureBodies(client);
				const printed = stood.map(({ name }) => name);
				const unknown = bodies.find(({ body }) => !printed.includes(body));
				if (unknown) throw new Refused(`There is no body ${unknown.body}. The bodies are ${printed.join(", ")}.`);
				const own = new Map(bodies.map((entry) => [entry.body, entry]));
				const designed = await colorsOf(client);
				const colors = stood.map(({ name, bbox }) => (own.get(name)?.color ? undefined : designed.shown(name, [bbox.min[2]!, bbox.max[2]!])));
				for (const entry of bodies) await place(client, entry.body, entry);
				const colorOf = (i: number) => own.get(printed[i]!)?.color ?? colors[i]?.color ?? filament;
				bought = await closeUp(client, bought, (await versionFile(design, version)).plates);
				const sits = new Map((await measureBodies(client)).map(({ name, bbox }) => [name, bbox]));
				for (const [index, body] of printed.entries()) {
					const path = join(scratch, "part.stl");
					await command(client, "file.export", { path, bodies: [body] });
					await writeFile(join(work, `${index}.stl`), await readFile(path));
					await command(client, "appearance.assign", { bodies: [body], color: colorOf(index) });
				}
				const longest = Math.max(...(await measurePrintable(client)));
				const names = await add(client, bought);
				const warnings = await check(client, printed, names);
				await turnAbout(client, [...printed, ...names.keys()], stands, [0, 0, 0]);
				const path = join(scratch, "check.png");
				await run(client, "screenshot", { view: "iso", source: "model", grid: false, axes: false, width: 800, height: 600, path }).then(
					async () => writeFile(join(work, "check.png"), await readFile(path)),
					(error: Error) => console.error("The check of a picture in use wasn't drawn:", error.message),
				);
				return {
					beside: setting === "wall" ? ("switch" as const) : besideOf(longest),
					printed: printed.map((name, i) => {
						const [layers, bands] = [layersOf(own.get(name)?.turn), colors[i]?.bands];
						return { name, color: colorOf(i), layers, ...(bands && { bands, base: standing(stood[i]!.bbox, sits.get(name)!, layers).base }) };
					}),
					warnings,
				};
			});
			const scene: Scene = {
				id,
				design,
				version,
				createdAt: new Date().toISOString(),
				setting,
				stands: stands as Scene["stands"],
				...made,
				bought: bought.map((part) => ({
					...part,
					name: cleanText(part.name, 60),
					...(part.labels && { labels: part.labels.map((label) => cleanText(label, 40)) }),
				})) as Scene["bought"],
			};
			await writeFile(join(work, "scene.json"), JSON.stringify(scene));
			await rename(work, join(folder, id));
			for (const listener of changed) listener();
			return { scene, picture: await checkPicture() };
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	});
}

export const showInUse = defineTool({
	name: "show_in_use",
	description:
		"Show the person a realistic picture of a saved version in use. Without this, a saved version shows like a photo of the print alone, as it is saved. With it, the version opens on this picture, and its model shows with a tap. This shows its real bodies in the colors of the design or the filament, the bought parts at their real size, on a table or a wall, with an everyday object for scale. Brozzle draws it from the saved shapes, so it costs no image generation, and it says under it what is the design and what isn't. The picture you get back is a plain check of colors and places, without colors by height: look at it, and fix every warning about a part that overlaps or stands off. Use design_bodies for coordinates. The plates of a design with several are brought close together by themselves, with what you put on them.",
	parameters,
	replay: "safe",
	executionMode: "sequential",
	execute: async (request, tool) => {
		try {
			const { scene, picture } = await makeScene(request, String(tool.taskId));
			const { id, design, version, warnings } = scene;
			return {
				output: [
					{
						type: "text",
						text: JSON.stringify({
							id,
							design,
							version,
							url: `/designs/${design}?v=${version}`,
							warnings,
							...(!picture && { note: "The person sees the picture. Your plain check of it couldn't be drawn, so you haven't seen it." }),
						}),
					},
					...(picture ? [{ type: "image" as const, data: picture.toString("base64"), mimeType: "image/png" }] : []),
				],
				isError: false,
				details: { visual: { kind: "scene", design, version, id } },
			} satisfies Output & { details: object };
		} catch (error) {
			if (error instanceof Refused) return { output: [{ type: "text", text: error.message }], isError: true };
			throw error;
		}
	},
});
