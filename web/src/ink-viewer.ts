// A design drawn like the cup on the landing page: flat inks, layer lines and one thick outline.
import {
	BackSide,
	BufferAttribute,
	BufferGeometry,
	Color,
	FrontSide,
	GLSL3,
	HalfFloatType,
	Matrix4,
	Mesh,
	NearestFilter,
	OrthographicCamera,
	PlaneGeometry,
	Scene,
	ShaderMaterial,
	Vector2,
	WebGLRenderer,
	WebGLRenderTarget,
} from "three";
import type { Paint, PlateArea } from "../../src/api.ts";
import { painted } from "../../src/colors.ts";
import { together } from "../../src/plates.ts";
import { stlCorners } from "../../src/project.ts";

/** The drawing's box, as on the landing page, and the plate in it: its middle, and half its diagonals. */
const BOX = { width: 600, height: 520, x: 300, y: 351, across: 272, down: 120 };
/** A drawing is made at one size and shown at any. */
const DRAWN = { width: 1200, height: 1040 };
const TILT = Math.asin(BOX.down / BOX.across);
/** How much of the plate's half side the part may reach, and how high it may stand in the box. */
const REACH = 0.86;
const TALLEST = 262;

const vertex = `
	attribute float inks; flat out int vInks;
	varying vec3 vNormal; varying vec3 vAt; varying float vDepth;
	void main() {
		vInks = int(inks);
		vNormal = normalize(mat3(modelMatrix) * normal);
		vec4 at = modelMatrix * vec4(position, 1.);
		vAt = at.xyz;
		vec4 seen = viewMatrix * at;
		vDepth = -seen.z;
		gl_Position = projectionMatrix * seen;
	}`;
const shape = `
	layout(location = 0) out vec4 ink; layout(location = 1) out vec4 edge;
	varying vec3 vNormal; varying vec3 vAt; varying float vDepth; flat in int vInks;
	uniform vec3 darks[INKS]; uniform vec3 mids[INKS]; uniform vec3 lights[INKS]; uniform float top; uniform float layer; uniform bool cut;
	void main() {
		if (vAt.z > top) discard;
		vec3 dark = darks[vInks]; vec3 mid = mids[vInks]; vec3 light = lights[vInks];
		vec3 n = normalize(vNormal);
		// Seen through the cut, the far walls stand for the layer being printed.
		if (cut) { ink = vec4(light, 1.); edge = vec4(0., 0., 1., vDepth - (top - vAt.z) / ${Math.sin(TILT).toFixed(5)}); return; }
		float sun = dot(n, normalize(vec3(-.75, -.45, .62)));
		vec3 color = mix(dark, mid, smoothstep(-.35, .45, sun));
		color = mix(color, light, n.z > .8 ? .8 : smoothstep(.55, 1., sun) * .45);
		float at = vAt.z / layer;
		float line = 1. - smoothstep(.0, 1.2, abs(fract(at) - .5) / fwidth(at));
		if (abs(n.z) < .8) color = mix(color, dark * .62, line * .75);
		ink = vec4(color, 1.);
		edge = vec4(n, vDepth);
	}`;
const shadow = `
	layout(location = 0) out vec4 ink; layout(location = 1) out vec4 edge;
	varying vec3 vAt; uniform float plate; uniform vec3 color;
	void main() {
		if (abs(vAt.x) > plate || abs(vAt.y) > plate) discard;
		ink = vec4(color, 1.); edge = vec4(0., 0., 0., -1.);
	}`;
const outline = `
	varying vec2 vUv; uniform sampler2D inks; uniform sampler2D edges; uniform vec2 pixel; uniform float thick; uniform vec3 color; uniform float depth;
	bool apart(vec4 a, vec4 b) {
		if (a.w <= 0. && b.w <= 0.) return false;
		if (a.w <= 0. || b.w <= 0.) return true;
		return abs(a.w - b.w) > depth || dot(a.xyz, b.xyz) < .72;
	}
	void main() {
		vec4 ink = texture2D(inks, vUv); vec4 here = texture2D(edges, vUv);
		float far = 0., near = 0.;
		for (int i = 0; i < 16; i++) {
			float a = float(i) * .3927; vec2 way = vec2(cos(a), sin(a)) * pixel;
			vec4 there = texture2D(edges, vUv + way * thick);
			if ((here.w <= 0.) != (there.w <= 0.)) far += 1.;
			if (apart(here, texture2D(edges, vUv + way * thick * .5))) near += 1.;
		}
		float line = clamp(max(far, near) / 3., 0., 1.);
		vec4 drawn = mix(ink, vec4(color, 1.), line);
		gl_FragColor = vec4(drawn.rgb / max(drawn.a, .001), drawn.a);
		#include <colorspace_fragment>
	}`;

type Inks = { dark: string; mid: string; light: string };
const OUTLINE = "#201d20";
/** For a filament nobody knows the color of: a warm gray, and not a color somebody might take for theirs. */
const PAPER: Inks = { dark: "#cfc6b0", mid: "#efe8d6", light: "#fffdf6" };
/** The three inks of a filament. Black is lifted a little, or the outline and the layers would vanish in it. */
function inksOf(color: string | null | undefined): Inks {
	if (!color) return PAPER;
	const mid = new Color(color);
	const { l } = mid.getHSL({ h: 0, s: 0, l: 0 });
	if (l < 0.24) mid.lerp(new Color("#ffffff"), (0.24 - l) * 0.35);
	const toward = (other: string, by: number) => `#${mid.clone().lerp(new Color(other), by).getHexString()}`;
	return { dark: toward(OUTLINE, 0.42), mid: `#${mid.getHexString()}`, light: toward("#ffffff", 0.45) };
}

/** The model to draw. `plates` are those of a whole design with several, shown close together. */
export type Shape = { stl: Uint8Array<ArrayBuffer>; plates: PlateArea[]; color: string | null; paint?: Paint[] };
/** The part up to a share of its height, from 0 to 1, turned by an angle. */
export type View = { printed: number; turn: number };

export function createInkViewer({ stl, plates, color, paint: own }: Shape): { draw(view: View): ImageBitmap; close(): void } {
	const close = together(
		stl,
		plates.map(({ area }) => area),
	);
	const canvas = new OffscreenCanvas(DRAWN.width, DRAWN.height);
	const renderer = new WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: false });
	renderer.setSize(DRAWN.width, DRAWN.height, false);
	const whole = stlCorners(close.stl);
	const { corners: cut, colors } = painted(whole, own ?? [{ triangles: whole.length / 9 }], color ?? "");
	const used = [...new Set(colors)];
	const inks = used.map(inksOf);
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(cut, 3));
	const numbers = new Map(used.map((color, i) => [color, i]));
	geometry.setAttribute(
		"inks",
		new BufferAttribute(
			Float32Array.from({ length: cut.length / 3 }, (_, corner) => numbers.get(colors[Math.floor(corner / 3)]!)!),
			1,
		),
	);
	geometry.computeVertexNormals();
	geometry.computeBoundingBox();
	const { min, max } = geometry.boundingBox!;
	geometry.translate(-(min.x + max.x) / 2, -(min.y + max.y) / 2, -min.z);
	const corners = geometry.getAttribute("position").array;
	let round = 0;
	for (let n = 0; n < corners.length; n += 3) round = Math.max(round, Math.hypot(corners[n]!, corners[n + 1]!));
	const height = max.z - min.z;
	// In the drawing's units: the plate's half side is its half diagonal over √2.
	const plate = BOX.across / Math.SQRT2;
	const scale = Math.min((plate * REACH) / round, TALLEST / (height * Math.cos(TILT) + round * Math.sin(TILT)));
	const high = height * scale;

	const camera = new OrthographicCamera(-BOX.x, BOX.width - BOX.x, BOX.y, BOX.y - BOX.height, 1, 4000);
	camera.up.set(0, 0, 1);
	camera.position.set(-Math.cos(TILT) * Math.SQRT1_2, -Math.cos(TILT) * Math.SQRT1_2, Math.sin(TILT)).multiplyScalar(1500);
	camera.lookAt(0, 0, 0);

	const paint = (color: string) => ({ value: new Color(color) });
	const material = (fragmentShader: string, side: typeof FrontSide | typeof BackSide, uniforms: ShaderMaterial["uniforms"]) =>
		new ShaderMaterial({ glslVersion: GLSL3, defines: { INKS: inks.length }, vertexShader: vertex, fragmentShader, side, uniforms });
	const top = { value: 0 };
	const inked = (cut: boolean) => ({
		darks: { value: inks.map(({ dark }) => new Color(dark)) },
		mids: { value: inks.map(({ mid }) => new Color(mid)) },
		lights: { value: inks.map(({ light }) => new Color(light)) },
		top,
		layer: { value: Math.max(5, high / 34) },
		cut: { value: cut },
	});
	const front = material(shape, FrontSide, inked(false));
	const back = material(shape, BackSide, inked(true));
	const dark = material(shadow, FrontSide, { plate: { value: plate }, color: paint(OUTLINE) });
	dark.depthWrite = false;
	const part = [new Mesh(geometry, front), new Mesh(geometry, back)];
	const cast = new Mesh(geometry, dark);
	cast.renderOrder = -1;
	const scene = new Scene().add(...part, cast);
	for (const mesh of [...part, cast]) mesh.matrixAutoUpdate = false;

	const target = new WebGLRenderTarget(DRAWN.width, DRAWN.height, { count: 2, type: HalfFloatType, minFilter: NearestFilter, magFilter: NearestFilter });
	const quad = new Mesh(
		new PlaneGeometry(2, 2),
		new ShaderMaterial({
			vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
			fragmentShader: outline,
			uniforms: {
				inks: { value: target.textures[0] },
				edges: { value: target.textures[1] },
				pixel: { value: new Vector2(1 / DRAWN.width, 1 / DRAWN.height) },
				thick: { value: (DRAWN.width / BOX.width) * 3.4 },
				depth: { value: Math.max(6, high / 14) },
				color: paint(OUTLINE),
			},
			transparent: true,
		}),
	);
	const page = new Scene().add(quad);

	const place = new Matrix4();
	return {
		draw({ printed, turn }) {
			top.value = printed >= 1 ? high + 1 : high * printed;
			place.makeRotationZ(turn).multiply(new Matrix4().makeScale(scale, scale, scale));
			for (const mesh of part) mesh.matrix.copy(place);
			// Laid flat on the plate, away from the light. As long as what is printed is tall.
			cast.matrix.set(1, 0, 0.95 * printed, 0, 0, 1, 0.35 * printed, 0, 0, 0, 0, 0.1, 0, 0, 0, 1).multiply(place);
			renderer.setRenderTarget(target);
			renderer.setClearColor(0, 0);
			renderer.clear();
			renderer.render(scene, camera);
			renderer.setRenderTarget(null);
			renderer.clear();
			renderer.render(page, camera);
			// Reading a pixel waits until the picture is really drawn. Otherwise a drag on a slow graphics chip piles up pictures, and they hold up the page.
			const gl = renderer.getContext();
			gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
			return canvas.transferToImageBitmap();
		},
		close() {
			for (const thing of [geometry, front, back, dark, target, quad.geometry, quad.material]) thing.dispose();
			renderer.dispose();
			renderer.forceContextLoss();
		},
	};
}
