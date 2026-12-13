// Reading a long print takes seconds on a phone, so it happens here.
import { parseGcode } from "./gcode.ts";

self.onmessage = async ({ data }: MessageEvent<string | Uint8Array<ArrayBuffer>>) => {
	try {
		let gcode = data;
		if (typeof gcode === "string") {
			const response = await fetch(gcode);
			if (!response.ok) throw new Error(`The G-code couldn't be loaded (${response.status}).`);
			gcode = new Uint8Array(await response.arrayBuffer());
		}
		const layers = parseGcode(gcode);
		self.postMessage({ layers }, { transfer: layers.flatMap(({ lines, kinds }) => [lines.buffer, kinds.buffer]) });
	} catch (error) {
		self.postMessage({ error: (error as Error).message });
	}
};
