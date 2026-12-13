// Reads what a slicer will draw, layer by layer, from G-code by Bambu Studio and its relatives.

export const KINDS = ["Outer wall", "Inner wall", "Infill", "Surface", "Support", "Other"] as const;
export type Layer = {
	/** Height of its top over the plate, in mm. */
	z: number;
	/** Four numbers for each line: from x, y, to x, y in mm. */
	lines: Float32Array<ArrayBuffer>;
	/** An index in `KINDS` for each line. */
	kinds: Uint8Array<ArrayBuffer>;
};

const kindOf = (feature: string) => {
	const name = feature.toLowerCase();
	if (name.includes("support")) return 4;
	if (name.includes("outer wall") || name.includes("overhang wall")) return 0;
	if (name.includes("inner wall")) return 1;
	if (name.includes("sparse infill")) return 2;
	if (name.includes("infill") || name.includes("surface") || name.includes("bridge") || name.includes("ironing")) return 3;
	return 5;
};

/** Longest chord of an arc, in mm. */
const CHORD = 0.5;

export function parseGcode(gcode: Uint8Array): Layer[] {
	const layers: Layer[] = [];
	let lines: number[] = [];
	let kinds: number[] = [];
	let isPrinting = false;
	let z = 0;
	let layerZ = 0;
	let [x, y, kind] = [0, 0, 5];
	let [isRelative, isExtrusionRelative, extruded] = [false, true, 0];
	const finish = () => {
		if (lines.length) layers.push({ z: layerZ, lines: new Float32Array(lines), kinds: new Uint8Array(kinds) });
		lines = [];
		kinds = [];
	};
	const draw = (toX: number, toY: number) => {
		lines.push(x, y, toX, toY);
		kinds.push(kind);
		x = toX;
		y = toY;
	};
	const decoder = new TextDecoder();
	let start = 0;
	while (start < gcode.length) {
		let end = gcode.indexOf(10, start);
		if (end < 0) end = gcode.length;
		const line = decoder.decode(gcode.subarray(start, Math.min(end, start + 200))).trimEnd();
		start = end + 1;
		if (line[0] === ";") {
			const [, name, value = ""] = /^; ?(CHANGE_LAYER|LAYER_CHANGE|Z_HEIGHT|Z|FEATURE|TYPE|EXECUTABLE_BLOCK_END)(?::\s*(.*))?$/.exec(line) ?? [];
			if (name === "CHANGE_LAYER" || name === "LAYER_CHANGE") {
				finish();
				isPrinting = true;
			} else if (name === "Z_HEIGHT" || name === "Z") layerZ = Number(value);
			else if (name === "FEATURE" || name === "TYPE") kind = kindOf(value);
			else if (name) isPrinting = false;
			continue;
		}
		const [, code, number] = /^([GM])(\d+)(?=\s|$)/.exec(line) ?? [];
		if (!code) continue;
		const command = code + number;
		if (command === "G90") isRelative = false;
		else if (command === "G91") isRelative = true;
		else if (command === "M82") isExtrusionRelative = false;
		else if (command === "M83") isExtrusionRelative = true;
		if (!/^G(?:0|1|2|3|92)$/.test(command)) continue;
		const word = (letter: string) => {
			const found = new RegExp(`\\s${letter}(-?[\\d.]+)`).exec(line);
			return found ? Number(found[1]) : undefined;
		};
		const e = word("E");
		if (command === "G92") {
			if (e !== undefined) extruded = e;
			continue;
		}
		const move = e === undefined ? 0 : isExtrusionRelative ? e : e - extruded;
		if (e !== undefined) extruded = isExtrusionRelative ? extruded + e : e;
		const at = (now: number, value: number | undefined) => (value === undefined ? now : isRelative ? now + value : value);
		const [toX, toY] = [at(x, word("X")), at(y, word("Y"))];
		z = at(z, word("Z"));
		if (!isPrinting || move <= 0 || kind === 5) {
			[x, y] = [toX, toY];
			continue;
		}
		if (!layerZ) layerZ = z;
		if (command === "G0" || command === "G1") {
			if (toX !== x || toY !== y) draw(toX, toY);
			continue;
		}
		const [centerX, centerY] = [x + (word("I") ?? 0), y + (word("J") ?? 0)];
		const radius = Math.hypot(x - centerX, y - centerY);
		const from = Math.atan2(y - centerY, x - centerX);
		let turn = Math.atan2(toY - centerY, toX - centerX) - from;
		if (command === "G2" && turn >= -1e-9) turn -= 2 * Math.PI;
		if (command === "G3" && turn <= 1e-9) turn += 2 * Math.PI;
		const steps = Math.min(360, Math.max(1, Math.ceil((Math.abs(turn) * radius) / CHORD)));
		for (let step = 1; step < steps; step++) {
			const angle = from + (turn * step) / steps;
			draw(centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle));
		}
		draw(toX, toY);
	}
	finish();
	return layers;
}
