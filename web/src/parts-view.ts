// The parts of a design inside the 3D view, each in a colour of its own, with a line to its name. They can be pulled
// apart and put together again.
import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	Color,
	Group,
	LineBasicMaterial,
	LineDashedMaterial,
	LineSegments,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	type Object3D,
	type PerspectiveCamera,
	Raycaster,
	Scene,
	Vector2,
	Vector3,
	type WebGLRenderer,
	WebGLRenderTarget,
} from "three";
import type { Band, Standing } from "../../src/api.ts";
import type { BodyChange, BodyGroup } from "../../src/bodies.ts";
import type { BoughtBody } from "./bought-parts.ts";
import { apart, type Box, GAP, orderOf, type Point, stack, WIDE_GAP } from "./apart.ts";
import { edgeLines } from "./edges.ts";
import { paintedGeometry } from "./paint.ts";

export type Parts = {
	/** How many triangles of the model each body has, in the order they follow each other. */
	triangles: readonly number[];
	groups: readonly (BodyGroup & { change?: BodyChange | undefined; bought?: { isUnsure: boolean } })[];
	isApart: boolean;
	/** The bodies of bought parts. They come after those of the design and aren't in its model. */
	bought?: readonly BoughtBody[];
	/** Of each body of the design. */
	colors: readonly string[];
	/** Of each body that has several colors, one above the other. `colors` then has that of the rest of it. */
	bands?: readonly (readonly Band[] | undefined)[];
	/** How each body stands in `files`. */
	standing?: readonly Standing[];
	/** The files of the bodies where they sit assembled, for a design laid out for printing. They take the place of the model. */
	files?: readonly string[];
};

const MOVE_MS = 550;

/** Hatched in ink on white, as in a drawing, so that no printed part looks like it, whatever its color. */
function boughtMaterial(ink: string, isUnsure: boolean, pixels: number) {
	const material = new MeshStandardMaterial({
		color: "#ffffff",
		roughness: 0.75,
		metalness: 0,
		...(isUnsure && { transparent: true, opacity: 0.45, depthWrite: false }),
	});
	material.onBeforeCompile = (shader) => {
		shader.uniforms.ink = { value: new Color(ink) };
		shader.fragmentShader = shader.fragmentShader.replace("void main() {", "uniform vec3 ink;\nvoid main() {").replace(
			"#include <color_fragment>",
			`#include <color_fragment>
				if (mod(gl_FragCoord.x + gl_FragCoord.y, ${(6 * pixels).toFixed(1)}) < ${(1.4 * pixels).toFixed(1)}) diffuseColor.rgb = mix(diffuseColor.rgb, ink, 0.6);`,
		);
	};
	return material;
}
/** How many pixels wide and high the picture is that tells which part shows where. */
const LOOK = 128;
const WIDE = 560;
/** Between the outermost dot and the labels of a wide view. */
const REACH = 90;
/** The width of a label, as in the styles, and the height of the line that says how many more there are. */
const LABEL = 112;
const MORE = 26;

export type PartsView = {
	object: Group;
	/** The box of all parts where they are. */
	bounds(): Box3;
	/** The share of the view on each side that labels take. */
	margins(width: number): { left: number; right: number };
	/** `onMove` hears of every step on the way. */
	setApart(isApart: boolean, animate: boolean, onMove: () => void): void;
	/** Finds again which spot of each part can be seen. Call it when the camera came to rest. */
	look(): void;
	/** Puts the lines and labels where the parts are now. They keep their order until the next `look`. */
	label(): void;
	/** Parts that lie side by side have nothing to put together. */
	isFlat: boolean;
	/** The usual height to look from. Lower with bought parts, so that what is wide doesn't hide the small ones under it. */
	from: number;
	close(): void;
};

export function createPartsView(
	corners: Float32Array,
	{ triangles, groups, colors, bands, standing, isApart: startsApart }: Parts,
	{ canvas, renderer, camera, draw, ink }: { canvas: HTMLCanvasElement; renderer: WebGLRenderer; camera: PerspectiveCamera; draw: () => void; ink: string },
): PartsView {
	const object = new Group();
	const edges = new LineBasicMaterial({ color: ink, transparent: true, opacity: 0.55 });
	const dashes = new LineDashedMaterial({ color: ink, dashSize: 1.6, gapSize: 1.2 });
	const starts: number[] = [];
	let start = 0;
	for (const count of triangles) {
		starts.push(start);
		start += count * 9;
	}
	const pieces = groups.map(({ bodies, bought }) => {
		const group = new Group();
		const boxes = bodies.map((body): Box => {
			const own = corners.slice(starts[body], starts[body]! + triangles[body]! * 9);
			const layers = !bought && bands?.[body];
			const geometry = layers
				? paintedGeometry(own, [{ triangles: triangles[body]!, bands: [...layers], ...standing?.[body] }], colors[body]!)
				: new BufferGeometry().setAttribute("position", new BufferAttribute(own, 3));
			geometry.computeVertexNormals();
			geometry.computeBoundingBox();
			const lines = new BufferGeometry().setAttribute("position", new BufferAttribute(edgeLines(own, 25), 3));
			const material = bought
				? boughtMaterial(ink, bought.isUnsure, renderer.getPixelRatio())
				: new MeshStandardMaterial({ color: layers ? "#ffffff" : colors[body]!, vertexColors: !!layers, roughness: 0.75, metalness: 0 });
			const outline = new LineSegments(lines, bought?.isUnsure ? dashes : edges);
			if (bought?.isUnsure) outline.computeLineDistances();
			group.add(new Mesh(geometry, material).add(outline));
			const { min, max } = geometry.boundingBox!;
			return { min: min.toArray(), max: max.toArray() };
		});
		object.add(group);
		return { group, boxes, spot: undefined as { at: Vector3; mesh: Mesh } | undefined, middle: new Vector3() };
	});
	const ray = new Raycaster();
	const hasBought = groups.some(({ bought }) => bought);
	const moves = apart(
		pieces.map(({ boxes }) => boxes),
		(outer, inner, side) => {
			const [box] = pieces[inner]!.boxes;
			const [{ min, max }, up] = [box!, side === "above"];
			let hits = 0;
			// A few spots are enough, off the middle and the corners, where holes tend to be.
			for (const [a, b] of [
				[0.07, 0.31],
				[0.31, 0.93],
				[0.69, 0.07],
				[0.93, 0.69],
				[0.47, 0.53],
			] as const) {
				ray.set(new Vector3(min[0] + a * (max[0] - min[0]), min[1] + b * (max[1] - min[1]), (min[2] + max[2]) / 2), new Vector3(0, 0, up ? 1 : -1));
				if (ray.intersectObjects(pieces[outer]!.group.children, false).length) hits++;
			}
			return hits >= 3;
		},
		hasBought ? WIDE_GAP : GAP,
	);
	let isApart = startsApart;
	/** 0 is together and 1 apart. */
	let place = isApart ? 1 : 0;
	const put = (to: number) => {
		place = to;
		for (const [i, { group }] of pieces.entries()) group.position.set(...moves[i]!).multiplyScalar(to);
	};
	put(place);

	// The page draws the labels. This puts them where they belong.
	const board = canvas.parentElement!.querySelector<HTMLElement>(".part-labels");
	const elements = <E extends Element>(selector: string) => [...(board?.querySelectorAll<E>(selector) ?? [])];
	const [labels, lines, dots] = [elements<HTMLElement>(".part-label"), elements<SVGPathElement>("path"), elements<SVGCircleElement>("circle")];
	const tags = groups.map((_, i) => ({
		tag: labels[i]!,
		line: lines[i]!,
		dot: dots[i]!,
		isLeft: false,
		isShown: true,
		height: 0,
		top: undefined as number | undefined,
	}));
	let unshown = 0;
	/** Of the labels on the left and on the right: which, from the top, and how far from the edge of the view. */
	let columns: { own: number[]; edge: number; isLeft: boolean }[] = [];

	// Every part in a flat colour that is its number, small, to read back which part shows where.
	const target = new WebGLRenderTarget(LOOK, LOOK);
	const flat = new Scene();
	const numbered = pieces.map(({ group }, i) => {
		const material = new MeshBasicMaterial({ color: new Color().setRGB((i + 1) / 255, 0, 0), toneMapped: false });
		const copy = new Group();
		for (const mesh of group.children) copy.add(new Mesh((mesh as Mesh).geometry, material));
		flat.add(copy);
		return { copy, material };
	});
	const pixels = new Uint8Array(LOOK * LOOK * 4);
	const isWide = () => canvas.clientWidth >= WIDE;
	const look = () => {
		for (const [i, { copy }] of numbered.entries()) copy.position.copy(pieces[i]!.group.position);
		flat.updateMatrixWorld(true);
		object.updateMatrixWorld(true);
		// It hangs in the shown scene, so drawing this one doesn't bring it up to date.
		camera.updateMatrixWorld();
		const before = renderer.getRenderTarget();
		renderer.setRenderTarget(target);
		renderer.setClearColor(0x000000, 0);
		renderer.clear();
		renderer.render(flat, camera);
		renderer.readRenderTargetPixels(target, 0, 0, LOOK, LOOK, pixels);
		renderer.setRenderTarget(before);
		const at = (x: number, y: number) => (x < 0 || y < 0 || x >= LOOK || y >= LOOK ? 0 : pixels[(y * LOOK + x) * 4]!);
		type Spot = { x: number; y: number; score: number };
		const best: (Spot | undefined)[][] = pieces.map(() => [undefined, undefined]);
		const areas = pieces.map(() => 0);
		for (let y = 0; y < LOOK; y++)
			for (let x = 0; x < LOOK; x++) {
				const i = at(x, y) - 1;
				if (i < 0) continue;
				areas[i]!++;
				// Well inside the part where it can, and near the side its label is on.
				let inside = 0;
				while (
					inside < 3 &&
					[
						[1, 0],
						[-1, 0],
						[0, 1],
						[0, -1],
					].every(([a, b]) => at(x + a! * (inside + 1), y + b! * (inside + 1)) === i + 1)
				)
					inside++;
				for (const side of [0, 1]) {
					const score = inside * 40 + (side ? x : LOOK - x);
					if (!best[i]![side] || score > best[i]![side]!.score) best[i]![side] = { x, y, score };
				}
			}
		// On a wide view the labels stand on both sides, about as many on each. A part behind others keeps its label too.
		for (const piece of pieces) {
			const { min, max } = new Box3().setFromObject(piece.group);
			piece.middle = piece.group.worldToLocal(min.add(max).multiplyScalar(0.5));
		}
		const across = (i: number) =>
			best[i]![0] ? best[i]![0].x + best[i]![1]!.x : (project(pieces[i]!.group, pieces[i]!.middle).x / canvas.clientWidth) * 2 * LOOK;
		const all = [...pieces.keys()];
		const left = new Set(isWide() ? all.toSorted((a, b) => across(a) - across(b)).slice(0, Math.floor(all.length / 2)) : []);
		for (const [i, piece] of pieces.entries()) {
			tags[i]!.isLeft = left.has(i);
			const spot = best[i]![left.has(i) ? 0 : 1];
			piece.spot = undefined;
			if (!spot) continue;
			ray.setFromCamera(new Vector2(((spot.x + 0.5) / LOOK) * 2 - 1, ((spot.y + 0.5) / LOOK) * 2 - 1), camera);
			const [hit] = ray.intersectObjects(piece.group.children, false);
			if (hit) piece.spot = { mesh: hit.object as Mesh, at: hit.object.worldToLocal(hit.point.clone()) };
		}
		arrange(areas);
	};

	const project = (object: Object3D, at: Vector3): Point => {
		const { x, y } = object.localToWorld(at.clone()).project(camera);
		return { x: ((x + 1) / 2) * canvas.clientWidth, y: ((1 - y) / 2) * canvas.clientHeight };
	};
	const endOf = (i: number) => {
		const { spot, group, middle } = pieces[i]!;
		return spot ? project(spot.mesh, spot.at) : project(group, middle);
	};
	/** The buttons of the view are along its lower edge. */
	const room = () => canvas.clientHeight - 56;
	const hasNote = (i: number) => !!groups[i]!.change || !!groups[i]!.bought?.isUnsure;
	/** Chooses the order of the labels, and which of them show when there are more than fit: what changed or needs a check, then what is large. */
	const arrange = (areas: readonly number[]) => {
		if (!board || labels.length !== groups.length) return;
		for (const tag of tags) {
			tag.tag.hidden = false;
			tag.height = tag.tag.offsetHeight + 8;
		}
		const fits = (isLeft: boolean, room: number) => {
			let free = room;
			return new Set(
				[...tags.keys()]
					.filter((i) => tags[i]!.isLeft === isLeft)
					.sort((a, b) => Number(hasNote(b)) - Number(hasNote(a)) || areas[b]! - areas[a]!)
					.filter((i) => (free -= tags[i]!.height) >= 0),
			);
		};
		let shown = new Set([...fits(true, room()), ...fits(false, room())]);
		if (shown.size < tags.length) shown = new Set([...fits(true, room()), ...fits(false, room() - MORE)]);
		unshown = tags.length - shown.size;
		if (unshown) board.dataset.more = `+ ${unshown} more`;
		else delete board.dataset.more;
		for (const [i, tag] of tags.entries()) {
			tag.isShown = shown.has(i);
			tag.tag.hidden = !tag.isShown;
			if (!tag.isShown) tag.top = undefined;
		}
		const width = canvas.clientWidth;
		columns = [true, false].flatMap((isLeft) => {
			const own = [...shown].filter((i) => tags[i]!.isLeft === isLeft);
			if (!own.length) return [];
			const ends = own.map(endOf);
			const xs = ends.map(({ x }) => x);
			// Beside the parts, not at the far edge of a wide view.
			const edge = isWide() ? Math.max(12, (isLeft ? Math.min(...xs) : width - Math.max(...xs)) - REACH - LABEL) : 8;
			const order = orderOf(
				ends,
				own.map((i) => tags[i]!.height),
				{ x: isLeft ? edge + LABEL + 4 : width - edge - LABEL - 4, start: 15, room: room() - (unshown ? MORE : 0) },
			);
			return [{ own: order.map((n) => own[n]!), edge, isLeft }];
		});
	};

	let labelled = 0;
	const label = () => {
		if (!board || labels.length !== groups.length) return;
		const now = performance.now();
		const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
		const share = isStill ? 1 : 1 - Math.exp(-Math.min(now - labelled, 50) / 60);
		labelled = now;
		let isMoving = false;
		for (const { own, edge, isLeft } of columns) {
			const ends = own.map(endOf);
			const tops = stack(
				[...own.keys()],
				ends,
				own.map((i) => tags[i]!.height),
				room() - (unshown && !isLeft ? MORE : 0),
			);
			const from = isLeft ? edge + LABEL + 4 : canvas.clientWidth - edge - LABEL - 4;
			for (const [n, i] of own.entries()) {
				const tag = tags[i]!;
				const by = tops[n]! - (tag.top ?? tops[n]!);
				// A label that changes its place slides there.
				const isThere = Math.abs(by) < 0.5;
				tag.top = isThere ? tops[n]! : tag.top! + by * share;
				isMoving ||= !isThere;
				tag.tag.dataset.side = isLeft ? "left" : "right";
				tag.tag.style.setProperty("--edge", `${edge}px`);
				tag.tag.style.top = `${tag.top + 4}px`;
				const { x, y } = ends[n]!;
				tag.line.setAttribute("d", `M${from} ${tag.top + 4 + 11}L${x} ${y}`);
				tag.dot.setAttribute("cx", String(x));
				tag.dot.setAttribute("cy", String(y));
			}
		}
		for (const [i, { tag, line, dot, isShown }] of tags.entries()) {
			const isSeen = !!pieces[i]!.spot;
			tag.toggleAttribute("data-behind", !isSeen);
			for (const element of [line, dot]) element.toggleAttribute("data-hidden", !isSeen || !isShown);
		}
		if (isMoving) draw();
	};

	let moving = 0;
	return {
		object,
		from: hasBought ? 0.5 : 0.75,
		isFlat: moves.every((move) => move.every((by) => Math.abs(by) < 0.01)),
		bounds() {
			const all = new Box3();
			for (const [i, { boxes }] of pieces.entries()) {
				const by = new Vector3(...moves[i]!).multiplyScalar(place);
				for (const { min, max } of boxes) all.union(new Box3(new Vector3(...min).add(by), new Vector3(...max).add(by)));
			}
			return all;
		},
		margins: (width) => (isWide() ? { left: 150 / width, right: 150 / width } : { left: 0, right: Math.min(0.36, 128 / width) }),
		setApart(next, animate, onMove) {
			if (next === isApart) return;
			isApart = next;
			cancelAnimationFrame(moving);
			const from = place;
			const to = next ? 1 : 0;
			const start = performance.now();
			const tick = (now: number) => {
				const t = animate ? Math.min((now - start) / MOVE_MS, 1) : 1;
				put(from + (to - from) * (1 - (1 - t) ** 3));
				onMove();
				if (t < 1) moving = requestAnimationFrame(tick);
				else look();
				draw();
			};
			tick(start);
		},
		look,
		label,
		close() {
			cancelAnimationFrame(moving);
			target.dispose();
			for (const { material } of numbered) material.dispose();
			for (const { group } of pieces) {
				for (const mesh of group.children as Mesh[]) {
					(mesh.material as MeshStandardMaterial).dispose();
					mesh.geometry.dispose();
					(mesh.children[0] as LineSegments).geometry.dispose();
				}
			}
			edges.dispose();
			dashes.dispose();
		},
	};
}
