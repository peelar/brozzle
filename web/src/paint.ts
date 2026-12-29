// The colors of a design on its triangles, for every 3D view.
import { BufferAttribute, BufferGeometry, Color } from "three";
import type { Paint } from "../../src/api.ts";
import { painted } from "../../src/colors.ts";

/** For a material with `vertexColors`. `rest` is the color of what has none. */
export function paintedGeometry(corners: Float32Array, paint: readonly Paint[], rest: string): BufferGeometry {
	const { corners: cut, colors } = painted(corners, paint, rest);
	const values = new Float32Array(cut.length);
	const known = new Map([...new Set(colors)].map((color) => [color, new Color(color).toArray()]));
	for (const [triangle, color] of colors.entries()) for (let n = 0; n < 3; n++) values.set(known.get(color)!, triangle * 9 + n * 3);
	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(cut, 3));
	geometry.setAttribute("color", new BufferAttribute(values, 3));
	geometry.computeVertexNormals();
	return geometry;
}
