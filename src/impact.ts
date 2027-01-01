// Both the answer to the agent and the design page compare the same two saved versions.
import type { DesignBody, DesignVersion } from "./api.ts";

type Version = Pick<DesignVersion, "number" | "bodies" | "parameters" | "size">;

function parts(before: DesignBody[], after: DesignBody[]) {
	const old = new Map(before.map((body) => [body.name, body]));
	const names = new Set(after.map((body) => body.name));
	if (!old.size || !names.size || old.size !== before.length || names.size !== after.length) return;
	const added: string[] = [];
	const changed: string[] = [];
	const unchanged: string[] = [];
	// A matching volume and bounding box can hide a hole that moved. Only the exact mesh counts.
	const same = (a: DesignBody, b: DesignBody) => a.mesh === b.mesh && a.color === b.color && JSON.stringify(a.bands) === JSON.stringify(b.bands);
	for (const body of after) {
		const previous = old.get(body.name) ?? before.find((b) => !names.has(b.name) && old.has(b.name) && same(body, b));
		if (previous) old.delete(previous.name);
		const list = !previous ? added : same(previous, body) ? unchanged : changed;
		list.push(body.name);
	}
	return { added, changed, unchanged, removed: [...old.keys()] };
}

/** A reused shape says nothing about whether it fits the parts that changed. */
export function impact(before: Version, after: Version) {
	const parameters = new Map(before.parameters?.map(({ name, value }) => [name, value]));
	const changes_mm = (after.parameters ?? []).flatMap(({ name, value }) => {
		const prior = parameters.get(name);
		return prior === undefined || prior === value ? [] : [{ name, before: prior, after: value }];
	});
	for (const [axis, name] of ["Overall width", "Overall depth", "Overall height"].entries()) {
		const a = before.size[axis]!,
			b = after.size[axis]!;
		if (a !== b && !changes_mm.some((change) => change.before === a && change.after === b)) changes_mm.push({ name, before: a, after: b });
	}
	const bodies = parts(before.bodies ?? [], after.bodies ?? []);
	return { from: before.number, changes_mm, ...(bodies && { bodies }) };
}

/** One STL can keep the layout of changed parts on one bed. It can't carry colors or multiple plates. */
export function changedParts(version: DesignVersion, { bodies }: ReturnType<typeof impact>) {
	if (!bodies?.unchanged.length || version.plates?.length || !version.bodies?.length) return;
	const included = new Set([...bodies.added, ...bodies.changed]);
	const found = version.bodies.filter(({ name }) => included.has(name));
	if (!found.length || found.length !== included.size || found.some((b) => b.color || b.bands?.length || b.at[2] !== found[0]!.at[2])) return;
	return found.map(({ name }) => name);
}

/** 'bodiesIn' verified the order of the body meshes against this binary STL when it was saved. */
export function partsStl(stl: Uint8Array, bodies: readonly DesignBody[], names: readonly string[]): Uint8Array<ArrayBuffer> {
	const keep = new Set(names);
	const count = bodies.reduce((sum, { triangles }) => sum + triangles, 0);
	const selected = bodies.filter(({ name }) => keep.has(name));
	if (
		!keep.size ||
		selected.length !== keep.size ||
		bodies.some(({ triangles }) => !Number.isSafeInteger(triangles) || triangles < 1) ||
		stl.length !== 84 + 50 * count ||
		new DataView(stl.buffer, stl.byteOffset).getUint32(80, true) !== count
	)
		throw new Error("Couldn’t separate the parts in this file.");
	const wanted = selected.reduce((sum, { triangles }) => sum + triangles, 0);
	const bytes = new Uint8Array(84 + 50 * wanted);
	new DataView(bytes.buffer).setUint32(80, wanted, true);
	let start = 84;
	let target = 84;
	for (const { name, triangles } of bodies) {
		const length = triangles * 50;
		if (keep.has(name)) {
			bytes.set(stl.subarray(start, start + length), target);
			target += length;
		}
		start += length;
	}
	return bytes;
}
