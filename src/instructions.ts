// Assembly instructions for a saved version with several bodies. The agent chooses where each body goes, the order and
// the words. CAD moves the real bodies there, refuses overlaps and parts that float, tries each way in, and exports
// every body where it sits, so the page only ever shows the saved shapes.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, compile, int, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import type { Instructions, Side } from "./api.ts";
import { DATA_DIR } from "./auth.ts";
import { analysis, command, measureBodies, run } from "./cad.ts";
import { DESIGNS, oneAtATime, readJson, versionNumbers, withCad } from "./designs.ts";
import { text } from "./mcp.ts";
import { cleanText, Refused } from "./portable.ts";
import { show } from "./visuals.ts";

const folder = resolve(DATA_DIR, "instructions");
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

const target = {
	design: str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 100, description: "Saved design id from list_designs" }),
	version: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Saved version number" }),
};
const quarters = opt(int({ minimum: -3, maximum: 3 }));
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
				}),
				{ minItems: 1, maxItems: 50 },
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
const overlaps = async (client: Client, params: object) => {
	const report = await analysis<Interference>(client, "inspect.interference", { budget_s: 5, ...params });
	return { found: report.interferences.filter(({ volume_mm3 }) => volume_mm3 > OVERLAP), complete: !report.budget_exceeded && !report.unchecked.length };
};

/** The nearest of `against` to each of `bodies`, in mm. Missing where it couldn't be measured. */
async function nearest(client: Client, bodies: string[], against: string[]): Promise<Map<string, number>> {
	if (!against.length) return new Map();
	const report = await analysis<{ nearest: Record<string, { distance_mm: number }[]> }>(client, "inspect.clearance", { bodies, against, nearest: 1 });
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

async function place(client: Client, body: string, { turn, at }: Request["steps"][number]["parts"][number]) {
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

const sourceOf = (design: string, version: number) => join(DESIGNS, design, `v${version}`, "model.sc");
async function savedVersion(design: unknown, version: unknown) {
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

export async function listInstructions(): Promise<Instructions[]> {
	const files = await readdir(folder).catch((error) => {
		if (!missing(error)) throw error;
		return [];
	});
	const all = await Promise.all(files.filter((name) => name.endsWith(".json")).map((name) => find(name.slice(0, -5))));
	return all.filter((item) => item !== undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function instructionPart(id: string, index: number): Promise<Buffer> {
	const found = await find(id);
	if (!found || !Number.isSafeInteger(index) || !found.parts[index]) throw new Refused("No such part.");
	return readFile(join(folder, id, `${index}.stl`));
}

export async function makeInstructions(input: unknown, taskId?: string): Promise<Instructions> {
	if (!schema.check(input)) {
		const issue = schema.errors(input)[0]!;
		throw new Refused(`Invalid instructions field ${issue.path || "instructions"} (${issue.message}).`);
	}
	const request = input;
	const source = await savedVersion(request.design, request.version);
	// Tool ids are local to a workspace, so the request goes into the id too.
	const id = createHash("sha256")
		.update(JSON.stringify([taskId ?? randomUUID(), request]))
		.digest("hex")
		.slice(0, 32);
	return oneAtATime(async () => {
		const existing = await find(id);
		if (existing) return existing;
		const order = request.steps.flatMap((step) => step.parts.map((part) => part.body));
		const work = join(folder, `.${id}`);
		await rm(work, { recursive: true, force: true });
		await mkdir(work, { recursive: true });
		try {
			const { steps, stls } = await withCad(async (client, scratch) => {
				await run(client, "open", { path: source });
				const names = (await measureBodies(client)).map((body) => body.name);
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

				const together = await overlaps(client, {});
				const [overlap] = together.found;
				if (overlap)
					throw new Refused(
						`Placed like this, ${overlap.a} and ${overlap.b} overlap by ${round(overlap.volume_mm3)} mm³. Check their turns and positions against design_bodies.`,
					);

				const boxes = new Map((await measureBodies(client)).map(({ name, bbox }) => [name, bbox]));
				const placed: string[] = [];
				const result: Instructions["steps"] = [];
				for (const [index, step] of request.steps.entries()) {
					const bodies = step.parts.map((part) => part.body);
					const warnings: string[] = [];
					const toPlaced = await nearest(client, bodies, placed);
					for (const body of bodies) {
						const others = bodies.filter((other) => other !== body);
						const gap = Math.min(toPlaced.get(body) ?? Infinity, ...(others.length ? [(await nearest(client, [body], others)).get(body) ?? Infinity] : []));
						if (index > 0 || others.length) {
							if (gap === Infinity) warnings.push(`How ${body} meets the other parts couldn't be measured.`);
							else if (gap > GAP)
								throw new Refused(`In step ${index + 1}, ${body} would float ${round(gap)} mm away from the parts placed before it. Check its position.`);
						}
					}
					const attached = Math.min(...bodies.map((body) => toPlaced.get(body) ?? Infinity));
					if (placed.length && Number.isFinite(attached) && attached > GAP)
						throw new Refused(
							`The parts of step ${index + 1} don't touch anything placed before them: they are ${round(attached)} mm away. Check their positions.`,
						);
					let distance: number | undefined;
					if (step.from) {
						distance = approach(join3(bodies.map((body) => boxes.get(body)!))!, join3(placed.map((body) => boxes.get(body)!)), step.from);
						const blocked = await wayIn(client, bodies, placed, step.from, distance);
						if (blocked) warnings.push(blocked);
					}
					placed.push(...bodies);
					result.push({
						title: cleanText(step.title, 80),
						text: cleanText(step.text, 600),
						parts: bodies.map((body) => order.indexOf(body)),
						...(step.from && { from: step.from, distance }),
						...(warnings.length && { warning: warnings.join(" ") }),
					});
				}
				if (!together.complete) result[0]!.warning = [result[0]!.warning, "Not every pair of parts could be checked for overlaps."].filter(Boolean).join(" ");
				const stls: Buffer[] = [];
				for (const body of order) {
					const path = join(scratch, "part.stl");
					await command(client, "file.export", { path, bodies: [body] });
					stls.push(await readFile(path));
				}
				return { steps: result, stls };
			});
			for (const [index, stl] of stls.entries()) await writeFile(join(work, `${index}.stl`), stl);
			const saved: Instructions = {
				id,
				design: request.design,
				version: request.version,
				title: cleanText(request.title, 80),
				createdAt: new Date().toISOString(),
				parts: order.map((name) => ({ name })),
				steps,
			};
			await rename(work, join(folder, id));
			await writeFile(join(folder, id + ".json.tmp"), JSON.stringify(saved));
			await rename(join(folder, id + ".json.tmp"), join(folder, id + ".json"));
			for (const listener of changed) listener();
			return saved;
		} finally {
			await rm(work, { recursive: true, force: true });
		}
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
		"Make step-by-step assembly instructions with an animation from the bodies of a saved version, and show them to the person. The bodies lie as saved for printing: give each its quarter turns and where it sits when assembled, from design_bodies' sizes. Order the steps as a person builds it, the base first and set down where it is, and give each later step the side its parts come from. CAD refuses overlaps and parts that float, and warns when a part runs into another on its way in; either means another position, side or order.",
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
