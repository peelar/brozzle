// A project's part is the one place that has the size of something bought. Instructions and pictures take theirs from it.
import type { Project, Reference } from "./api.ts";
import { cleanText } from "./portable.ts";

/** The known size of a project's part, laid the way that comes closest to `size`, which says how it is turned. */
export function lying(reference: Reference, size: readonly number[]): [number, number, number] {
	const { width: w, depth: d, height: h } = reference;
	const ways: [number, number, number][] = [
		[w, d, h],
		[d, w, h],
		[w, h, d],
		[h, d, w],
		[d, h, w],
		[h, w, d],
	];
	const off = (way: number[]) => way.reduce((sum, value, i) => sum + Math.abs(value - size[i]!), 0);
	return ways.reduce((best, way) => (off(way) < off(best) ? way : best));
}

let read: () => Promise<readonly Project[]> = async () => [];
/** The workspace says where its projects are. */
export const readProjectsWith = (reader: typeof read) => void (read = reader);

/** Finds a bought part by its name in the projects a design belongs to, first the one that sits in this design. `limit` is how much of a name the caller keeps. */
export async function boughtFor(design: string, limit: number): Promise<(name: string) => Reference | undefined> {
	const key = (name: string) => cleanText(name, limit).toLowerCase();
	const parts = (await read()).filter((project) => project.designs.some((link) => link.design === design)).flatMap((project) => project.parts);
	return (name) => {
		const found = parts.flatMap(({ name: own, reference }) => (reference && key(own) === key(name) ? [reference] : []));
		return found.find((reference) => reference.design === design) ?? found[0];
	};
}

/** Which of these bought parts were drawn at a size their project no longer has. */
export function resizedIn(
	known: (name: string) => Reference | undefined,
	parts: readonly { name: string; size?: readonly number[] }[],
): { resized?: string[] } {
	const names = parts.flatMap(({ name, size }) => {
		const reference = size && known(name);
		return reference && lying(reference, size).some((value, i) => Math.abs(value - size[i]!) > 0.01) ? [name] : [];
	});
	return names.length ? { resized: [...new Set(names)] } : {};
}
