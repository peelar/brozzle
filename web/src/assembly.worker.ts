import { checkAssembly } from "../../src/assembly.ts";
import type { PurchasedPart } from "../../src/api.ts";

self.onmessage = ({ data }: MessageEvent<{ stl: Uint8Array; parts: PurchasedPart[] }>) => {
	postMessage(checkAssembly(data.stl, data.parts));
};
