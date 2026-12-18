import { configureWasm, initWhisper } from "@fugood/node-whisper-wasm";

// One worker per recording. It loads the model as soon as it starts, while the person is still speaking.
// Terminating it cancels inference and frees the WASM heap.
configureWasm({ worker: false, threads: false });

const model = initWhisper({
	filePath: new URL("/engines/speech/base-q5_1.bin", location.href).href,
	useGpu: false,
	cacheModel: true,
});
model.then(
	() => self.postMessage({ ready: true }),
	() => self.postMessage({ error: true }),
);

self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
	try {
		const { result } = await (await model).transcribeData(data, { language: "auto", audioCtx: "auto", maxThreads: 1 }).promise;
		self.postMessage({ text: result.trim() });
	} catch {
		self.postMessage({ error: true });
	}
};
