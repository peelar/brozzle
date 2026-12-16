import { configureWasm, initWhisper } from "@fugood/node-whisper-wasm";

// One worker per recording. Terminating it cancels inference and frees the WASM heap.
configureWasm({ worker: false, threads: false });

self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
	try {
		const model = await initWhisper({
			filePath: new URL("/engines/speech/base-q5_1.bin", location.href).href,
			useGpu: false,
			cacheModel: true,
		});
		self.postMessage({ ready: true });
		const { result } = await model.transcribeData(data, { language: "auto", audioCtx: "auto", maxThreads: 1 }).promise;
		self.postMessage({ text: result.trim() });
	} catch {
		self.postMessage({ error: true });
	}
};
