import type { Verification } from "./api.ts";
import { stlCorners } from "./project.ts";

type Point = [number, number, number];
type Check = Verification["checks"][number];
const eps = 0.0001; // mm. Allow for float round-off in a flat face.
const mm = (value: number) => Number(value.toFixed(2));
const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

// The same operation finds whole connected surfaces and, using only horizontal edges, regions at one height.
function groups(size: number) {
	const parent = Int32Array.from({ length: size }, (_, i) => i);
	function root(i: number) {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]];
		return i;
	}
	return {
		root,
		join: (a: number, b: number) => {
			parent[root(a)] = root(b);
		},
	};
}

/** The polygon of support, counterclockwise, even when a part stands on several feet. */
function hull(contact: Point[]) {
	const side = () => {
		const chain: Point[] = [];
		for (const point of contact) {
			while (chain.length > 1 && cross(chain.at(-2)!, chain.at(-1)!, point) <= 0) chain.pop();
			chain.push(point);
		}
		chain.pop();
		return chain;
	};
	contact.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const lower = side();
	contact.reverse();
	return lower.concat(side());
}

type Shell = {
	origin: Point;
	low: Point;
	high: Point;
	volume: number;
	moment: Point;
	contact: Point[];
	area: number;
};

/** Signed volume and first moments of the tetrahedron from the shell's origin to this face, times six. */
function addFace(shell: Shell, a: Point, b: Point, c: Point, bed: number) {
	const { origin: o, moment } = shell;
	const volume = (a[2] - o[2]) * cross(o, b, c) + (b[2] - o[2]) * cross(o, c, a) + (c[2] - o[2]) * cross(o, a, b);
	shell.volume += volume;
	for (let i = 0; i < 3; i++) moment[i] += (volume * (a[i] - o[i] + (b[i] - o[i]) + (c[i] - o[i]))) / 4;
	if (Math.max(a[2], b[2], c[2]) <= bed + eps) shell.area += Math.abs(cross(a, b, c)) / 2;
}

function footing({ contact, area, volume, moment, origin }: Shell, bed: number, nozzle: number): Check[] {
	const polygon = hull(contact);
	if (polygon.length < 3 || area < eps)
		return [
			{ kind: "stability", status: "warning", detail: "Only a point or edge touches the bed. Try a flatter side.", point: contact[0] },
			{ kind: "warping", status: "unknown", detail: "No flat base to check for lifting." },
		];
	const centre = moment.map((sum, i) => origin[i] + sum / volume) as Point;
	let margin = Infinity;
	let corner: Point | undefined;
	for (const [i, p] of polygon.entries()) {
		const [a, b] = [polygon.at(i - 1)!, polygon[(i + 1) % polygon.length]];
		margin = Math.min(margin, cross(p, b, centre) / Math.hypot(b[0] - p[0], b[1] - p[1]));
		// A corner turning by at least 45° concentrates contraction as the first layers cool.
		const angle = Math.atan2(cross(a, p, b), (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]));
		if (angle >= Math.PI / 4) corner = p;
	}
	// Screen for less than a nozzle of margin or a tipping angle below 5°. Adhesion and actual infill are unknown.
	const height = centre[2] - bed;
	const narrow = margin < Math.max(nozzle, height * Math.tan(Math.PI / 36));
	const balance = `If printed solid, the centre of mass sits ${mm(height)} mm high and ${mm(Math.abs(margin))} mm ${margin < 0 ? "beyond" : "inside"} the base edge.`;
	// A broad first layer needs at least the contact area of a 50 mm square. Ignore the gaps between feet.
	const lifts = corner && area >= 2500;
	return [
		{
			kind: "stability",
			status: narrow ? "warning" : "pass",
			detail: narrow ? balance + " It may tip. Try a wider base or a brim." : balance,
			...(narrow && { point: centre }),
		},
		{
			kind: "warping",
			status: lifts ? "warning" : "pass",
			detail: lifts
				? `${Math.round(area)} mm² touch the bed. Sharp corners may lift as they cool. Consider a brim.`
				: "No broad base with sharp corners found.",
			...(lifts && { point: corner }),
		},
	];
}

const onBed = ["stability", "warping"] as const;
function unknown(detail: string): Check[] {
	return (["floating", ...onBed] as const).map((kind) => ({ kind, status: "unknown", detail }));
}

/** A separate piece might sit on top of another one. Use the boxes only to rule out contact. */
function below(shell: Shell, other: Shell, z: number) {
	return (
		other !== shell &&
		other.low[2] < z &&
		other.high[2] >= z - eps &&
		other.low[0] <= shell.high[0] &&
		other.high[0] >= shell.low[0] &&
		other.low[1] <= shell.high[1] &&
		other.high[1] >= shell.low[1]
	);
}

/** Use exact coordinates for shared vertices. Welding nearby points would close real gaps. */
function index(corners: Float32Array) {
	const points: Point[] = [];
	const ids = new Map<string, number>();
	const faces = new Int32Array(corners.length / 3);
	let bed = Infinity;
	for (let i = 0; i < corners.length; i += 3) {
		const point: Point = [corners[i], corners[i + 1], corners[i + 2]];
		const key = point.join(",");
		const id = ids.get(key) ?? points.length;
		if (id === points.length) {
			points.push(point);
			ids.set(key, id);
			bed = Math.min(bed, point[2]);
		}
		faces[i / 3] = id;
	}
	return { points, faces, bed };
}

/** Check the unsliced, uncentred model as it stands. Slicing lowers its lowest point onto the bed. */
export function printability(stl: Uint8Array, nozzle: number): Check[] {
	// Bound the edge and vertex maps before allocating them on the save path.
	if (stl.length > 84 + 50 * 60_000) return unknown("Too many triangles for a bed check.");
	let corners: Float32Array;
	try {
		corners = stlCorners(stl);
	} catch {
		return unknown("Couldn't read the print surface.");
	}
	if (!corners.every(Number.isFinite) || !(nozzle > 0 && Number.isFinite(nozzle))) return unknown("Missing geometry or nozzle size.");
	const { points, faces, bed } = index(corners);
	const whole = groups(points.length);
	const level = groups(points.length);
	const edges = new Map<number, number>();
	const uncertain = () => unknown("Couldn't measure the closed surface of each piece.");
	// Every edge must be shared exactly twice, in opposite directions, for the volume calculation.
	for (let i = 0; i < faces.length; i++) {
		const a = faces[i],
			b = faces[i % 3 === 2 ? i - 2 : i + 1];
		const key = Math.min(a, b) * points.length + Math.max(a, b);
		const first = edges.get(key);
		if (first === undefined) edges.set(key, a);
		else if (first === b) edges.set(key, -1);
		else return uncertain();
		whole.join(a, b);
		if (Math.abs(points[a][2] - points[b][2]) <= eps) level.join(a, b);
	}
	for (const value of edges.values()) if (value !== -1) return uncertain();
	edges.clear();

	const shells = new Map<number, Shell>();
	for (const [i, p] of points.entries()) {
		const id = whole.root(i);
		if (!shells.has(id)) shells.set(id, { origin: p, low: [...p], high: [...p], contact: [], area: 0, volume: 0, moment: [0, 0, 0] });
		if (shells.size > 256) return unknown("Too many pieces for a bed check.");
		const shell = shells.get(id)!;
		if (p[2] <= bed + eps) shell.contact.push(p);
		for (let k = 0; k < 3; k++) {
			shell.low[k] = Math.min(shell.low[k], p[k]);
			shell.high[k] = Math.max(shell.high[k], p[k]);
		}
	}
	// An isolated start is a downward-facing local minimum. A shelf isn't one if its underside
	// reaches a wall that continues down. A pocket floor faces up.
	const supported = new Set<number>();
	const starts = new Map<number, Point>();
	for (let i = 0; i < faces.length; i += 3) {
		const a = points[faces[i]],
			b = points[faces[i + 1]],
			c = points[faces[i + 2]];
		const z = Math.min(a[2], b[2], c[2]);
		const direction = cross(a, b, c);
		const floor = direction > 0 && Math.max(a[2], b[2], c[2]) <= z + eps;
		addFace(shells.get(whole.root(faces[i]))!, a, b, c, bed);
		for (let j = i; j < i + 3; j++) {
			const p = points[faces[j]];
			const flat = level.root(faces[j]);
			if (floor || p[2] > z + eps || p[2] <= bed + eps) supported.add(flat);
			else if (direction < 0) starts.set(flat, p);
		}
	}
	const parts = [...shells.values()];
	// A negative shell may be a sealed cavity. Its mass can't be assigned to a part here.
	if (parts.some(({ volume }) => volume <= eps)) return uncertain();
	const findings = parts.flatMap((shell) =>
		shell.contact.length
			? footing(shell, bed, nozzle)
			: onBed.map((kind): Check => ({ kind, status: "unknown", detail: "A separate piece doesn't reach the bed." })),
	);
	const checks = onBed.map((kind) => {
		const results = findings.filter((check) => check.kind === kind);
		const issue = results.find(({ status }) => status === "warning") ?? results.find(({ status }) => status === "unknown");
		if (!issue && kind === "stability" && results.length > 1)
			return { kind, status: "pass", detail: "Each piece balances on its own base if printed solid." } satisfies Check;
		return issue ?? results[0];
	});
	let unclear = false;
	for (const [flat, point] of starts) {
		if (supported.has(flat)) continue;
		const shell = shells.get(whole.root(flat))!;
		if (parts.some((other) => below(shell, other, point[2]))) {
			unclear = true;
			continue;
		}
		return [
			{
				kind: "floating",
				status: "warning",
				detail: `A section starts ${mm(point[2] - bed)} mm above the bed. Try turning the part or adding supports.`,
				point,
			},
			...checks,
		];
	}
	return [
		unclear
			? { kind: "floating", status: "unknown", detail: "One piece may start on another. Check the sliced layers." }
			: { kind: "floating", status: "pass", detail: "No isolated starts found above the bed." },
		...checks,
	];
}
