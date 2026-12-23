import worklet from "./capture.worklet.ts?worker&url";
import { splitter } from "./speech-parts.ts";

async function resample(part: Float32Array[], rate: number) {
	const length = part.reduce((sum, frame) => sum + frame.length, 0);
	const buffer = new AudioBuffer({ length, sampleRate: rate, numberOfChannels: 1 });
	let at = 0;
	for (const frame of part) {
		buffer.copyToChannel(frame as Float32Array<ArrayBuffer>, 0, at);
		at += frame.length;
	}
	const audio = new OfflineAudioContext(1, Math.ceil((length / rate) * 16000), 16000);
	const source = audio.createBufferSource();
	source.buffer = buffer;
	source.connect(audio.destination);
	source.start();
	return (await audio.startRendering()).getChannelData(0);
}

/**
 * Hands each part of a recording to `send` while the person talks, so only the last one is left to transcribe when they
 * stop. The caller keeps its own recording for when this fails.
 */
export async function live(audio: AudioContext, stream: MediaStream, send: (samples: Float32Array) => Promise<string | undefined>) {
	await audio.audioWorklet.addModule(worklet);
	const node = new AudioWorkletNode(audio, "capture", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
	const parts = splitter();
	const texts: Promise<string | undefined>[] = [];
	const add = (part: Float32Array[] | undefined) => {
		if (part)
			texts.push(
				resample(part, audio.sampleRate)
					.then(send)
					.catch(() => undefined),
			);
	};
	let samples = 0;
	let started = 0;
	let whole = false;
	let ended = () => {};
	const end = new Promise<void>((resolve) => (ended = resolve));
	node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
		if (!data) return ended();
		samples += data.length;
		if (data.length) add(parts.push(data));
	};
	return {
		start() {
			started = performance.now();
			audio.createMediaStreamSource(stream).connect(node);
		},
		/** Takes in the last samples. Call it before letting go of the microphone. */
		async stop() {
			const seconds = (performance.now() - started) / 1000;
			node.port.postMessage("end");
			await Promise.race([end, new Promise((resolve) => setTimeout(resolve, 300))]);
			// A phone can pause the page's audio, for a call or another app, while the recording goes on.
			whole = samples / audio.sampleRate > seconds - 0.5;
			add(parts.rest());
		},
		/** All of the text, or nothing when a part is missing. */
		async text() {
			const all = await Promise.all(texts);
			if (whole && all.every((text) => text !== undefined)) return all.filter(Boolean).join(" ");
		},
	};
}
