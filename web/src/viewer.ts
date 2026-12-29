// The 3D view of a model: one finger turns it, two move and zoom.
import {
	AmbientLight,
	BufferAttribute,
	BufferGeometry,
	DirectionalLight,
	EdgesGeometry,
	ExtrudeGeometry,
	GridHelper,
	LineBasicMaterial,
	LineSegments,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	MeshBasicMaterial,
	Path,
	Shape,
	SphereGeometry,
	PerspectiveCamera,
	Scene,
	Sphere,
	Vector3,
	WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Paint, Reference } from "../../src/api.ts";
import { turnOf } from "../../src/assembly.ts";
import { stlCorners } from "../../src/project.ts";
import { edgeLines } from "./edges.ts";
import { paintedGeometry } from "./paint.ts";
import { createPartsView, type Parts, type PartsView } from "./parts-view.ts";

type Overlay = { shape: Reference; color: string; access: boolean };

function stlGeometry(stl: Uint8Array) {
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(stlCorners(stl), 3));
	geometry.computeVertexNormals();
	geometry.computeBoundingBox();
	return geometry;
}

// Draw a purchased part independently of the printable mesh. Holes use the part's local XY origin.
function referenceBox({ width, depth, height, holes }: Reference) {
	const profile = new Shape();
	profile.moveTo(0, 0);
	profile.lineTo(width, 0);
	profile.lineTo(width, depth);
	profile.lineTo(0, depth);
	profile.closePath();
	for (const hole of holes) {
		const path = new Path();
		path.absarc(hole.x, hole.y, hole.diameter / 2, 0, Math.PI * 2, true);
		profile.holes.push(path);
	}
	return new ExtrudeGeometry(profile, { depth: height, bevelEnabled: false });
}

function referenceGeometry(shape: Reference, stl?: Uint8Array) {
	const geometry = stl ? stlGeometry(stl) : referenceBox(shape);
	// Each row says which of the part's axes the design's X, Y or Z is.
	const [x, y, z] = turnOf(shape).map(([axis, sign]) => [0, 1, 2].map((k) => (k === axis ? sign : 0))) as [number[], number[], number[]];
	geometry.applyMatrix4(new Matrix4().set(x[0]!, x[1]!, x[2]!, 0, y[0]!, y[1]!, y[2]!, 0, z[0]!, z[1]!, z[2]!, 0, 0, 0, 0, 1));
	geometry.computeBoundingBox();
	const { min } = geometry.boundingBox!;
	return geometry.translate(shape.x - min.x, shape.y - min.y, shape.z - min.z);
}

function referenceMesh({ shape, color, access }: Overlay, stl?: Uint8Array) {
	const geometry = referenceGeometry(shape, stl);
	const mesh = new Mesh(
		geometry,
		new MeshStandardMaterial({
			color,
			transparent: access,
			depthWrite: !access,
			opacity: access ? 0.25 : 1,
		}),
	);
	const outline = new LineSegments(new EdgesGeometry(geometry, 25), new LineBasicMaterial({ color: access ? color : 0x182a28 }));
	return { mesh, outline };
}

export type Viewer = {
	/** Shows a binary STL. The camera stays unless `fit`. */
	show(
		stl: Uint8Array,
		fit: boolean,
		point?: readonly number[],
		parts?: Parts,
		/** The bodies of the bought parts among them, in order: an STL, or shapes with the file some have. */
		bought?: readonly (Uint8Array | readonly { shape: Reference; mesh: Uint8Array | undefined }[])[],
		/** The colors of the model. Parts have theirs themselves. */
		paint?: readonly Paint[],
	): void;
	/** Pulls the parts apart, or puts them together. */
	setApart(isApart: boolean): void;
	/** Moves the camera so that a model has room before it is shown. Not once the person turned it, unless `anyway`. */
	makeRoom(stl: Uint8Array, anyway: boolean): void;
	fit(): void;
	setVisible(layer: number, visible: boolean): void;
	snapshot(): Promise<Blob | null>;
	close(): void;
};

export function createViewer(canvas: HTMLCanvasElement, overlays: Overlay[] = [], files = new Map<string, Uint8Array>()): Viewer {
	const colors = getComputedStyle(canvas);
	const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
	const scene = new Scene();
	const camera = new PerspectiveCamera(35, 1, 0.1, 10_000);
	// Printers measure height along Z.
	camera.up.set(0, 0, 1);
	const controls = new OrbitControls(camera, canvas);
	if (canvas.closest("[data-inline]")) {
		// The wheel scrolls the page. A pinch on a trackpad comes as a wheel with Ctrl held, and zooms.
		canvas.addEventListener("wheel", ({ ctrlKey }) => (controls.enableZoom = ctrlKey), { capture: true, passive: true });
		canvas.addEventListener("wheel", () => (controls.enableZoom = true), { passive: true });
	}
	const sun = new DirectionalLight(0xffffff, 2.2);
	sun.position.set(-0.6, -1, 1.4);
	camera.add(sun);
	const grid = new GridHelper(256, 16, colors.getPropertyValue("--line").trim(), colors.getPropertyValue("--line").trim());
	grid.rotation.x = Math.PI / 2;
	grid.material.transparent = true;
	grid.material.opacity = 0.16;
	const accent = colors.getPropertyValue("--accent").trim();
	const body = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ color: accent, roughness: 0.72, metalness: 0 }));
	const edges = new LineSegments(
		new BufferGeometry(),
		new LineBasicMaterial({ color: colors.getPropertyValue("--ink").trim(), transparent: true, opacity: 0.5 }),
	);
	// The marked point may be inside the solid, e.g. the centre of an overlap.
	const pin = new Mesh(new SphereGeometry(1, 24, 16), new MeshBasicMaterial({ color: 0xc41d49, depthTest: false, transparent: true }));
	pin.renderOrder = 2;
	pin.visible = false;
	scene.add(pin, new AmbientLight(0xffffff, 1.5), camera, grid, body, edges);
	const layers = [{ mesh: body, outline: edges }, ...overlays.map((layer) => referenceMesh(layer, layer.shape.mesh ? files.get(layer.shape.mesh) : undefined))];
	if (overlays.length) {
		// See through the shell even when the case is closed.
		body.material.transparent = true;
		body.material.opacity = 0.32;
		body.material.depthWrite = false;
		for (const { mesh, outline } of layers.slice(1)) scene.add(mesh, outline);
	}

	let frame = 0;
	let isTurned = false;
	/** What the camera was last moved for. */
	let seen: Sphere | undefined;
	// A finger that only scrolls past touches it without turning it.
	let isHeld = false;
	controls.addEventListener("start", () => (isHeld = true));
	controls.addEventListener("end", () => (isHeld = false));
	let parts: PartsView | undefined;
	const render = () => {
		renderer.render(scene, camera);
		parts?.label();
	};
	const draw = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), render())));
	const settle = () => {
		parts?.look();
		draw();
	};
	controls.addEventListener("end", settle);
	controls.addEventListener("change", () => {
		isTurned ||= isHeld;
		draw();
	});

	/** All that can be seen: the model and what it's checked against. */
	const everything = (model = body.geometry.boundingSphere) => {
		const bounds = model?.clone() ?? new Sphere(new Vector3(), 50);
		for (const { mesh } of layers.slice(1)) {
			mesh.geometry.computeBoundingSphere();
			bounds.union(mesh.geometry.boundingSphere!);
		}
		return bounds;
	};
	/** As large as the parts can be between their labels, from the usual side. */
	const fitParts = (view: PartsView) => {
		const { clientWidth: width, clientHeight: height } = canvas;
		if (!width || !height) return;
		const box = view.bounds();
		const center = box.getCenter(new Vector3());
		const look = new Vector3(-0.75, -1, view.from).normalize();
		const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((n) =>
			new Vector3(n & 1 ? box.max.x : box.min.x, n & 2 ? box.max.y : box.min.y, n & 4 ? box.max.z : box.min.z).sub(center),
		);
		const right = new Vector3().crossVectors(camera.up, look).normalize();
		const up = new Vector3().crossVectors(look, right);
		const { left: before, right: after } = view.margins(width);
		const tall = Math.tan((camera.fov * Math.PI) / 360);
		const [across, high] = [tall * (width / height) * (1 - before - after) * 0.94, tall * 0.8];
		const distance = Math.max(...corners.map((at) => at.dot(look) + Math.max(Math.abs(at.dot(right)) / across, Math.abs(at.dot(up)) / high)));
		isTurned = false;
		// The middle of the parts is in the middle of what the labels leave free, above the buttons.
		camera.setViewOffset(width, height, ((after - before) / 2) * width, height * 0.04, width, height);
		controls.target.copy(center);
		camera.position.copy(center).addScaledVector(look, distance);
		camera.near = distance / 100;
		camera.far = distance * 100;
		camera.updateProjectionMatrix();
		controls.update();
	};
	const fit = (sphere = everything()) => {
		if (parts) {
			fitParts(parts);
			return settle();
		}
		camera.clearViewOffset();
		const { center, radius } = sphere;
		seen = sphere.clone();
		isTurned = false;
		const distance = (radius * 1.15) / Math.sin(((camera.aspect < 1 ? camera.fov * camera.aspect : camera.fov) * Math.PI) / 360);
		controls.target.copy(center);
		camera.position.copy(center).add(new Vector3(-0.75, -1, 0.75).setLength(distance));
		camera.near = distance / 100;
		camera.far = distance * 100;
		camera.updateProjectionMatrix();
		controls.update();
		draw();
	};
	const resize = () => {
		const { clientWidth: width, clientHeight: height } = canvas;
		if (!width || !height) return;
		renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
		renderer.setSize(width, height, false);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		if (parts) {
			if (!isTurned) fitParts(parts);
			parts.look();
		}
		// At once, or a resize shows an empty canvas for a frame.
		render();
	};
	resize();
	const observer = new ResizeObserver(resize);
	observer.observe(canvas);

	return {
		show(stl, shouldFit, point, made, bought = [], paint) {
			const geometry = stlGeometry(stl);
			const { min } = geometry.boundingBox!;
			geometry.computeBoundingSphere();
			pin.visible = !!point;
			if (point) {
				pin.position.fromArray(point);
				pin.scale.setScalar(geometry.boundingSphere!.radius * 0.045);
			}
			const corners = geometry.getAttribute("position").array as Float32Array;
			// A shape on the way to the last one has other triangles.
			const colored = paint && !made && paint.reduce((sum, { triangles }) => sum + triangles, 0) === corners.length / 9;
			const shown = colored ? paintedGeometry(corners, paint, accent) : geometry;
			if (colored) shown.computeBoundingSphere();
			body.material.color.set(colored ? "#ffffff" : accent);
			body.material.vertexColors = !!colored;
			body.material.needsUpdate = true;
			for (const [object, next] of [
				[body, shown],
				[edges, new BufferGeometry().setAttribute("position", new BufferAttribute(edgeLines(corners, 25), 3))],
			] as const) {
				object.geometry.dispose();
				object.geometry = next;
			}
			grid.position.z = min.z;
			canvas.dataset.triangles = String(corners.length / 9);
			canvas.dataset.colors = colored ? [...new Set(paint.flatMap(({ color, bands }) => bands?.map(({ color }) => color) ?? color ?? []))].join(" ") : "";
			const hadParts = !!parts;
			if (parts) scene.remove(parts.object);
			parts?.close();
			parts = undefined;
			const count = corners.length / 9;
			if (made && made.triangles.reduce((sum, own) => sum + own, 0) === count) {
				const added = bought.map((body) => {
					if (body instanceof Uint8Array) return [stlCorners(body)];
					return body.map(({ shape, mesh }) => {
						const solid = referenceGeometry(shape, mesh);
						solid.dispose();
						return solid.getAttribute("position").array as Float32Array;
					});
				});
				const all = [corners, ...added.flat()];
				const together = new Float32Array(all.reduce((sum, { length }) => sum + length, 0));
				let at = 0;
				for (const own of all) {
					together.set(own, at);
					at += own.length;
				}
				const triangles = [...made.triangles, ...added.map((own) => own.reduce((sum, { length }) => sum + length / 9, 0))];
				parts = createPartsView(
					together,
					{ ...made, triangles },
					{
						canvas,
						renderer,
						camera,
						draw,
						ink: colors.getPropertyValue("--ink").trim(),
					},
				);
			}
			if (parts) scene.add(parts.object);
			canvas.toggleAttribute("data-flat", !parts || parts.isFlat);
			body.visible = edges.visible = grid.visible = !parts;
			if (shouldFit || (!isTurned && (parts || hadParts))) fit();
			else settle();
		},
		setApart(isApart) {
			const view = parts;
			view?.setApart(isApart, !matchMedia("(prefers-reduced-motion: reduce)").matches, () => {
				if (!isTurned) fitParts(view);
			});
		},
		makeRoom(stl, anyway) {
			const geometry = stlGeometry(stl);
			geometry.computeBoundingSphere();
			const next = everything(geometry.boundingSphere);
			geometry.dispose();
			const isInside = seen && seen.center.distanceTo(next.center) + next.radius <= seen.radius * 1.05;
			if (anyway || (!isTurned && !isInside)) fit(next);
		},
		fit: () => fit(),
		setVisible(layer, visible) {
			const { mesh, outline } = layers[layer]!;
			mesh.visible = outline.visible = visible;
			draw();
		},
		snapshot() {
			renderer.render(scene, camera);
			return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
		},
		close() {
			cancelAnimationFrame(frame);
			observer.disconnect();
			controls.dispose();
			parts?.close();
			for (const { geometry, material } of [grid, pin, ...layers.flatMap(({ mesh, outline }) => [mesh, outline])]) {
				geometry.dispose();
				(material as LineBasicMaterial).dispose();
			}
			renderer.dispose();
		},
	};
}
