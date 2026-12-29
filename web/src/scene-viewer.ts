// Draws a saved version in use like a photo. The shapes are the saved ones. Light, table and scale object are ours.
//
// One picture is the average of many quick ones. Each has the lamp and the sky's light at another place, so shadows get
// soft and corners dark, and moves the lens a little, which smooths edges and puts the far end of the table out of focus.
import {
	AmbientLight,
	Box3,
	BufferAttribute,
	BufferGeometry,
	CanvasTexture,
	Color,
	CylinderGeometry,
	DirectionalLight,
	Euler,
	FloatType,
	Group,
	HalfFloatType,
	LatheGeometry,
	MathUtils,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	type Object3D,
	OrthographicCamera,
	PCFShadowMap,
	PerspectiveCamera,
	PlaneGeometry,
	RepeatWrapping,
	Scene as World,
	ShaderMaterial,
	Sphere,
	SRGBColorSpace,
	TorusGeometry,
	Vector2,
	Vector3,
	WebGLRenderer,
	WebGLRenderTarget,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import type { Scene } from "../../src/api.ts";
import { stlCorners } from "../../src/project.ts";
import { paintedGeometry } from "./paint.ts";

type Bought = Scene["bought"][number];

/** How many quick pictures make one. */
const SHOTS = 96;
/** A slow device stops at fewer, once it has worked this many ms. */
const ENOUGH = 24;
const PATIENCE = 6_000;
/** The usual layer height in mm. Lines finer than a pixel fade out, as they do in a photo. */
const LAYER = 0.2;
const FINISH = { plastic: { roughness: 0.42, metalness: 0 }, paper: { roughness: 0.95, metalness: 0 }, metal: { roughness: 0.3, metalness: 0.7 } };

const random = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** The `n`th point of an even spread over the unit square. */
const spread = (n: number): [number, number] => [(0.5 + n * 0.7548776662) % 1, (0.5 + n * 0.569840291) % 1];

/** Boards of oak, 256 mm to a side. */
function wood(): CanvasTexture<OffscreenCanvas> {
	const size = 1024;
	const canvas = new OffscreenCanvas(size, size);
	const draw = canvas.getContext("2d")!;
	const image = draw.createImageData(size, size);
	const next = random(7);
	const lattice = Float32Array.from({ length: 64 * 64 }, next);
	const noise = (x: number, y: number) => {
		const [i, j] = [Math.floor(x), Math.floor(y)];
		const smooth = (t: number) => t * t * (3 - 2 * t);
		const [u, v] = [smooth(x - i), smooth(y - j)];
		const at = (a: number, b: number) => lattice[(a & 63) + (b & 63) * 64]!;
		return MathUtils.lerp(MathUtils.lerp(at(i, j), at(i + 1, j), u), MathUtils.lerp(at(i, j + 1), at(i + 1, j + 1), u), v);
	};
	const [light, dark] = [
		[205, 167, 122],
		[158, 115, 74],
	] as const;
	for (let y = 0; y < size; y++) {
		const board = Math.floor(y / 256);
		const edge = Math.min(y % 256, 255 - (y % 256));
		for (let x = 0; x < size; x++) {
			// The lattice repeats every 64, so every frequency is a multiple of 64 over the picture.
			const flow = noise((x * 4) / 1024 + board * 17, (y * 64) / 1024) * 2.2;
			const rings = 0.5 + 0.5 * Math.sin((noise((x * 4) / 1024 + board * 9, (y * 16) / 1024) * 9 + flow) * 4);
			const pores = noise((x * 64) / 1024 + board * 5, y / 1.5) ** 3;
			const tone = MathUtils.clamp(0.16 + rings * 0.3 + pores * 0.45 + (lattice[board]! - 0.5) * 0.25, 0, 1);
			const seam = edge < 1 ? 0.55 : 1;
			const at = (y * size + x) * 4;
			for (let c = 0; c < 3; c++) image.data[at + c] = MathUtils.lerp(light[c]!, dark[c]!, tone) * seam;
			image.data[at + 3] = 255;
		}
	}
	draw.putImageData(image, 0, 0);
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = SRGBColorSpace;
	texture.wrapS = texture.wrapT = RepeatWrapping;
	return texture;
}

/** Printed plastic: matt, with a line for each layer once the camera is near enough to see one. */
function printedMaterial(color: string, isPainted: boolean, layers: Scene["printed"][number]["layers"]) {
	const material = new MeshStandardMaterial({ color: isPainted ? "#ffffff" : color, vertexColors: isPainted, roughness: 0.55 });
	material.onBeforeCompile = (shader) => {
		shader.uniforms.up = { value: new Vector3(...layers) };
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nuniform vec3 up;\nvarying float vLayer;\nvarying vec3 vUp;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvLayer = dot(position, up);\nvUp = normalize(normalMatrix * up);");
		shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vLayer;\nvarying vec3 vUp;").replace(
			"#include <normal_fragment_maps>",
			`#include <normal_fragment_maps>
				float turns = vLayer / ${LAYER.toFixed(2)};
				float seen = 1.0 - smoothstep(0.15, 0.6, fwidth(turns));
				float side = 1.0 - abs(dot(normal, vUp));
				normal = normalize(normal + vUp * sin(turns * 6.2831853) * 0.45 * seen * smoothstep(0.1, 0.5, side));`,
		);
	};
	return material;
}

function printedMesh(stl: Uint8Array, { color, layers, bands, base = 0 }: Scene["printed"][number]) {
	const corners = stlCorners(stl);
	const flat = bands
		? paintedGeometry(corners, [{ triangles: corners.length / 9, bands, up: layers, base }], color)
		: new BufferGeometry().setAttribute("position", new BufferAttribute(corners, 3));
	flat.computeVertexNormals();
	// Curves are smooth in life, and edges sharp.
	const geometry = toCreasedNormals(flat, MathUtils.degToRad(28));
	return new Mesh(geometry, printedMaterial(color, !!bands, layers));
}

/** Words or an emoji for the top of a bought part, as large as fits. */
function labelTexture(text: string, width: number, height: number, color: string): CanvasTexture<OffscreenCanvas> {
	const scale = 512 / Math.max(width, height);
	const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
	const draw = canvas.getContext("2d")!;
	const { r, g, b } = new Color(color);
	draw.fillStyle = r * 0.3 + g * 0.6 + b * 0.1 > 0.18 ? "#26231f" : "#f7f4ec";
	draw.textAlign = "center";
	draw.textBaseline = "middle";
	// A picture stands above its words.
	const [, emoji, words] = /^(\p{Extended_Pictographic}(?:\p{Extended_Pictographic}|\p{M}|\p{Emoji_Modifier}|\u{200d})*)?\s*(.*)$/su.exec(text)!;
	const lines = [emoji, words].flatMap((line) => (line ? [line] : []));
	const room = lines.length > 1 ? [canvas.height * 0.5, canvas.height * 0.2] : [canvas.height * 0.62];
	const middles = lines.length > 1 ? [canvas.height * 0.4, canvas.height * 0.82] : [canvas.height * 0.52];
	for (const [i, line] of lines.entries()) {
		// Without an emoji font first, some browsers draw a few of them as outlines.
		const family = line === emoji ? '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"' : "Archivo";
		const font = (size: number) => (draw.font = `600 ${size}px ${family}, system-ui, sans-serif`);
		font(100);
		font(Math.min(room[i]!, (canvas.width * 0.86 * 100) / draw.measureText(line).width));
		draw.fillText(line, canvas.width / 2, middles[i]!);
	}
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = SRGBColorSpace;
	texture.anisotropy = 8;
	return texture;
}

const KEYCAP_TOP = 0.7;
function boughtGeometry({ shape, size, radius }: Bought): BufferGeometry {
	const [x, y, z] = size;
	const least = Math.min(x, y, z);
	if (shape === "cylinder") {
		const r = Math.min(x, y) / 2;
		const bevel = Math.min(r, z) * 0.06;
		const outline = [
			[0, 0],
			[r - bevel, 0],
			[r, bevel],
			[r, z - bevel],
			[r - bevel, z],
			[0, z],
		].map(([a, b]) => new Vector2(a, b));
		return toCreasedNormals(new LatheGeometry(outline, 64), 0.5).rotateX(Math.PI / 2);
	}
	const edge = Math.min(radius ?? (shape === "keycap" ? 1.6 : Math.min(0.4, least / 4)), least / 2.01);
	const geometry = new RoundedBoxGeometry(x, y, z, 5, edge).translate(0, 0, z / 2);
	if (shape === "keycap") {
		const position = geometry.getAttribute("position");
		for (let i = 0; i < position.count; i++) {
			const up = position.getZ(i) / z;
			const narrow = MathUtils.lerp(1, KEYCAP_TOP, up);
			const [a, b] = [position.getX(i) * narrow, position.getY(i) * narrow];
			position.setXY(i, a, b);
		}
		geometry.computeVertexNormals();
	}
	return geometry;
}

const degrees = (turn: readonly number[] = [0, 0, 0]) =>
	// About X first, then Y, then Z, as CAD turns them.
	new Euler(...(turn.map(MathUtils.degToRad) as [number, number, number]), "ZYX");

function boughtMeshes(part: Bought): Group {
	const group = new Group();
	const geometry = boughtGeometry(part);
	const material = new MeshStandardMaterial({ color: part.color, ...FINISH[part.finish ?? "plastic"] });
	const top = part.shape === "keycap" ? KEYCAP_TOP * 0.8 : part.shape === "cylinder" ? 0.7 : 0.96;
	const [width, height] = [part.size[0] * top, part.size[1] * top];
	for (const [i, at] of part.at.entries()) {
		const one = new Group();
		one.add(new Mesh(geometry, material));
		const label = part.labels?.[i];
		if (label) {
			const print = new Mesh(
				new PlaneGeometry(width, height),
				new MeshStandardMaterial({
					map: labelTexture(label, width, height, part.color),
					transparent: true,
					roughness: 0.6,
					polygonOffset: true,
					polygonOffsetFactor: -4,
					polygonOffsetUnits: -4,
				}),
			);
			print.position.z = part.size[2] + 0.02;
			print.userData.flat = true;
			one.add(print);
		}
		one.position.set(...at);
		one.rotation.copy(degrees(part.turn));
		group.add(one);
	}
	return group;
}

const solid = (geometry: BufferGeometry, color: string, roughness = 0.5, metalness = 0) =>
	new Mesh(geometry, new MeshStandardMaterial({ color, roughness, metalness }));

/** Lies along X with its middle at the origin. */
function pencil(): Group {
	const group = new Group();
	const add = (from: number, to: number, r1: number, r2: number, sides: number, color: string, roughness = 0.45, metalness = 0) => {
		const mesh = solid(toCreasedNormals(new CylinderGeometry(r2, r1, to - from, sides), 0.5).rotateZ(-Math.PI / 2), color, roughness, metalness);
		mesh.position.x = (from + to) / 2;
		group.add(mesh);
	};
	add(-87.5, -80, 3.3, 3.3, 24, "#d98a85", 0.9);
	add(-80, -70, 3.6, 3.6, 24, "#c9c3b4", 0.3, 0.7);
	add(-70, 66, 3.9, 3.9, 6, "#2f5d50", 0.35);
	add(66, 82, 3.6, 0.9, 24, "#dcb88a", 0.8);
	add(82, 87.5, 0.9, 0.15, 12, "#3a3937", 0.4);
	group.position.z = 3.4;
	return new Group().add(group);
}
function mug(): Group {
	const outline = [
		[0, 0],
		[36, 0],
		[40, 4],
		[40, 94],
		[39, 95],
		[37, 94],
		[36.5, 8],
		[0, 7],
	].map(([a, b]) => new Vector2(a, b));
	const glaze = "#e9e4d8";
	const cup = solid(toCreasedNormals(new LatheGeometry(outline, 96), 0.7).rotateX(Math.PI / 2), glaze, 0.22);
	const handle = solid(new TorusGeometry(24, 5, 20, 48), glaze, 0.22);
	handle.rotation.x = Math.PI / 2;
	handle.scale.x = 0.85;
	handle.position.set(41, 0, 48);
	const coffee = solid(new CylinderGeometry(37, 37, 0.5, 64).rotateX(Math.PI / 2), "#2b1a10", 0.12);
	coffee.position.z = 78;
	return new Group().add(cup, handle, coffee);
}
/** Its back is at Y 0 and it faces -Y. */
function lightSwitch(): Group {
	const plate = solid(new RoundedBoxGeometry(80, 9, 80, 5, 2.5), "#f4f3ef", 0.35);
	plate.position.y = -4.5;
	const rocker = solid(new RoundedBoxGeometry(56, 5, 56, 5, 1.2), "#fbfaf7", 0.3);
	rocker.position.y = -10;
	rocker.rotation.x = 0.05;
	return new Group().add(plate, rocker);
}

const dispose = (root: Object3D) =>
	root.traverse((object) => {
		if (!(object instanceof Mesh)) return;
		object.geometry.dispose();
		(object.material as MeshStandardMaterial).map?.dispose();
		object.material.dispose();
	});

export type SceneViewer = {
	/** Draws until the picture is smooth, and says when it is. */
	done: Promise<void>;
	close(): void;
};

/**
 * A person can look around, unless it is a `still` of a fixed size.
 *
 * It draws beside the page and copies what is ready. A browser without a GPU waits for a 3D canvas on the page every time
 * it shows a frame, which froze the page for seconds.
 */
export function createSceneViewer(canvas: HTMLCanvasElement, scene: Scene, stls: Uint8Array[], still?: { width: number; height: number }): SceneViewer {
	const stage = new OffscreenCanvas(still?.width ?? 1, still?.height ?? 1);
	const shown = canvas.getContext("2d")!;
	const renderer = new WebGLRenderer({ canvas: stage, antialias: false, preserveDrawingBuffer: true });
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = PCFShadowMap;
	const world = new World();
	const isWall = scene.setting === "wall";

	const object = new Group();
	for (const [i, part] of scene.printed.entries()) object.add(printedMesh(stls[i]!, part));
	for (const part of scene.bought) object.add(boughtMeshes(part));
	object.rotation.copy(degrees(scene.stands));
	object.updateMatrixWorld(true);
	const box = new Box3().setFromObject(object, true);
	const size = box.getSize(new Vector3());
	const middle = box.getCenter(new Vector3());
	// It stands on the table, or its back touches the wall.
	object.position.set(-middle.x, isWall ? -box.max.y : -middle.y, isWall ? -middle.z : -box.min.z);
	world.add(object);
	const placed = box.clone().translate(object.position);

	const longest = Math.max(...size.toArray());
	const kind = scene.beside;
	const known = { pencil, mug, switch: lightSwitch }[kind]();
	if (kind === "pencil") {
		known.position.set(0, placed.min.y - Math.max(16, longest * 0.16), 0);
		known.rotation.z = -0.1;
	} else if (kind === "mug") {
		known.position.set(placed.max.x + 75, Math.min(placed.max.y, 40), 0);
		known.rotation.z = -0.5;
	} else known.position.set(placed.max.x + Math.max(40, size.x * 0.18) + 40, 0, 0);
	world.add(known);

	const reach = longest + 400;
	const texture = isWall ? undefined : wood();
	texture?.repeat.set((reach * 40) / 256, (reach * 40) / 256);
	if (texture) texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
	const ground = new Mesh(
		new PlaneGeometry(reach * 40, reach * 40),
		new MeshStandardMaterial(isWall ? { color: "#ebe7de", roughness: 0.95 } : { map: texture!, roughness: 0.5 }),
	);
	if (isWall) ground.rotation.x = Math.PI / 2;
	world.add(ground);
	world.traverse((mesh) => {
		if (!(mesh instanceof Mesh)) return;
		mesh.castShadow = mesh !== ground && !mesh.userData.flat;
		mesh.receiveShadow = true;
	});

	// A little light from everywhere. Reflections are of the lamp and the sky, which move all over: a room to reflect takes
	// a slow device longer to prepare than the first picture, and the page's other 3D views wait for it.
	world.add(new AmbientLight("#ffffff", 0.9));
	world.background = new Color("#cfc9bd");

	const subject = placed.clone().union(new Box3().setFromObject(known));
	const bounds = placed.getBoundingSphere(new Sphere());
	const lit = subject.getBoundingSphere(new Sphere());
	const lamp = new DirectionalLight("#fff1dc", 3);
	const sky = new DirectionalLight("#e6edff", 2.3);
	for (const light of [lamp, sky]) {
		light.castShadow = true;
		light.shadow.mapSize.set(1024, 1024);
		light.shadow.radius = 1.5;
		const r = lit.radius * 1.15;
		Object.assign(light.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: lit.radius * 8 });
		light.shadow.normalBias = lit.radius / 500;
		light.shadow.bias = -0.0006;
		light.target.position.copy(lit.center);
		world.add(light, light.target);
	}

	const camera = new PerspectiveCamera(26, 1, 1, 100_000);
	camera.up.set(0, 0, 1);
	const look = isWall ? new Vector3(-0.38, -1, 0.16) : new Vector3(-0.42, -1, 0.62);
	const target = bounds.center.clone();
	const fit = () => {
		// All of the design, and most of the object beside it.
		target.copy(bounds.center).lerp(lit.center, 0.6);
		const radius = MathUtils.lerp(bounds.radius, lit.radius, 0.6) * 0.92;
		const half = MathUtils.degToRad(camera.fov / 2);
		const distance = radius / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect)));
		camera.position.copy(target).addScaledVector(look.clone().normalize(), distance);
		camera.near = distance / 50;
		camera.far = distance * 60;
		camera.lookAt(target);
		camera.updateProjectionMatrix();
	};

	const controls = still ? undefined : new OrbitControls(camera, canvas);
	if (controls) {
		controls.enablePan = false;
		// Never from under the table, or so flat along the wall that its end shows.
		[controls.minPolarAngle, controls.maxPolarAngle] = isWall ? [0.85, 2.3] : [0, 1.45];
		if (isWall) [controls.minAzimuthAngle, controls.maxAzimuthAngle] = [-0.95, 0.95];
	}

	// The average, in linear light. Adding is in half floats when a phone can't blend whole ones.
	const type = renderer.extensions.has("EXT_float_blend") && renderer.extensions.has("EXT_color_buffer_float") ? FloatType : HalfFloatType;
	const shot = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
	const sum = new WebGLRenderTarget(1, 1, { type, depthBuffer: false });
	const flat = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	const adding = new MeshBasicMaterial({ map: shot.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
	const showing = new ShaderMaterial({
		uniforms: { sum: { value: sum.texture } },
		vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
		// The curve is Hable's: it keeps colors close to the filament's, and rolls off only what is bright.
		fragmentShader: `uniform sampler2D sum; varying vec2 at;
			vec3 curve(vec3 x) { return ((x * (0.15 * x + 0.05) + 0.004) / (x * (0.15 * x + 0.5) + 0.06)) - 0.0667; }
			void main() {
				vec3 c = curve(texture2D(sum, at).rgb * 3.1) / curve(vec3(9.0));
				vec2 off = at - 0.5;
				c *= 1.0 - dot(off, off) * 0.28;
				gl_FragColor = vec4(mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 1.0);
			}`,
		depthTest: false,
	});
	const quad = new Mesh<PlaneGeometry, MeshBasicMaterial | ShaderMaterial>(new PlaneGeometry(2, 2), adding);

	let count = 0;
	let frame = 0;
	let finish!: () => void;
	const done = new Promise<void>((resolve) => (finish = resolve));
	const sun = new Vector3(-0.75, isWall ? -0.85 : -0.4, 0.95).normalize();
	const across = new Vector3().crossVectors(sun, new Vector3(0, 0, 1)).normalize();
	const above = new Vector3().crossVectors(across, sun);
	const facing = isWall ? new Matrix4().makeRotationX(Math.PI / 2) : new Matrix4();
	const eye = new Vector3();
	const one = () => {
		const [a, b] = spread(count);
		const [c, d] = spread(count + 31);
		const far = lit.radius * 4;
		lamp.position
			.copy(sun)
			.addScaledVector(across, (a - 0.5) * 0.42)
			.addScaledVector(above, (b - 0.5) * 0.42)
			.normalize()
			.multiplyScalar(far)
			.add(lit.center);
		// Evenly over the half of the sky the ground faces, by how much of its light arrives.
		const r = Math.sqrt(c * 0.96);
		sky.position.set(r * Math.cos(d * 2 * Math.PI), r * Math.sin(d * 2 * Math.PI), Math.sqrt(1 - r * r));
		sky.position.applyMatrix4(facing).multiplyScalar(far).add(lit.center);

		const { width, height } = shot;
		camera.setViewOffset(width, height, a - 0.5, b - 0.5, width, height);
		eye.copy(camera.position);
		const rotation = camera.quaternion.clone();
		const focus = controls?.target ?? target;
		const lens = eye.distanceTo(focus) * 0.003;
		const angle = d * 2 * Math.PI;
		const out = lens * Math.sqrt(a);
		camera.translateX(Math.cos(angle) * out).translateY(Math.sin(angle) * out);
		camera.lookAt(focus);
		renderer.setRenderTarget(shot);
		renderer.render(world, camera);
		camera.position.copy(eye);
		camera.quaternion.copy(rotation);

		count++;
		// Each new one counts as much as every one before it.
		adding.opacity = 1 / count;
		quad.material = adding;
		renderer.setRenderTarget(sum);
		renderer.autoClear = false;
		renderer.render(quad, flat);
		renderer.setRenderTarget(null);
		quad.material = showing;
		renderer.render(quad, flat);
		renderer.autoClear = true;
	};
	const gl = renderer.getContext() as WebGL2RenderingContext;
	let fence: WebGLSync | null = null;
	let batch = 1;
	let began = 0;
	let sent = 0;
	/** A new size clears the stage. Until it is drawn again, the page keeps the picture it has. */
	let isBlank = true;
	const step = () => {
		frame = 0;
		if (!still && !canvas.clientWidth) return;
		if (fence) {
			// Drawing only queues work. Without waiting for it, a slow device would queue seconds of it and freeze the page.
			if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
				frame = requestAnimationFrame(step);
				return;
			}
			gl.deleteSync(fence);
			fence = null;
			const took = performance.now() - sent;
			batch = took < 20 ? batch * 2 : took > 40 ? Math.max(1, batch >> 1) : batch;
			if (!isBlank) {
				if (canvas.width !== stage.width || canvas.height !== stage.height) [canvas.width, canvas.height] = [stage.width, stage.height];
				shown.drawImage(stage, 0, 0);
			}
			if (count >= SHOTS || (count >= ENOUGH && performance.now() - began > PATIENCE)) {
				canvas.dataset.done = "";
				finish();
				return;
			}
		}
		sent = performance.now();
		if (count === 0) began = sent;
		for (let left = Math.min(batch, SHOTS - count); left > 0; left--) one();
		isBlank = false;
		fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
		gl.flush();
		frame = requestAnimationFrame(step);
	};
	const restart = () => {
		count = 0;
		delete canvas.dataset.done;
		frame ||= requestAnimationFrame(step);
	};
	controls?.addEventListener("change", restart);

	let isTurned = false;
	controls?.addEventListener("start", () => (isTurned = true));
	const resize = () => {
		if (!still) {
			if (!canvas.clientWidth || !canvas.clientHeight) return;
			renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
			renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
		}
		isBlank = true;
		const { width, height } = stage;
		shot.setSize(width, height);
		sum.setSize(width, height);
		camera.aspect = width / height;
		if (isTurned) camera.updateProjectionMatrix();
		else {
			fit();
			controls?.target.copy(target);
			controls?.update();
		}
		restart();
	};
	resize();
	const observer = new ResizeObserver(resize);
	if (!still) observer.observe(canvas);

	return {
		done,
		close() {
			cancelAnimationFrame(frame);
			observer.disconnect();
			controls?.dispose();
			finish();
			const free = () => {
				// Freeing it waits for what is still queued, and so would the page.
				if (fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) return void setTimeout(free, 100);
				dispose(world);
				for (const thing of [shot, sum, adding, showing, quad.geometry, lamp, sky]) thing.dispose();
				renderer.dispose();
				// A browser keeps only a few 3D views open at once, so it goes now and not when memory runs short.
				renderer.forceContextLoss();
			};
			free();
		},
	};
}
