// Cohere Transcribe 2 Nano on this device's graphics chip. The page keeps one worker, so the model loads once.
import * as ort from "onnxruntime-web/webgpu";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { address, CACHE } from "./nano/files.ts";
import { logMel } from "./nano/features.ts";
import { GpuDecoder } from "./nano/gpu_decoder.ts";
import { guardedChunk } from "./nano/guard.ts";
import { installPassMerge, skipClears } from "./nano/pass_merge.ts";
import { Tokenizer } from "./nano/tokenizer.ts";

installPassMerge();
ort.env.wasm.wasmPaths = { wasm: new URL(wasm, location.href).href };
ort.env.wasm.numThreads = 1;

/** Only from this device's storage: the person decides when to download. */
async function file(name: string) {
	const response = await (await caches.open(CACHE)).match(address(name));
	if (!response) throw new Error(`${name} is missing`);
	// Read in place: arrayBuffer() holds the file twice for a moment, and a phone ends a page that holds too much.
	const size = Number(response.headers.get("content-length"));
	if (!size || !response.body) return new Uint8Array(await response.arrayBuffer());
	const data = new Uint8Array(size);
	let at = 0;
	for (const reader = response.body.getReader(); ;) {
		const { done, value } = await reader.read();
		if (done) break;
		data.set(value, at);
		at += value.length;
	}
	if (at !== size) throw new Error(`${name} is incomplete`);
	return data;
}

async function load() {
	const encoder = "encoder-fp16.onnx";
	const [mel, words, meta] = await Promise.all([file("mel_filters.bin"), file("tokenizer.json"), file("decoder.json")]);
	const text = new TextDecoder();
	const tokenizer = new Tokenizer(JSON.parse(text.decode(words)));
	// One large file at a time: a phone ends a page that holds too much.
	const session = await ort.InferenceSession.create(await file(encoder), {
		executionProviders: ["webgpu"],
		logSeverityLevel: 3,
		graphOptimizationLevel: "all",
		preferredOutputLocation: { cross_k: "gpu-buffer", cross_v: "gpu-buffer" },
		externalData: [{ path: `${encoder}.data`, data: await file(`${encoder}.data`) }],
	});
	const device = await ort.env.webgpu.device;
	const decoder = await GpuDecoder.create(device, JSON.parse(text.decode(meta)), (await file("decoder.bin")).buffer, 512);
	const filters = new Float32Array(mel.buffer);
	const prompt = [13764, ...["startofcontext", "startoftranscript", "pnc", "clean"].map((name) => tokenizer.id(`<|${name}|>`))];
	const transcribe = async (audio: Float32Array) => {
		const { data, frames } = logMel(audio, filters);
		const out = await skipClears(() => session.run({ features: new ort.Tensor("float32", data, [1, frames, 128]) }, ["cross_k", "cross_v"]));
		const { cross_k: k, cross_v: v } = out as Record<string, ort.Tensor>;
		try {
			decoder.setCross(k!.gpuBuffer, v!.gpuBuffer, k!.dims[2]!);
			const tokens: number[] = await decoder.decode(prompt, { eos: 3, maxLength: 512 });
			const capped = !decoder.looped && prompt.length + tokens.length >= 511;
			return { text: tokenizer.decode(tokens).trim(), looped: decoder.looped, capped };
		} finally {
			k!.dispose();
			v!.dispose();
		}
	};
	// The first run compiles the shaders, better now than after Done.
	await transcribe(new Float32Array(32000).map((_, i) => Math.sin(i / 20) / 100));
	self.postMessage({ ready: true });
	return transcribe;
}

const model = load();
model.catch(() => self.postMessage({ failed: true }));
let turn: Promise<unknown> = Promise.resolve();
self.onmessage = ({ data: { id, samples } }: MessageEvent<{ id: number; samples: Float32Array }>) => {
	turn = turn.then(async () => {
		try {
			const text = await guardedChunk(await model, samples);
			self.postMessage({ id, text });
		} catch {
			self.postMessage({ failed: true });
		}
	});
};
