import { walkGcode } from "../../../src/gcode.ts";
export { KINDS } from "../../../src/gcode.ts";

export type Layer = {
	/** Height of its top over the plate, in mm. */
	z: number;
	/** Four numbers for each line: from x, y, to x, y in mm. */
	lines: Float32Array<ArrayBuffer>;
	/** An index in `KINDS` for each line. */
	kinds: Uint8Array<ArrayBuffer>;
};

export function parseGcode(gcode: Uint8Array): Layer[] {
	const layers: Layer[] = [];
	let lines = new Float32Array(1 << 16);
	let kinds = new Uint8Array(1 << 14);
	let count = 0;
	const finish = (layerZ: number) => {
		if (count) layers.push({ z: layerZ, lines: lines.slice(0, count * 4), kinds: kinds.slice(0, count) });
		count = 0;
	};
	const draw = (x: number, y: number, toX: number, toY: number, kind: number) => {
		if (kind === 5) return;
		if (count === kinds.length) {
			const [fullLines, fullKinds] = [lines, kinds];
			lines = new Float32Array(fullLines.length * 2);
			lines.set(fullLines);
			kinds = new Uint8Array(fullKinds.length * 2);
			kinds.set(fullKinds);
		}
		lines[count * 4] = x;
		lines[count * 4 + 1] = y;
		lines[count * 4 + 2] = toX;
		lines[count * 4 + 3] = toY;
		kinds[count++] = kind;
	};
	walkGcode(gcode, draw, finish);
	return layers;
}
