// The parts of assembly instructions in 3D. Each part is the body CAD exported where it sits assembled, or the box of a
// bought part. A step brings its parts in from their side, the parts before it stay, and the ones after it are hidden.
// One finger turns it.
import {
	AmbientLight,
	Box3,
	BufferAttribute,
	BufferGeometry,
	DirectionalLight,
	EdgesGeometry,
	GridHelper,
	LineBasicMaterial,
	LineSegments,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	Scene,
	Sphere,
	Vector3,
	WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Instructions, Side } from "../../src/api.ts";
import { stlCorners } from "../../src/project.ts";

const AXES: Record<Side, [number, number, number]> = {
	right: [1, 0, 0],
	left: [-1, 0, 0],
	back: [0, 1, 0],
	front: [0, -1, 0],
	top: [0, 0, 1],
	bottom: [0, 0, -1],
};
const MOVE_MS = 1400;
const ease = (t: number) => 1 - (1 - t) ** 3;

export type StepsViewer = { show(step: number, animate: boolean): void; fit(): void; close(): void };

export function createStepsViewer(canvas: HTMLCanvasElement, guide: Instructions, stls: Uint8Array[]): StepsViewer {
	const colors = getComputedStyle(canvas);
	const color = (name: string) => colors.getPropertyValue(name).trim();
	const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
	const scene = new Scene();
	const camera = new PerspectiveCamera(35, 1, 0.1, 10_000);
	camera.up.set(0, 0, 1);
	const controls = new OrbitControls(camera, canvas);
	const sun = new DirectionalLight(0xffffff, 2.2);
	sun.position.set(-0.6, -1, 1.4);
	camera.add(sun);
	scene.add(new AmbientLight(0xffffff, 1.5), camera);

	const placed = new MeshStandardMaterial({ color: "#d8d2c2", roughness: 0.8, metalness: 0 });
	// A bought part is only its box, so it stays darker than what was printed.
	const bought = new MeshStandardMaterial({ color: "#9b9587", roughness: 0.8, metalness: 0 });
	const current = new MeshStandardMaterial({ color: color("--accent"), roughness: 0.72, metalness: 0 });
	const edges = new LineBasicMaterial({ color: color("--ink"), transparent: true, opacity: 0.5 });
	const parts = stls.map((stl) => {
		const geometry = new BufferGeometry();
		geometry.setAttribute("position", new BufferAttribute(stlCorners(stl), 3));
		geometry.computeVertexNormals();
		geometry.computeBoundingBox();
		const mesh = new Mesh(geometry, placed);
		mesh.add(new LineSegments(new EdgesGeometry(geometry, 25), edges));
		scene.add(mesh);
		return mesh;
	});

	// Room for every part assembled and at the start of its way in, so the camera never has to move.
	const room = new Box3();
	for (const mesh of parts) room.union(mesh.geometry.boundingBox!);
	const floor = room.min.z;
	for (const step of guide.steps) {
		if (!step.from) continue;
		const by = new Vector3(...AXES[step.from]).multiplyScalar(step.distance ?? 0);
		for (const index of step.parts) room.union(parts[index]!.geometry.boundingBox!.clone().translate(by));
	}
	const size = room.getSize(new Vector3());
	const grid = new GridHelper(Math.ceil(Math.max(size.x, size.y) / 10) * 20 + 40, 16, color("--line"), color("--line"));
	grid.rotation.x = Math.PI / 2;
	grid.position.set(...room.getCenter(new Vector3()).setZ(floor).toArray());
	grid.material.transparent = true;
	grid.material.opacity = 0.16;
	scene.add(grid);

	let frame = 0;
	const draw = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), renderer.render(scene, camera))));
	controls.addEventListener("change", draw);
	const fit = () => {
		const { center, radius } = room.getBoundingSphere(new Sphere());
		const distance = (radius * 1.1) / Math.sin(((camera.aspect < 1 ? camera.fov * camera.aspect : camera.fov) * Math.PI) / 360);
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
		renderer.render(scene, camera);
	};
	resize();
	fit();
	const observer = new ResizeObserver(resize);
	observer.observe(canvas);

	let moving = 0;
	return {
		/** `step` past the last shows the whole of it. */
		show(step, animate) {
			cancelAnimationFrame(moving);
			const coming = guide.steps[step];
			const by = new Vector3(...(coming?.from ? AXES[coming.from] : [0, 0, 0])).multiplyScalar(coming?.distance ?? 0);
			for (const [i, { parts: members }] of guide.steps.entries()) {
				for (const index of members) {
					const mesh = parts[index]!;
					mesh.visible = i <= step;
					mesh.material = i === step ? current : guide.parts[index]!.need === undefined ? placed : bought;
					mesh.position.set(0, 0, 0);
				}
			}
			canvas.dataset.step = String(step);
			const move = (t: number) => {
				for (const index of coming?.parts ?? []) parts[index]!.position.copy(by).multiplyScalar(1 - ease(t));
				renderer.render(scene, camera);
			};
			if (!animate || !coming?.from || matchMedia("(prefers-reduced-motion: reduce)").matches) return move(1);
			move(0);
			const start = performance.now();
			const tick = (now: number) => {
				// A short pause at the start shows where the parts come from.
				const t = Math.min(Math.max((now - start - 300) / MOVE_MS, 0), 1);
				move(t);
				if (t < 1) moving = requestAnimationFrame(tick);
				else canvas.dataset.moved = String(step);
			};
			moving = requestAnimationFrame(tick);
		},
		fit,
		close() {
			cancelAnimationFrame(frame);
			cancelAnimationFrame(moving);
			observer.disconnect();
			controls.dispose();
			for (const mesh of parts) {
				mesh.geometry.dispose();
				for (const child of mesh.children) (child as LineSegments).geometry.dispose();
			}
			for (const material of [placed, bought, current, edges, grid.material]) material.dispose();
			grid.geometry.dispose();
			renderer.dispose();
		},
	};
}
