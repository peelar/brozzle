import { parentPort, workerData } from "node:worker_threads";
import { analyse } from "./remix-geometry.ts";
import { Refused } from "./portable.ts";

// Indexing a large STL must not block printer status updates in the workspace.
try {
	const { stl, scale }: { stl: Uint8Array; scale?: number } = workerData;
	const result = analyse(stl, scale);
	parentPort!.postMessage(result);
} catch (error) {
	if (!(error instanceof Refused)) throw error;
	parentPort!.postMessage({ error: error.message });
}
