// Assembly instructions for a saved version. The agent chooses where each body goes, the order, the words, and what a
// step needs that isn't printed. CAD moves the real bodies there, refuses overlaps and parts that float, tries each way
// in, and exports every body where it sits, so the page only ever shows the saved shapes. A bought part is shown as a
// box, of the size its project knows or else the one the agent gave it. The agent's choices are kept, so that a newer version gets the same instructions by itself.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, bool, compile, int, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import type { Instructions, Side, Standing } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { boughtFor, lying, resizedIn } from "./bought.ts";
import { analysis, command, measureBodies, run } from "./cad.ts";
import { colorsOf, DESIGNS, oneAtATime, onVersionSaved, readJson, versionNumbers, withCad } from "./designs.ts";
import { text } from "./mcp.ts";
import { cleanText, Refused } from "./portable.ts";
import { show } from "./visuals.ts";

const folder = resolve(DATA_DIR, "instructions");
/** The agent's request, beside the shapes it made. */
const REQUEST = "request.json";
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** A part may stand this far off what holds it, in mm, such as the clearance of a sliding fit. */
const GAP = 1;
/** Overlaps smaller than this, in mm³, are round-off where faces meet. */
const OVERLAP = 0.01;
/** At most this many positions are tried on the way in. */
const SAMPLES = 40;
const SIDES = ["top", "bottom", "left", "right", "front", "back"] as const satisfies readonly Side[];
const AXES: Record<Side, [number, 1 | -1]> = { right: [0, 1], left: [0, -1], back: [1, 1], front: [1, -1], top: [2, 1], bottom: [2, -1] };

export const target = {
	design: str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 100, description: "Saved design id from list_designs" }),
	version: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Saved version number" }),
};
const quarters = opt(int({ minimum: -3, maximum: 3 }));
/** Where a body goes, from where it lies for printing. */
export const placement = {
	turn: opt(
		obj(
			{ x: quarters, y: quarters, z: quarters },
			{
				description:
					"Quarter turns about lines through the body's centre along X, then Y, then Z, before `at`. Positive turns counterclockwise looking from the + end of the axis.",
			},
		),
	),
	at: opt(
		arr(num({ minimum: -10000, maximum: 10000 }), {
			minItems: 3,
			maxItems: 3,
			description: "Where the minimum corner of the body's box goes once turned, in mm. Default: where it is. Work it out from design_bodies.",
		}),
	),
};
const parameters = obj({
	...target,
	title: str({ pattern: "\\S", maxLength: 80, description: "What is assembled, e.g. Cable box" }),
	steps: arr(
		obj({
			title: str({ pattern: "\\S", maxLength: 80, description: "Short imperative, e.g. Slide in the lid" }),
			text: str({ maxLength: 600, description: "One to three sentences: what to hold, which way, what to feel or hear" }),
			parts: arr(
				obj({
					body: str({ minLength: 1, maxLength: 200, description: "Exact body name from design_bodies" }),
					...placement,
				}),
				{ maxItems: 50, description: "The bodies this step puts on. Leave empty for a step that only takes bought parts or a tool." },
			),
			uses: opt(
				arr(
					obj({
						name: str({
							pattern: "\\S",
							maxLength: 80,
							description: "A bought part or a tool, e.g. M3 × 8 screw. A part of the project goes by the name the project gives it.",
						}),
						count: opt(int({ minimum: 1, maximum: 999, description: "How many this step takes. Default: one per box, or 1." })),
						tool: opt(bool({ description: "True for a tool, which is used and not built in." })),
						boxes: opt(
							arr(
								obj({
									at: arr(num({ minimum: -10000, maximum: 10000 }), {
										minItems: 3,
										maxItems: 3,
										description: "The minimum corner of its box where it sits assembled, in mm.",
									}),
									size: arr(num({ minimum: 0.1, maximum: 2000 }), {
										minItems: 3,
										maxItems: 3,
										description:
											"The X, Y and Z size of its box as it sits, in mm. A part whose size the project knows is drawn at that size, turned the way this comes closest to.",
									}),
								}),
								{
									maxItems: 50,
									description: "One box for each that the animation shows going in with the step, such as a switch or a board. Leave out for screws and tools.",
								},
							),
						),
					}),
					{ maxItems: 20, description: "What the step needs that isn't printed: bought parts and tools." },
				),
			),
			from: opt(
				oneOf([...SIDES], {
					description: "The side the parts come from as they are put on. Leave out for parts that are set down where they are, such as the first.",
				}),
			),
		}),
		{ minItems: 1, maxItems: 40 },
	),
});
const schema = compile(parameters);
type Request = Static<typeof parameters>;
type Box = { min: number[]; max: number[] };

const round = (n: number) => Number(n.toFixed(2));
/** How far apart two boxes are, in mm. 0 when they touch or overlap. */
const apart = (a: Box, b: Box) => Math.hypot(...[0, 1, 2].map((i) => Math.max(a.min[i]! - b.max[i]!, b.min[i]! - a.max[i]!, 0)));
const join3 = (boxes: Box[]): Box | undefined =>
	boxes.length
		? {
				min: [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!))),
				max: [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!))),
			}
		: undefined;

/** How far out along `side` the parts start: past all that is placed, with room to see them move. */
export function approach(moving: Box, placed: Box | undefined, side: Side): number {
	const [axis, sign] = AXES[side];
	const clear = !placed ? 0 : sign > 0 ? placed.max[axis]! - moving.min[axis]! : moving.max[axis]! - placed.min[axis]!;
	return Math.round(Math.max(clear, 0) + Math.max(10, (moving.max[axis]! - moving.min[axis]!) / 2));
}

const move = (client: Client, bodies: string[], axis: number, by: number) =>
	command(client, "solid.move", { bodies, translate: [0, 1, 2].map((i) => (i === axis ? by : 0)) });

type Interference = { interferences: { a: string; b: string; volume_mm3: number }[]; budget_exceeded: boolean; unchecked: unknown[] };
export const overlaps = async (client: Client, params: object) => {
	const report = await analysis<Interference>(client, "inspect.interference", { budget_s: 5, ...params });
	return { found: report.interferences.filter(({ volume_mm3 }) => volume_mm3 > OVERLAP), complete: !report.budget_exceeded && !report.unchecked.length };
};

/** The nearest of `against` to each of `bodies`, in mm. Missing where it couldn't be measured. */
export async function nearest(client: Client, bodies: string[], against: string[]): Promise<Map<string, number>> {
	if (!against.length) return new Map();
	const report = await analysis<{ nearest: Record<string, { distance_mm: number }[]> }>(client, "inspect.clearance", { bodies, against, nearest: 1 }).catch(
		(error: Error) => {
			// SolidCraft measures only with 256 MB of memory free. Nothing that is shown depends on it.
			if (!/not enough (available )?memory/.test(error.message)) throw error;
			console.error("Distances weren't measured:", error.message);
			return { nearest: {} };
		},
	);
	return new Map(Object.entries(report.nearest).flatMap(([body, [first]]) => (first ? [[body, first.distance_mm]] : [])));
}

/** Moves the parts in from their start, a little at a time, and names the first placed body they run into. */
async function wayIn(client: Client, bodies: string[], placed: string[], side: Side, distance: number): Promise<string | undefined> {
	if (!placed.length) return;
	const [axis, sign] = AXES[side];
	const count = Math.min(SAMPLES, Math.ceil(distance));
	let moved = 0;
	try {
		// The start itself is clear of every placed box.
		for (let i = 1; i < count; i++) {
			await move(client, bodies, axis, (sign * distance) / count);
			moved += distance / count;
			const [hit] = (await overlaps(client, { bodies, against: placed })).found;
			if (hit) {
				const [part, other] = bodies.includes(hit.a) ? [hit.a, hit.b] : [hit.b, hit.a];
				return `${part} runs into ${other} on the way in from the ${side}, ${round(moved)} mm out. Check the side and the order.`;
			}
		}
	} finally {
		if (moved) await move(client, bodies, axis, -sign * moved);
	}
}

export async function place(client: Client, body: string, { turn, at }: Omit<Request["steps"][number]["parts"][number], "body">) {
	const box = async () => (await measureBodies(client)).find((b) => b.name === body)!.bbox;
	for (const [axis, count] of (["x", "y", "z"] as const).map((key, i) => [i, turn?.[key] ?? 0] as const)) {
		if (!count) continue;
		const { min, max } = await box();
		await command(client, "solid.move", {
			bodies: [body],
			axis: [0, 1, 2].map((i) => (i === axis ? 1 : 0)),
			angle: `${count * 90} deg`,
			origin: [0, 1, 2].map((i) => (min[i]! + max[i]!) / 2),
		});
	}
	if (!at) return;
	const { min } = await box();
	const by = at.map((value, i) => value - min[i]!);
	if (by.some((value) => Math.abs(value) > 1e-6)) await command(client, "solid.move", { bodies: [body], translate: by });
}

/** Where the layers of a body point once it was turned by quarters about X, then Y, then Z. */
export function layersOf(turn: { x?: number; y?: number; z?: number } = {}): [number, number, number] {
	let [x, y, z] = [0, 0, 1];
	for (let n = ((turn.x ?? 0) + 4) % 4; n > 0; n--) [y, z] = [-z, y];
	for (let n = ((turn.y ?? 0) + 4) % 4; n > 0; n--) [x, z] = [z, -x];
	for (let n = ((turn.z ?? 0) + 4) % 4; n > 0; n--) [x, y] = [-y, x];
	return [x + 0, y + 0, z + 0];
}

/** Where a body has its bottom after it was turned, for its colors by height. `up` is what `layersOf` gives. */
export function standing(before: Box, after: Box, up: [number, number, number]): Required<Standing> {
	const axis = up.findIndex(Boolean);
	return { up, base: Number((before.min[2]! - (up[axis]! > 0 ? after.min[axis]! : -after.max[axis]!)).toFixed(4)) };
}

/** A box as a binary STL, for a bought part, which has no body. */
export function boxStl({ min, max }: Box): Buffer {
	const corner = (i: number) => [i & 1 ? max[0]! : min[0]!, i & 2 ? max[1]! : min[1]!, i & 4 ? max[2]! : min[2]!];
	// Bottom, top, front, back, left and right, each counterclockwise seen from outside.
	const faces = [
		[0, 2, 3, 1],
		[4, 5, 7, 6],
		[0, 1, 5, 4],
		[2, 6, 7, 3],
		[0, 4, 6, 2],
		[1, 3, 7, 5],
	];
	const stl = Buffer.alloc(84 + 12 * 50);
	stl.writeUInt32LE(12, 80);
	let at = 84;
	for (const [a, b, c, d] of faces)
		for (const triangle of [
			[a, b, c],
			[a, c, d],
		]) {
			// The page works the normals out.
			at += 12;
			for (const index of triangle) for (const value of corner(index!)) at = stl.writeFloatLE(value, at);
			at += 2;
		}
	return stl;
}

const sourceOf = (design: string, version: number) => join(DESIGNS, design, `v${version}`, "model.sc");
export async function savedVersion(design: unknown, version: unknown) {
	if (
		typeof design !== "string" ||
		!/^[a-z0-9][a-z0-9-]*$/.test(design) ||
		!Number.isSafeInteger(version) ||
		!(await versionNumbers(design)).includes(version as number)
	)
		throw new Refused("Choose a saved design version.");
	return sourceOf(design, version as number);
}

/** The bodies of a saved version as they were saved, that is laid out for printing. */
export async function designBodies(design: unknown, version: unknown) {
	const source = await savedVersion(design, version);
	return withCad(async (client) => {
		await run(client, "open", { path: source });
		return (await measureBodies(client)).map(({ name, bbox: { min, max } }) => ({
			name,
			min: min.map(round),
			max: max.map(round),
			size: max.map((value, i) => round(value - min[i]!)),
		}));
	});
}

const changed = new Set<() => void>();
export function onInstructionsChanged(listener: () => void): () => void {
	changed.add(listener);
	return () => changed.delete(listener);
}

async function find(id: string): Promise<Instructions | undefined> {
	if (!isId(id)) throw new Refused("Invalid instructions.");
	return readJson<Instructions>(join(folder, id + ".json")).catch((error) => {
		if (!missing(error)) throw error;
		return undefined;
	});
}

async function write(guide: Instructions) {
	await writeFile(join(folder, guide.id + ".json.tmp"), JSON.stringify(guide));
	await rename(join(folder, guide.id + ".json.tmp"), join(folder, guide.id + ".json"));
	for (const listener of changed) listener();
}

export async function listInstructions(): Promise<Instructions[]> {
	const files = await readdir(folder).catch((error) => {
		if (!missing(error)) throw error;
		return [];
	});
	const all = await Promise.all(files.filter((name) => name.endsWith(".json")).map((name) => find(name.slice(0, -5))));
	const guides = all.filter((item) => item !== undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return Promise.all(guides.map(async (guide) => ({ ...guide, ...resizedIn(await boughtFor(guide.design, 80), guide.parts) })));
}

export async function instructionPart(id: string, index: number): Promise<Buffer> {
	const found = await find(id);
	if (!found || !Number.isSafeInteger(index) || !found.parts[index]) throw new Refused("No such part.");
	return readFile(join(folder, id, `${index}.stl`));
}

type Piece = { name: string; box: Box; body?: string; need?: number };

/** What the steps need that isn't printed, each named once, and the bought parts they show as boxes. */
function needed(request: Request) {
	const needs: NonNullable<Instructions["needs"]> = [];
	const steps = request.steps.map((step) => {
		const uses: { need: number; count: number }[] = [];
		const bought: Piece[] = [];
		for (const use of step.uses ?? []) {
			const name = cleanText(use.name, 80);
			const count = use.count ?? (use.boxes?.length || 1);
			let need = needs.findIndex((one) => one.name.toLowerCase() === name.toLowerCase());
			if (need < 0) need = needs.push({ name, quantity: 0, ...(use.tool && { tool: true as const }) }) - 1;
			// A tool is picked up again. Parts add up.
			needs[need]!.quantity = needs[need]!.tool ? 1 : needs[need]!.quantity + count;
			const same = uses.find((one) => one.need === need);
			if (same) same.count += count;
			else uses.push({ need, count });
			for (const { at, size } of use.boxes ?? []) bought.push({ name, need, box: { min: at, max: at.map((value, i) => value + size[i]!) } });
		}
		return { uses, bought };
	});
	return { needs, steps };
}

export async function makeInstructions(input: unknown, taskId?: string): Promise<Instructions> {
	if (!schema.check(input)) {
		const issue = schema.errors(input)[0]!;
		throw new Refused(`Invalid instructions field ${issue.path || "instructions"} (${issue.message}).`);
	}
	const known = await boughtFor(input.design, 80);
	const request: Request = {
		...input,
		steps: input.steps.map((step) => ({
			...step,
			...(step.uses && {
				uses: step.uses.map((use) => {
					const reference = known(use.name);
					return reference && use.boxes ? { ...use, boxes: use.boxes.map((box) => ({ ...box, size: lying(reference, box.size) })) } : use;
				}),
			}),
		})),
	};
	const empty = request.steps.findIndex((step) => !step.parts.length && !step.uses?.length);
	if (empty >= 0) throw new Refused(`Step ${empty + 1} puts nothing on. Give it a body, or what it uses.`);
	const source = await savedVersion(request.design, request.version);
	// Tool ids are local to a workspace, so what was asked goes into the id too.
	const id = createHash("sha256")
		.update(JSON.stringify([taskId ?? randomUUID(), input]))
		.digest("hex")
		.slice(0, 32);
	return oneAtATime(async () => {
		const existing = await find(id);
		if (existing) return existing;
		const order = request.steps.flatMap((step) => step.parts.map((part) => part.body));
		const { needs, steps: planned } = needed(request);
		const work = join(folder, `.${id}`);
		await rm(work, { recursive: true, force: true });
		await mkdir(work, { recursive: true });
		try {
			const { steps, stls, parts } = await withCad(async (client, scratch) => {
				await run(client, "open", { path: source });
				const laid = await measureBodies(client);
				const colors = await colorsOf(client);
				/** The bodies with colors by height, which have to know which way was up. */
				const striped = new Map(laid.filter(({ name, bbox }) => colors.shown(name, [bbox.min[2]!, bbox.max[2]!]).bands).map(({ name, bbox }) => [name, bbox]));
				const names = laid.map((body) => body.name);
				const unknown = order.filter((name) => !names.includes(name));
				const twice = order.filter((name, i) => order.indexOf(name) !== i);
				const left = names.filter((name) => !order.includes(name));
				if (unknown.length || twice.length || left.length) {
					throw new Refused(
						[
							unknown.length && `No such bodies: ${unknown.join(", ")}.`,
							twice.length && `Put each body in one step only: ${[...new Set(twice)].join(", ")}.`,
							left.length && `Every body needs a step: ${left.join(", ")}.`,
							`The bodies are ${names.join(", ")}.`,
						]
							.filter(Boolean)
							.join(" "),
					);
				}
				for (const step of request.steps) for (const part of step.parts) await place(client, part.body, part);
				const turns = new Map(request.steps.flatMap((step) => step.parts.map(({ body, turn }) => [body, turn])));

				const together = await overlaps(client, {});
				const [overlap] = together.found;
				if (overlap)
					throw new Refused(
						`Placed like this, ${overlap.a} and ${overlap.b} overlap by ${round(overlap.volume_mm3)} mm³. Check their turns and positions against design_bodies.`,
					);

				const boxes = new Map((await measureBodies(client)).map(({ name, bbox }) => [name, bbox]));
				// Every part put on so far, the bought ones too, and the bodies among them.
				const pieces: Piece[] = [];
				const placed: string[] = [];
				const result: Instructions["steps"] = [];
				for (const [index, step] of request.steps.entries()) {
					const bodies = step.parts.map((part) => part.body);
					const { uses, bought } = planned[index]!;
					const before = pieces.map((piece) => piece.box);
					// A bought part is only its box, so a body that sits on one is measured to the box.
					const boughtBy = [...pieces.filter((piece) => piece.need !== undefined), ...bought].map((piece) => piece.box);
					const toBought = (body: string) => Math.min(Infinity, ...boughtBy.map((box) => apart(boxes.get(body)!, box)));
					const warnings: string[] = [];
					const toPlaced = bodies.length ? await nearest(client, bodies, placed) : new Map<string, number>();
					for (const body of bodies) {
						const others = bodies.filter((other) => other !== body);
						const toOthers = await nearest(client, [body], others);
						const gap = Math.min(toPlaced.get(body) ?? Infinity, toBought(body), toOthers.get(body) ?? Infinity);
						const isMeasured = (!placed.length || toPlaced.has(body)) && (!others.length || toOthers.has(body));
						if (index > 0 || others.length || bought.length) {
							if (gap === Infinity || (gap > GAP && !isMeasured)) warnings.push(`How ${body} meets the other parts couldn't be measured.`);
							else if (gap > GAP)
								throw new Refused(`In step ${index + 1}, ${body} would float ${round(gap)} mm away from the parts placed before it. Check its position.`);
						}
					}
					const attached = Math.min(...bodies.map((body) => Math.min(toPlaced.get(body) ?? Infinity, toBought(body))));
					if (placed.length && bodies.every((body) => toPlaced.has(body)) && Number.isFinite(attached) && attached > GAP)
						throw new Refused(
							`The parts of step ${index + 1} don't touch anything placed before them: they are ${round(attached)} mm away. Check their positions.`,
						);
					// A bought part's real shape isn't known, so only a box far from everything is refused.
					const around = [...before, ...bodies.map((body) => boxes.get(body)!)];
					for (const { name, box } of bought) {
						const gap = Math.min(...around.map((other) => apart(box, other)));
						if (around.length && gap > GAP)
							throw new Refused(
								`In step ${index + 1}, the box of ${name} would be ${round(gap)} mm away from every part placed by then. Check its position against the assembled bodies.`,
							);
					}
					let distance: number | undefined;
					const moving = join3([...bodies.map((body) => boxes.get(body)!), ...bought.map((piece) => piece.box)]);
					if (step.from && moving) {
						distance = approach(moving, join3(before), step.from);
						const blocked = bodies.length ? await wayIn(client, bodies, placed, step.from, distance) : undefined;
						if (blocked) warnings.push(blocked);
					}
					const first = pieces.length;
					pieces.push(...bodies.map((body) => ({ name: body, body, box: boxes.get(body)! })), ...bought);
					placed.push(...bodies);
					result.push({
						title: cleanText(step.title, 80),
						text: cleanText(step.text, 600),
						parts: pieces.slice(first).map((_, i) => first + i),
						...(uses.length && { uses }),
						...(step.from && { from: step.from, ...(distance !== undefined && { distance }) }),
						...(warnings.length && { warning: warnings.join(" ") }),
					});
				}
				if (!together.complete) result[0]!.warning = [result[0]!.warning, "Not every pair of parts could be checked for overlaps."].filter(Boolean).join(" ");
				const stls: Buffer[] = [];
				for (const { body, box } of pieces) {
					if (body === undefined) {
						stls.push(boxStl(box));
						continue;
					}
					const path = join(scratch, "part.stl");
					await command(client, "file.export", { path, bodies: [body] });
					stls.push(await readFile(path));
				}
				return {
					steps: result,
					stls,
					parts: pieces.map(({ name, body, need, box }) => ({
						name,
						...(body !== undefined && striped.has(body) && standing(striped.get(body)!, box, layersOf(turns.get(body)))),
						...(need !== undefined && { need, size: box.max.map((value, i) => round(value - box.min[i]!)) }),
					})),
				};
			});
			for (const [index, stl] of stls.entries()) await writeFile(join(work, `${index}.stl`), stl);
			await writeFile(join(work, REQUEST), JSON.stringify(request));
			const saved: Instructions = {
				id,
				design: request.design,
				version: request.version,
				title: cleanText(request.title, 80),
				createdAt: new Date().toISOString(),
				...(needs.length && { needs }),
				parts,
				steps,
			};
			await rename(work, join(folder, id));
			await write(saved);
			return saved;
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	});
}

/** Gives a design's copy the instructions of the original, which its next versions then carry on from. */
export async function copyInstructions(design: string, copy: string): Promise<void> {
	for (const { resized: _resized, ...guide } of await listInstructions()) {
		if (guide.design !== design) continue;
		const id = randomUUID().replaceAll("-", "");
		await cp(join(folder, guide.id), join(folder, id), { recursive: true });
		const request = await readJson<Request>(join(folder, id, REQUEST)).catch(() => undefined);
		if (request) await writeFile(join(folder, id, REQUEST), JSON.stringify({ ...request, design: copy }));
		await write({ ...guide, id, design: copy });
	}
}

/** Changes saved instructions, one change after the other. */
function change(id: string, edit: (guide: Instructions) => Instructions): Promise<Instructions> {
	return oneAtATime(async () => {
		const found = await find(id);
		if (!found) throw new Refused("These instructions are gone.");
		const next = edit(found);
		await write(next);
		return next;
	});
}

/**
 * Makes a design's newest instructions again for a version saved after them, from the placements the agent chose. When
 * the new shapes don't go together that way, the instructions stay with their version and say why.
 */
async function carry(design: string, version: number): Promise<void> {
	const newest = (await listInstructions()).find((guide) => guide.design === design);
	if (!newest || newest.version >= version) return;
	// Instructions from before the placements were kept have none.
	const request = await readJson<Request>(join(folder, newest.id, REQUEST)).catch(() => undefined);
	if (!request) return;
	try {
		await makeInstructions({ ...request, version }, `carried from ${newest.id}`);
	} catch (error) {
		if (!(error instanceof Refused)) throw error;
		await change(newest.id, (guide) => ({ ...guide, stale: { version, reason: error.message } }));
	}
}
onVersionSaved((design, version) => void carry(design, version).catch((error) => console.error("The instructions weren't carried over:", error)));

/** Whether it went together, as the person says after the last step. Null forgets it. */
export async function recordAssembly(input: unknown): Promise<Instructions> {
	const { id, result, note } = (input ?? {}) as Record<string, unknown>;
	if (!isId(id) || (result !== null && result !== "worked" && result !== "change")) throw new Refused("Say whether it went together.");
	return change(id, (guide) => {
		const next = { ...guide };
		if (result === null) delete next.result;
		else next.result = { result, note: cleanText(note, 500), at: new Date().toISOString() };
		return next;
	});
}

export const designBodiesTool = defineTool({
	name: "design_bodies",
	description: "List the bodies of a saved version with their boxes in mm, as saved for printing. Read it before make_instructions.",
	parameters: obj(target),
	replay: "safe",
	execute: async ({ design, version }) => {
		try {
			return text({ bodies: await designBodies(design, version) });
		} catch (error) {
			if (error instanceof Refused) return text(error.message, true);
			throw error;
		}
	},
});

export const makeInstructionsTool = defineTool({
	name: "make_instructions",
	description:
		"Make step-by-step assembly instructions with an animation from the bodies of a saved version, and show them to the person. The bodies lie as saved for printing: give each its quarter turns and where it sits when assembled, from design_bodies' sizes. Order the steps as a person builds it, the base first and set down where it is, and give each later step the side its parts come from. CAD refuses overlaps and parts that float, and warns when a part runs into another on its way in; either means another position, side or order. List in `uses` what a step needs that isn't printed: the instructions open with that list, and a bought part given a box is shown going in. A box is only shown, never checked against the print.",
	parameters,
	replay: "safe",
	executionMode: "sequential",
	execute: async (request, tool) => {
		try {
			const made = await makeInstructions(request, String(tool.taskId));
			const warnings = made.steps.flatMap((step, i) => (step.warning ? [`Step ${i + 1}: ${step.warning}`] : []));
			return show(
				{ kind: "instructions", design: made.design, version: made.version, id: made.id },
				{ id: made.id, steps: made.steps.length, url: `/designs/${made.design}/instructions/${made.id}`, ...(warnings.length && { warnings }) },
			);
		} catch (error) {
			if (error instanceof Refused) return text(error.message, true);
			throw error;
		}
	},
});
