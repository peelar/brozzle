import type { Verification } from "../../../src/api.ts";
import { configOf, verifySlice } from "../../../src/check-slice.ts";
import { PROFILES } from "../../../src/project.ts";

type Input = { gcode: Uint8Array<ArrayBuffer>; stl: Uint8Array; profile: string; verification: Verification };
self.onmessage = ({ data }: MessageEvent<Input>) => {
	try {
		const { gcode, stl, profile, verification } = data;
		const supports = !!verification.targets?.support_free && new TextDecoder().decode(gcode).includes("\n; FEATURE: Support");
		const { failed } = verifySlice(gcode, stl, PROFILES[profile]!, verification, configOf(gcode), supports);
		self.postMessage({ gcode, warnings: failed.map(({ detail }) => detail) }, { transfer: [gcode.buffer] });
	} catch (error) {
		self.postMessage({ error: (error as Error).message });
	}
};
