// The 3D view of a model: one finger turns it, two move and zoom.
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
	MeshBasicMaterial,
	SphereGeometry,
	PerspectiveCamera,
	Scene,
	Sphere,
	Vector3,
	WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { stlCorners } from "../../src/project.ts";

export type Viewer = {
	/** Shows a binary STL. The camera stays unless `fit`. */
	show(stl: Uint8Array, fit: boolean, point?: readonly number[]): void;
	fit(): void;
	snapshot(): Promise<Blob | null>;
	close(): void;
};

export function createViewer(canvas: HTMLCanvasElement): Viewer {
	const colors = getComputedStyle(canvas);
	const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
	const scene = new Scene();
	const camera = new PerspectiveCamera(35, 1, 0.1, 10_000);
	// Printers measure height along Z.
	camera.up.set(0, 0, 1);
	const controls = new OrbitControls(camera, canvas);
	const sun = new DirectionalLight(0xffffff, 2.2);
	sun.position.set(-0.6, -1, 1.4);
	camera.add(sun);
	const grid = new GridHelper(256, 16, colors.getPropertyValue("--line").trim(), colors.getPropertyValue("--line").trim());
	grid.rotation.x = Math.PI / 2;
	grid.material.transparent = true;
	grid.material.opacity = 0.16;
	const body = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ color: colors.getPropertyValue("--accent").trim(), roughness: 0.72, metalness: 0 }));
	const edges = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: colors.getPropertyValue("--ink").trim(), transparent: true, opacity: 0.5 }));
	// The marked point may be inside the solid, e.g. the centre of an overlap.
	const pin = new Mesh(new SphereGeometry(1, 24, 16), new MeshBasicMaterial({ color: 0xc41d49, depthTest: false, transparent: true }));
	pin.renderOrder = 2;
	pin.visible = false;
	scene.add(pin, new AmbientLight(0xffffff, 1.5), camera, grid, body, edges);

	let frame = 0;
	const draw = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), renderer.render(scene, camera))));
	controls.addEventListener("change", draw);

	const fit = () => {
		const { center, radius } = body.geometry.boundingSphere ?? new Sphere(new Vector3(), 50);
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
		// At once, or a resize shows an empty canvas for a frame.
		renderer.render(scene, camera);
	};
	resize();
	const observer = new ResizeObserver(resize);
	observer.observe(canvas);

	return {
		show(stl, shouldFit, point) {
			const geometry = new BufferGeometry();
			geometry.setAttribute("position", new BufferAttribute(stlCorners(stl), 3));
			geometry.computeVertexNormals();
			const { min } = new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute);
			geometry.computeBoundingSphere();
			pin.visible = !!point;
			if (point) {
				pin.position.fromArray(point);
				pin.scale.setScalar(geometry.boundingSphere!.radius * 0.045);
			}
			for (const [object, next] of [[body, geometry], [edges, new EdgesGeometry(geometry, 25)]] as const) {
				object.geometry.dispose();
				object.geometry = next;
			}
			grid.position.z = min.z;
			canvas.dataset.triangles = String(geometry.getAttribute("position").count / 3);
			if (shouldFit) fit();
			else draw();
		},
		fit,
		snapshot() {
			renderer.render(scene, camera);
			return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
		},
		close() {
			cancelAnimationFrame(frame);
			observer.disconnect();
			controls.dispose();
			for (const { geometry, material } of [body, edges, grid, pin]) {
				geometry.dispose();
				(material as LineBasicMaterial).dispose();
			}
			renderer.dispose();
		},
	};
}
