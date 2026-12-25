// The bought parts that show with a design: the project has their names, sizes and places. Only the page draws them, so
// they never get into a model, a slice or a print file.
import type { DesignBody, Instructions, Project, PurchasedPart, Reference } from "../../src/api.ts";
import { designOf, drawn, placesOf } from "../../src/assembly.ts";
import { sizesOf } from "../../src/part-sizes.ts";
import { cleanText } from "../../src/portable.ts";

/** One of a bought part: its shapes in the design, or the file that has it where the instructions put it. */
export type BoughtBody = readonly Reference[] | string;
type Bought = { name: string; bodies: BoughtBody[]; /** Nobody measured one of its sizes, and no maker gives it. */ isUnsure: boolean };

const isUnsure = (reference: Reference) =>
	// Ports aren't drawn, and their sizes say nothing about the shape.
	sizesOf({ ...reference, ports: [] }).some(({ by }) => by !== "you" && by !== "maker");
/** Instructions keep a name as short as this. */
const key = (name: string) => cleanText(name, 80).toLowerCase();
const several = (count: number, name: string) => (count > 1 ? `${count} × ${name}` : name);

/** Bodies that all stand on the bed are laid out for printing, not put together. */
const isLaidOut = (bodies: readonly DesignBody[]) => bodies.every(({ at }) => Math.abs(at[2] - bodies[0]!.at[2]) < 0.5);

/**
 * What a design's project has bought for it. With `isAssembled` the places are those of `guide`, as the design is laid
 * out for printing and its parts go elsewhere. `missing` names what has no known place, and is never drawn.
 */
export function boughtIn(
	project: Pick<Project, "designs" | "parts"> | undefined,
	design: string,
	bodies: readonly DesignBody[],
	guide: Instructions | undefined,
): { bought: Bought[]; missing: string[]; isAssembled: boolean } {
	const sitsHere = ({ reference }: PurchasedPart) => !!project && !!reference && designOf(project, reference) === design;
	/** What has no known design is listed with the project's first, so that it is named once. */
	const isListed = ({ reference }: PurchasedPart) => ((project && designOf(project, reference)) ?? project?.designs[0]?.design) === design;
	const parts = project?.parts ?? [];
	const isAssembled = !!guide && (isLaidOut(bodies) || !parts.some((part) => sitsHere(part) && placesOf(part.reference!).length));
	const bought: Bought[] = [];
	const missing: string[] = [];
	for (const part of parts) {
		const { name, quantity, reference } = part;
		const drawings: BoughtBody[] = !reference
			? []
			: isAssembled
				? guide.parts.flatMap((one, i) => (one.need !== undefined && key(one.name) === key(name) ? [`api/instructions/${guide.id}/${i}.stl`] : []))
				: sitsHere(part)
					? placesOf(reference).map((place) => drawn(reference, place).solids)
					: [];
		if (drawings.length)
			bought.push({ name, bodies: drawings, isUnsure: isUnsure(reference!) || (isAssembled && !!guide.resized?.some((one) => key(one) === key(name))) });
		const left = quantity - drawings.length;
		if (left > 0 && isListed(part)) missing.push(several(left, name));
	}
	return { bought, missing, isAssembled };
}
