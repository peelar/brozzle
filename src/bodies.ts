// The parts a design is made of, as CAD names them, and what a version did to them. The page reads it too, so nothing
// here may reach the disk.
import type { DesignBody } from "./api.ts";
import { cadWords } from "./design-name.ts";

export type BodyChange = "new" | "changed" | "moved";

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-3 + Math.abs(a) * 1e-6;
/** The same shape, wherever it is. */
const isAlike = (a: DesignBody, b: DesignBody) => a.measures.every((value, i) => near(value, b.measures[i]!));

/** What became of each body since the version before, and the names of those that are gone. A body that only got another name is the same one. */
export function changesSince(bodies: readonly DesignBody[], before: readonly DesignBody[]): { changes: (BodyChange | undefined)[]; gone: string[] } {
	const left = new Map(before.map((body) => [body.name, body]));
	const own = bodies.map((body) => {
		const same = left.get(body.name);
		left.delete(body.name);
		return same;
	});
	const changes = bodies.map((body, i): BodyChange | undefined => {
		const old = own[i] ?? [...left.values()].find((other) => isAlike(body, other));
		if (!old) return "new";
		if (!own[i]) left.delete(old.name);
		if (old.mesh === body.mesh) return undefined;
		return isAlike(body, old) && !body.at.every((value, axis) => near(value, old.at[axis]!)) ? "moved" : "changed";
	});
	return { changes, gone: [...left.keys()] };
}

export type BodyGroup = { name: string; /** Indexes of the bodies. */ bodies: number[] };

/** Bodies that differ only in the number at the end of their name are one kind of part: Keycap 1 to Keycap 6. */
export function groupsOf(names: readonly string[]): BodyGroup[] {
	const words = names.map((name) => cadWords(name).replace(/^./u, (letter) => letter.toUpperCase()));
	const kind = (name: string) => name.replace(/[\s_-]*[(#]?\d+\)?$/, "") || name;
	const kinds = Map.groupBy(words.keys(), (i) => kind(words[i]!).toLowerCase());
	return [...kinds.values()].map((bodies) => ({ name: bodies.length > 1 ? kind(words[bodies[0]!]!) : words[bodies[0]!]!, bodies }));
}

/** One binary STL of several, with the bodies in the order given. */
export function joinStls(stls: readonly Uint8Array[]): Uint8Array {
	const joined = new Uint8Array(stls.reduce((sum, { length }) => sum + length - 84, 84));
	new DataView(joined.buffer).setUint32(80, (joined.length - 84) / 50, true);
	let at = 84;
	for (const stl of stls) {
		joined.set(stl.subarray(84), at);
		at += stl.length - 84;
	}
	return joined;
}
