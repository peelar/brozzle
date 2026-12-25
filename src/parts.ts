// The bought parts of a build, with their real sizes. The agent saves what the maker says, and the person measures what
// matters. Everything that shows a part or checks it reads its size from here.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { defineTool, type Tx } from "@earendil-works/pi-durable";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import type { Instructions, Project, PurchasedPart, Reference, Scene, SizeSource } from "./api.ts";
import { placesOf } from "./assembly.ts";
import { Stale } from "./designs.ts";
import { UPLOADS } from "./draft.ts";
import { listInstructions } from "./instructions.ts";
import { text } from "./mcp.ts";
import { byAgent, sizeProblem, sizesOf, withSizes } from "./part-sizes.ts";
import { cleanText, Refused } from "./portable.ts";
import { below, holes, length, measured, name, place, ports, ProjectsDoc, validatePart } from "./projects.ts";
import { importReference } from "./references.ts";
import { listScenes } from "./scenes.ts";
import { show } from "./visuals.ts";

const partFields = obj({
	project: str({ maxLength: 36, description: "Project id" }),
	part: opt(str({ maxLength: 80, description: "Id of the part to change. What you leave out stays. Leave it out for a new part" })),
	copy: opt(
		obj(
			{ project: str({ maxLength: 36 }), part: str({ maxLength: 80 }) },
			{ description: "A part of another project to start from, with its sizes and who vouches for them" },
		),
	),
	name: opt(name),
	variant: opt(str({ maxLength: 120, description: "The exact model, e.g. XIAO ESP32C3" })),
	quantity: opt(int({ minimum: 1, maximum: 9999 })),
	source: opt(str({ maxLength: 500, description: "Where the sizes come from: the address of the maker's page or datasheet, or the name of the file" })),
	url: opt(str({ maxLength: 2048, description: "HTTPS supplier listing" })),
	step: opt(
		str({
			maxLength: 500,
			description: "Path of a STEP file the user attached. It gives width, depth and height. A flat board that stands on edge in the file is laid flat",
		}),
	),
	width: opt(length),
	depth: opt(length),
	height: opt({ ...length, description: "Of the whole part, with its connectors" }),
	below: opt(below),
	holes: opt(holes),
	ports: opt(ports),
	at: opt(
		arr(place, {
			minItems: 1,
			maxItems: 200,
			description: "Where each of them sits in the saved design, once there is one: six places for six switches. Replaces the places it had",
		}),
	),
	design: opt(
		str({
			maxLength: 100,
			description: "Id of the design its places are in. Needed with at when the project has several. Without at, it says so for the places it has",
		}),
	),
	assumed: opt(
		arr(str({ maxLength: 80 }), {
			maxItems: 400,
			description:
				"The sizes no source gives and you assumed, by name: Width, Depth, Height, Hole 1 X, Hole 1 Y, Hole 1 diameter, Below the rim width, Below the rim depth, Below the rim height, and for a port named USB-C: USB-C along the side, USB-C above the underside, USB-C width, USB-C height, USB-C sticks out",
		}),
	),
});

/** The newest instructions and picture of each design of the project that show the part at another size than it now has. */
export async function outdated({ designs }: Project, part: string) {
	const old = (made: (Instructions | Scene)[]) =>
		designs.flatMap(({ design }) => {
			const newest = made.find((one) => one.design === design);
			return newest?.resized?.some((name) => name.toLowerCase() === part.toLowerCase()) ? [`${design} v${newest.version}`] : [];
		});
	const [instructions, pictures] = [old(await listInstructions()), old(await listScenes())];
	return { ...(instructions.length && { remake_instructions: instructions }), ...(pictures.length && { remake_pictures: pictures }) };
}

export const savePartTool = defineTool({
	name: "save_part",
	description:
		"Save one bought part with its real sizes in a project, or change it: its outline, what goes through a hole, its holes and ports, in mm, lying flat with its top up. Assembly instructions, pictures in use and check_assembly all take the size from here, so save a part before designing around it. Sizes the user measured can't be changed with it. Returns every size with who vouches for it.",
	parameters: partFields,
	replay: "unsafe",
	executionMode: "sequential",
	execute: async (input, tool, context) => {
		try {
			const { projects } = (await tool.snapshot(ProjectsDoc, context))!;
			const project = projects.find((p) => p.id === input.project);
			if (!project) throw new Refused("No such project. list_projects has the ids.");
			const old = input.part === undefined ? undefined : project.parts.find((p) => p.id === input.part);
			if (input.part !== undefined && !old) throw new Refused("No such part in this project. list_projects with its id has the parts.");
			const { copy } = input;
			const model = copy && projects.find((p) => p.id === copy.project)?.parts.find((p) => p.id === copy.part);
			if (copy && (old || !model)) throw new Refused("Copy an existing part of another project into a new one.");
			const start = old ?? model;
			const partName = input.name ?? start?.name;
			if (!partName) throw new Refused("Give the part a name.");
			const known = start?.reference;
			let mesh = known?.mesh;
			let outer = { width: input.width ?? known?.width, depth: input.depth ?? known?.depth, height: input.height ?? known?.height };
			if (input.step !== undefined) {
				const path = resolve(input.step);
				if (dirname(path) !== resolve(UPLOADS)) throw new Refused("Give the path of a file the user attached in the chat.");
				const bytes = await readFile(path).catch(() => undefined);
				if (!bytes) throw new Refused("That file is gone. Ask the user to attach it again.");
				({ mesh, ...outer } = await importReference(new File([new Uint8Array(bytes)], basename(path))));
			} else if (known && (["width", "depth", "height"] as const).some((key) => outer[key] !== known[key])) mesh = undefined;
			const { width, depth, height } = outer;
			if (!width || !depth || !height) throw new Refused("Give the width, depth and height, or a STEP file.");
			const [first, ...also] = input.at ?? (old && known ? placesOf(known) : []);
			const designs = [...new Set(project.designs.map((link) => link.design))];
			if (input.design !== undefined && !designs.includes(input.design)) throw new Refused("That design isn't in this project.");
			// New places can't be in a design that has left the project.
			const kept = old && known?.design !== undefined && (!input.at || designs.includes(known.design)) ? known.design : undefined;
			const design = input.design ?? kept ?? (designs.length === 1 && input.at ? designs[0] : undefined);
			if (input.at && !design && designs.length > 1) throw new Refused("This project has several designs. Say with design which one the places are in.");
			const below = input.below ?? known?.below;
			const ports = input.ports?.map((port) => ({ ...port, name: cleanText(port.name, 40) })) ?? known?.ports;
			const draft: Reference = {
				...(mesh && { mesh }),
				...(first ?? { x: 0, y: 0, z: 0, unplaced: true }),
				...(also.length && { also }),
				...(first && design && { design }),
				width,
				depth,
				height,
				...(below && { below }),
				holes: input.holes ?? known?.holes ?? [],
				...(ports?.length && { ports }),
				...(known?.access && { access: known.access }),
			};
			const names = sizesOf(draft).map((size) => size.name);
			const strange = input.assumed?.find((one) => !names.includes(one));
			if (strange !== undefined) throw new Refused(`There is no size ${strange}. The sizes are ${names.join(", ")}.`);
			// What it now gives has a source unless it says otherwise. What it left alone stays as it was.
			const before = new Map(known && sizesOf(known).map((size) => [size.name, size.value]));
			const { reference, lost } = byAgent(known, {
				...draft,
				checked: sizesOf(draft).flatMap(({ name, value }) =>
					input.assumed?.includes(name) || (before.get(name) === value && !input.assumed) ? [] : [{ size: name, by: "maker" as const }],
				),
			});
			if (lost.length) throw measured(partName, lost);
			const saved: PurchasedPart = {
				...(start ?? { variant: "", quantity: 1, owned: false, source: "", url: "" }),
				...(model && { quantity: 1, owned: false }),
				id: old?.id ?? randomUUID(),
				name: partName,
				...(input.variant !== undefined && { variant: input.variant }),
				...(input.quantity !== undefined && { quantity: input.quantity }),
				...(input.source !== undefined && { source: input.source }),
				...(input.url !== undefined && { url: input.url }),
				reference: reference!,
			};
			await validatePart(saved);
			const copied = structuredClone(saved);
			const revision = await tool.commit(async (tx) => {
				const now = (await tx.doc(ProjectsDoc)).projects.find((p) => p.id === project.id);
				if (now?.revision !== project.revision) throw new Stale("This project changed meanwhile. Call save_part again.");
				const index = now.parts.findIndex((p) => p.id === copied.id);
				if (index < 0 && now.parts.length >= 100) throw new Refused("This project has a hundred parts. Take one out first.");
				if (index < 0) now.parts.push(copied);
				else now.parts[index] = copied;
				return ++now.revision;
			}, context);
			const said = {
				project: project.id,
				part: saved.id,
				sizes: sizesOf(saved.reference!),
				...(first ? also.length + 1 < saved.quantity && { placed: `${also.length + 1} of ${saved.quantity}` } : { not_placed: true }),
				...(await outdated(project, saved.name)),
			};
			// Putting it in its place changes nothing that the person would look at again.
			if (old && JSON.stringify(sizesOf(saved.reference!)) === JSON.stringify(known && sizesOf(known))) return text(said);
			return show({ kind: "project", id: project.id, name: project.name, revision, part: { id: saved.id, name: saved.name } }, said);
		} catch (error) {
			if (error instanceof Refused || error instanceof Stale) return text(error.message, true);
			throw error;
		}
	},
});

/** The part under a name, for the form that measures it. Says what is missing. */
export function partToMeasure(projects: readonly Project[], at: { project: string; id: string }, sizes: readonly (string | undefined)[]) {
	const reference = projects.find((p) => p.id === at.project)?.parts.find((p) => p.id === at.id)?.reference;
	if (!reference) throw new Refused("No such part with sizes in this project. Save it with save_part first.");
	const names = sizesOf(reference).map((size) => size.name);
	const strange = sizes.findIndex((size) => size === undefined || !names.includes(size));
	if (strange >= 0) throw new Refused(`Field ${strange + 1} needs a size of the part. The sizes are ${names.join(", ")}.`);
	return reference;
}

/** Keeps what the person measured with the part, and says what was made from another size. */
export async function measurePart(tx: Tx, at: { project: string; id: string }, sizes: { name: string; value: number; by: SizeSource }[]) {
	const project = (await tx.doc(ProjectsDoc)).projects.find((p) => p.id === at.project);
	const part = project?.parts.find((p) => p.id === at.id);
	if (!project || !part?.reference) throw new Refused("The part is no longer in the project, so the sizes weren't kept.");
	// What the store hands out can't be cloned as it is.
	const before = JSON.parse(JSON.stringify(part.reference)) as Reference;
	const next = withSizes(before, sizes);
	const problem = sizeProblem(next);
	if (problem) throw new Refused(`These sizes don't go together with the others of ${part.name}, so they weren't kept. ${problem}`);
	// A call repeated after a restart changes nothing more.
	if (JSON.stringify(next) !== JSON.stringify(before)) {
		part.reference = next;
		project.revision++;
	}
	return { project: { ...project, designs: project.designs.map((link) => ({ ...link })) }, name: part.name };
}
