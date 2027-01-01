// Reads what a slicer will draw, layer by layer, from G-code by Bambu Studio and its relatives.

export const KINDS = ["Outer wall", "Inner wall", "Infill", "Surface", "Support", "Other"] as const;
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

const decoder = new TextDecoder();
const isSpace = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13);

/** The number written in these bytes, as `Number` reads it. A long print has millions, and making a string of each takes most of the time. */
function numberAt(gcode: Uint8Array, start: number, end: number) {
	const isNegative = gcode[start] === 45;
	let [digits, count, scale] = [0, 0, 0];
	for (let at = isNegative ? start + 1 : start; at < end; at++) {
		const byte = gcode[at]!;
		if (byte === 46 && !scale) scale = 1;
		else if (byte === 46) return Number.NaN;
		else {
			digits = digits * 10 + byte - 48;
			scale *= 10;
			count++;
		}
	}
	// Up to 15 digits, both sides of the division are exact, so its result is the closest number there is.
	if (!count || count > 15) return Number(decoder.decode(gcode.subarray(start, end)));
	const value = digits / (scale || 1);
	return isNegative ? -value : value;
}

/** A command's characters in one number, which compares faster than a string. Four are enough to tell the ones read here from longer ones. */
const packed = (name: string) => new TextEncoder().encode(name).reduce((number, byte) => (number << 8) | byte, 0);
const [G0, G1, G2, G3, G90, G91, G92, M82, M83] = ["G0", "G1", "G2", "G3", "G90", "G91", "G92", "M82", "M83"].map(packed);

const WORDS = "XYZEIJ";
/** Where in `WORDS` each byte is, or -1. */
const SLOTS = Int8Array.from({ length: 256 }, (_, byte) => WORDS.indexOf(String.fromCharCode(byte)));
const [X, Y, Z, E, I, J] = [0, 1, 2, 3, 4, 5] as const;

/** Puts the first number after each letter of `WORDS` in `words`, in one pass, as most of a print is these lines. Returns a bit for each one found. */
function readWords(gcode: Uint8Array, start: number, end: number, words: Float64Array) {
	let found = 0;
	for (let at = start; at < end; at++) {
		if (!isSpace(gcode[at]!)) continue;
		const word = at + 1 < end ? SLOTS[gcode[at + 1]!]! : -1;
		if (word < 0 || found & (1 << word)) continue;
		const digits = gcode[at + 2] === 45 ? at + 3 : at + 2;
		let stop = digits;
		while (stop < end && ((gcode[stop]! >= 48 && gcode[stop]! <= 57) || gcode[stop] === 46)) stop++;
		if (stop === digits) continue;
		words[word] = numberAt(gcode, at + 2, stop);
		found |= 1 << word;
		at = stop - 1;
	}
	return found;
}

/** The plate preview and the checks on the studio's slice read the same arcs, travels and extrusion modes.
 * Stream one layer at a time so verifying a large print never builds a second copy of the toolpaths. */
export function walkGcode(
	gcode: Uint8Array,
	stroke: (
		x: number,
		y: number,
		toX: number,
		toY: number,
		kind: number,
		z: number,
		width: number,
		feature: string,
		thickness: number,
		sequence: number,
	) => void,
	finish: (z: number) => void,
) {
	let width = 0;
	let thickness = 0;
	let sequence = 0;
	let feature = "";
	let isPrinting = false;
	let z = 0;
	let layerZ = 0;
	let [x, y, kind] = [0, 0, 5];
	let [isRelative, isExtrusionRelative, extruded] = [false, true, 0];
	const draw = (toX: number, toY: number) => {
		stroke(x, y, toX, toY, kind, layerZ, width, feature, thickness, ++sequence);
		x = toX;
		y = toY;
	};
	const words = new Float64Array(WORDS.length);
	let next = 0;
	while (next < gcode.length) {
		const start = next;
		const newline = gcode.indexOf(10, start);
		next = newline < 0 ? gcode.length : newline + 1;
		const end = Math.min(newline < 0 ? next : newline, start + 200);
		if (gcode[start] === 59) {
			const line = decoder.decode(gcode.subarray(start, end)).trimEnd();
			const [, name, value = ""] =
				/^; ?(CHANGE_LAYER|LAYER_CHANGE|Z_HEIGHT|Z|LINE_WIDTH|LAYER_HEIGHT|FEATURE|TYPE|EXECUTABLE_BLOCK_END)(?::\s*(.*))?$/.exec(line) ?? [];
			if (name === "CHANGE_LAYER" || name === "LAYER_CHANGE") {
				if (isPrinting) finish(layerZ);
				isPrinting = true;
			} else if (name === "Z_HEIGHT" || name === "Z") layerZ = Number(value);
			else if (name === "LINE_WIDTH") width = Number(value);
			else if (name === "LAYER_HEIGHT") thickness = Number(value);
			else if (name === "FEATURE" || name === "TYPE") {
				feature = value;
				kind = kindOf(value);
			} else if (name) isPrinting = false;
			continue;
		}
		let command = 0;
		for (let at = start; at < end && at < start + 4 && !isSpace(gcode[at]!); at++) command = (command << 8) | gcode[at]!;
		if (command === G90) isRelative = false;
		else if (command === G91) isRelative = true;
		else if (command === M82) isExtrusionRelative = false;
		else if (command === M83) isExtrusionRelative = true;
		if (command !== G0 && command !== G1 && command !== G2 && command !== G3 && command !== G92) continue;
		const found = readWords(gcode, start, end, words);
		const has = (word: number) => (found & (1 << word)) !== 0;
		const e = words[E]!;
		if (command === G92) {
			if (has(E)) extruded = e;
			continue;
		}
		const move = !has(E) ? 0 : isExtrusionRelative ? e : e - extruded;
		if (has(E)) extruded = isExtrusionRelative ? extruded + e : e;
		const at = (now: number, word: number) => (!has(word) ? now : isRelative ? now + words[word]! : words[word]!);
		const toX = at(x, X);
		const toY = at(y, Y);
		z = at(z, Z);
		if (!isPrinting || move <= 0) {
			// A retraction or a travel breaks a continuous wall, even when it returns to the same point.
			if (move < 0 || has(X) || has(Y) || has(Z)) sequence++;
			x = toX;
			y = toY;
			continue;
		}
		if (!layerZ) layerZ = z;
		if (command === G0 || command === G1) {
			if (toX !== x || toY !== y) draw(toX, toY);
			continue;
		}
		const [centerX, centerY] = [x + (has(I) ? words[I]! : 0), y + (has(J) ? words[J]! : 0)];
		const radius = Math.hypot(x - centerX, y - centerY);
		const from = Math.atan2(y - centerY, x - centerX);
		let turn = Math.atan2(toY - centerY, toX - centerX) - from;
		if (command === G2 && turn >= -1e-9) turn -= 2 * Math.PI;
		if (command === G3 && turn <= 1e-9) turn += 2 * Math.PI;
		const steps = Math.min(360, Math.max(1, Math.ceil(Math.abs(turn) / 0.1), Math.ceil((Math.abs(turn) * radius) / CHORD)));
		for (let step = 1; step < steps; step++) {
			const angle = from + (turn * step) / steps;
			draw(centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle));
		}
		draw(toX, toY);
	}
	finish(layerZ);
}
