// The sizes of a bought part, each under a name the agent, the measuring form and the page all use, and who vouches for
// it. The browser reads this too.
import type { Reference, SizeSource } from "./api.ts";

type Size = { name: string; value: number; by?: SizeSource };
const OUTER = { Width: "width", Depth: "depth", Height: "height" } as const;
const BELOW = { "Below the rim width": "width", "Below the rim depth": "depth", "Below the rim height": "height" } as const;
const HOLE = { X: "x", Y: "y", diameter: "diameter" } as const;
const PORT = { "along the side": "across", "above the underside": "up", width: "width", height: "height", "sticks out": "out" } as const;

/** Reads and writes each size where it is kept. */
function* fields(reference: Reference): Generator<{ name: string; get: () => number; set: (value: number) => void }> {
	for (const [name, key] of Object.entries(OUTER)) yield { name, get: () => reference[key], set: (value) => (reference[key] = value) };
	const { below } = reference;
	if (below) for (const [name, key] of Object.entries(BELOW)) yield { name, get: () => below[key], set: (value) => (below[key] = value) };
	for (const [i, hole] of reference.holes.entries())
		for (const [name, key] of Object.entries(HOLE)) yield { name: `Hole ${i + 1} ${name}`, get: () => hole[key], set: (value) => (hole[key] = value) };
	for (const port of reference.ports ?? [])
		for (const [name, key] of Object.entries(PORT)) yield { name: `${port.name} ${name}`, get: () => port[key], set: (value) => (port[key] = value) };
}

export function sizesOf(reference: Reference): Size[] {
	const by = new Map(reference.checked?.map((one) => [one.size, one.by]));
	return Array.from(fields(reference), ({ name, get }) => ({ name, value: get(), ...(by.has(name) && { by: by.get(name)! }) }));
}

/** The reference with these sizes changed, and who vouches for each. A STEP model that no longer has the outer size goes. */
export function withSizes(reference: Reference, sizes: readonly Size[]): Reference {
	const next = structuredClone(reference);
	const at = new Map(Array.from(fields(next), (field) => [field.name, field]));
	const checked = new Map(next.checked?.map((one) => [one.size, one.by]));
	for (const { name, value, by } of sizes) {
		at.get(name)?.set(value);
		if (by) checked.set(name, by);
		else checked.delete(name);
	}
	if (Object.values(OUTER).some((key) => next[key] !== reference[key])) delete next.mesh;
	return marked(next, checked);
}

function marked(part: Reference, by: ReadonlyMap<string, SizeSource>): Reference {
	const reference = { ...part };
	delete reference.checked;
	const checked = sizesOf(reference).flatMap(({ name }) => (by.has(name) ? [{ size: name, by: by.get(name)! }] : []));
	return { ...reference, ...(checked.length && { checked }) };
}

/** After the person edited the part by hand: what he left keeps who vouched for it, what he typed is his. */
export function edited(before: Reference | undefined, after: Reference): Reference {
	const old = new Map(before && sizesOf(before).map((size) => [size.name, size]));
	const by = new Map<string, SizeSource>();
	for (const { name, value } of sizesOf(after)) {
		const same = old.get(name);
		if (same?.value !== value) by.set(name, after.mesh && name in OUTER ? "maker" : "you");
		else if (same.by) by.set(name, same.by);
	}
	return marked(after, by);
}

/**
 * What an agent may save over a part: it never says that the person measured something, and never changes or drops what
 * he did. Returns the sizes it would lose instead.
 */
export function byAgent(before: Reference | undefined, after: Reference | undefined): { reference?: Reference; lost: Size[] } {
	const now = new Map(after && sizesOf(after).map((size) => [size.name, size]));
	const old = new Map(before && sizesOf(before).map((size) => [size.name, size]));
	const lost = [...old.values()].filter(({ name, value, by }) => by === "you" && now.get(name)?.value !== value);
	if (!after || lost.length) return { lost };
	const by = new Map<string, SizeSource>();
	for (const { name, value, by: said } of now.values()) {
		const same = old.get(name);
		if (same?.value === value && same.by) by.set(name, same.by);
		else if (said === "maker") by.set(name, "maker");
	}
	return { reference: marked(after, by), lost };
}

/** What is wrong with how a part's holes and ports lie in it, in a sentence. */
export function sizeProblem({ width, depth, height, below, holes, ports = [] }: Reference): string | undefined {
	if (below && (below.width > width || below.depth > depth || below.height >= height)) return "What is below the rim must be smaller than the whole part.";
	for (const [i, hole] of holes.entries()) {
		const { x, y, diameter } = hole;
		if (Math.min(x, y, width - x, depth - y) < diameter / 2) return "Keep each hole inside the part.";
		if (holes.slice(0, i).some((other) => Math.hypot(x - other.x, y - other.y) < (diameter + other.diameter) / 2)) return "Holes can’t overlap.";
	}
	if (new Set(ports.map((port) => port.name.toLowerCase())).size !== ports.length) return "Give each port of a part a different name.";
	for (const { name, face, across, up } of ports) {
		const [along, high] = face === "left" || face === "right" ? [depth, height] : [width, face === "top" || face === "bottom" ? depth : height];
		if (across < 0 || up < 0 || across > along || up > high) return `The middle of ${name} must lie on the ${face} of the part.`;
	}
	return undefined;
}
