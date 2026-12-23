import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { live } from "./live-dictation.ts";
import { nano } from "./nano.ts";

/** Asks the studio to load its model while the person speaks. Says whether it takes recordings. */
async function studioReady(signal: AbortSignal) {
	const response = await fetch("/api/dictation/prepare", { method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: "error" });
	return response.ok;
}

async function studioTranscript(samples: Float32Array, signal: AbortSignal) {
	// 16-bit samples are half the upload of floats and all a microphone gives.
	const pcm = Int16Array.from(samples, (sample) => Math.max(-32768, Math.min(32767, Math.round(sample * 32768))));
	const response = await fetch("/api/dictation", {
		method: "POST",
		headers: { "content-type": "audio/l16;rate=16000" },
		body: pcm,
		signal: AbortSignal.any([signal, AbortSignal.timeout(125000)]),
		redirect: "error",
	});
	if (!response.ok) return;
	const { text } = await response.json();
	return typeof text === "string" ? text.trim() : undefined;
}

/** Tries once more, as a lost graphics device takes the first answer with it. Nothing when this device has no model or can't run it. */
async function onDevice(samples: Float32Array) {
	for (let attempt = 0; attempt < 2; attempt++) {
		const text = await (await nano())?.transcribe(samples);
		if (text !== undefined) return text;
	}
}

/** Whisper in this browser, which starts loading its model when it is created. */
function whisper(signal: AbortSignal) {
	const worker = new Worker(new URL("./speech.worker.ts", import.meta.url), { type: "module" });
	signal.addEventListener("abort", () => worker.terminate());
	const local = { worker, ready: false, failed: false, listen: (_data: { ready?: true; error?: true; text?: string }) => {} };
	worker.onmessage = ({ data }) => {
		if (data.ready) local.ready = true;
		if (data.error) local.failed = true;
		local.listen(data);
	};
	worker.onerror = () => {
		local.failed = true;
		local.listen({ error: true });
	};
	return local;
}

declare global {
	interface Window {
		brozzleSpeech?: {
			transcribe(pcm: ArrayBuffer): Promise<string | null>;
			cancel(): void;
			/** Loads the model while the person speaks, and says whether there is one. Older Mac apps say nothing or don't have it. */
			prepare?(): Promise<boolean> | void;
		};
	}
}

/** Where a recording is transcribed, and on this device whether Whisper is still loading. */
export type Voice = { phase: "requesting" | "recording" | "transcribing"; seconds: number; where?: "studio" | "device"; loading?: boolean };
type Update = { voice: Voice | null; text?: string; error?: string };

// Read the microphone without routing it to the speakers. Each bar is 40 ms of input.
function waveform(node: HTMLElement, audio: AudioContext, stream: MediaStream) {
	const analyser = audio.createAnalyser();
	analyser.fftSize = 2048;
	audio.createMediaStreamSource(stream).connect(analyser);
	const samples = new Float32Array(analyser.fftSize);
	const levels: number[] = [];
	return setInterval(() => {
		const canvas = node.querySelector("canvas");
		const ctx = canvas?.getContext("2d");
		if (!canvas || !ctx || !canvas.clientWidth) return;
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		const ratio = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
		}
		analyser.getFloatTimeDomainData(samples);
		let energy = 0;
		for (const value of samples) energy += value * value;
		const rms = Math.sqrt(energy / samples.length);
		levels.push(Math.min(1, Math.sqrt(rms * 5)));
		const bars = Math.floor(width / 5);
		if (levels.length > bars) levels.splice(0, levels.length - bars);
		ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
		ctx.clearRect(0, 0, width, height);
		ctx.strokeStyle = getComputedStyle(canvas).color;
		ctx.lineWidth = 3;
		ctx.lineCap = "round";
		for (let i = 0; i < bars; i++) {
			const x = 2.5 + i * 5;
			const amplitude = (levels[i] ?? 0) * (height / 2 - 2);
			ctx.globalAlpha = i < levels.length ? 1 : 0.22;
			ctx.beginPath();
			ctx.moveTo(x, height / 2 - amplitude);
			ctx.lineTo(x, height / 2 + amplitude + 0.1);
			ctx.stroke();
		}
	}, 40);
}

// A recording belongs to one mounted composer. Leaving it discards audio, including a late permission grant.
function capture(node: HTMLElement, emit: (update: Update) => void) {
	const controller = new AbortController();
	const { signal } = controller;
	let recorder: MediaRecorder | undefined;
	let stream: MediaStream | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let audio: AudioContext | undefined;
	let meter: ReturnType<typeof setInterval> | undefined;
	const release = () => {
		clearInterval(meter);
		void audio?.close().catch(() => {});
		audio = undefined;
		clearInterval(timer);
		stream?.getTracks().forEach((track) => track.stop());
	};
	const end = (update: Update) => {
		if (signal.aborted) return;
		controller.abort();
		release();
		emit(update);
	};
	const fail = (error: string) => end({ voice: null, error });
	/** Has the recording transcribed in parts while it goes on. Missing where the page can't. */
	let parts: Awaited<ReturnType<typeof live>> | undefined;
	let finishing = false;
	const finish = async () => {
		if (recorder?.state !== "recording" || signal.aborted || finishing) return;
		finishing = true;
		await parts?.stop();
		if (signal.aborted) return;
		if (recorder.state === "recording") recorder.stop();
		release();
		emit({ voice: { phase: "transcribing", seconds: 0 } });
	};
	const native = window.brozzleSpeech;
	/** Whether the Mac app has its model, so it can take parts. Without one it would ask to download it in the middle of a recording. */
	let nativeReady: Promise<boolean | void> | undefined;
	let turn: Promise<unknown> = Promise.resolve();
	/** The Mac app refuses a second recording while it transcribes one, so each part waits for the last. */
	const onMac = (samples: Float32Array) => {
		const text = turn.then(async () => {
			if (!(await nativeReady) || signal.aborted) return;
			return (await native?.transcribe(samples.slice().buffer)) ?? undefined;
		});
		turn = text.catch(() => {});
		return text;
	};
	if (native) signal.addEventListener("abort", () => native.cancel());
	/** Asked once, and only when this device doesn't transcribe itself. */
	let asked: Promise<boolean> | undefined;
	const studio = () => (asked ??= studioReady(signal).catch(() => false));
	let local: ReturnType<typeof whisper> | undefined;
	// When recording starts, so whatever transcribes loads its model while the person speaks.
	const prepare = async () => {
		if (native) return;
		if (await (await nano())?.ready) return;
		if (signal.aborted || (await studio()) || signal.aborted) return;
		local ??= whisper(signal);
	};
	const transcribe = async (clip: Blob) => {
		if (signal.aborted) return;
		if (!clip.size) return fail("No recording captured. Check the microphone and try again.");
		try {
			const phone = native ? undefined : await nano();
			if (parts && (native ? await nativeReady : phone || (await studio()))) {
				if (signal.aborted) return;
				const show = (where: "studio" | "device", loading = false) => {
					if (!signal.aborted) emit({ voice: { phase: "transcribing", seconds: 0, where, loading } });
				};
				if (!native) show(phone ? "device" : "studio", phone && !phone.loaded);
				if (phone && !phone.loaded) void phone.ready.then(async (ready) => (ready ? show("device") : (await studio()) && show("studio")));
				const text = await parts.text();
				if (signal.aborted) return;
				if (text) return end({ voice: null, text });
				// This device heard all of it and found no words. The studio isn't sent the audio to check.
				if ((native || phone) && text === "") return fail("Didn’t catch that. Try again, closer to the microphone.");
			}
			const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await clip.arrayBuffer());
			if (signal.aborted) return;
			const samples = decoded.getChannelData(0).slice();
			if (!samples.some((sample) => Math.abs(sample) > 0.003)) return fail("Didn’t hear a thing. Check your microphone.");
			if (native) {
				const text = await native.transcribe(samples.buffer).catch(() => null);
				if (signal.aborted) return;
				if (text) return end({ voice: null, text });
			} else if (await studio()) {
				if (signal.aborted) return;
				emit({ voice: { phase: "transcribing", seconds: 0, where: "studio" } });
				const text = await studioTranscript(samples, signal).catch(() => undefined);
				if (signal.aborted) return;
				if (text) return end({ voice: null, text });
			}
			const device = (local ??= whisper(signal));
			const timeout = setTimeout(() => fail("Local dictation timed out. Try a shorter recording."), 180000);
			signal.addEventListener("abort", () => clearTimeout(timeout));
			const show = () => emit({ voice: { phase: "transcribing", seconds: 0, where: "device", loading: !device.ready } });
			const failed = () =>
				fail(
					device.ready
						? "This device couldn’t transcribe that clip. Try a shorter recording."
						: "Couldn’t load local dictation. Check your connection and the studio’s speech engine.",
				);
			if (device.failed) return failed();
			device.listen = (data) => {
				if (signal.aborted) return;
				if (data.error) failed();
				else if (data.ready) show();
				else if (!data.text) fail("Didn’t catch that. Try again, closer to the microphone.");
				else end({ voice: null, text: data.text });
			};
			show();
			device.worker.postMessage(samples, [samples.buffer]);
		} catch {
			fail("This browser couldn’t read the recording for local dictation.");
		}
	};
	const start = async () => {
		if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
			return fail("Dictation needs a microphone and a browser with recording support over HTTPS or localhost.");
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (signal.aborted) return release();
			const chunks: Blob[] = [];
			const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
			if (!type) return fail("This browser can’t record a supported audio format.");
			const capture = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64000 });
			recorder = capture;
			capture.ondataavailable = (event) => chunks.push(event.data);
			capture.onerror = () => fail("Recording failed. Check your microphone.");
			capture.onstop = () => {
				release();
				if (!signal.aborted) void transcribe(new Blob(chunks, { type: capture.mimeType || type }));
			};
			try {
				audio = new AudioContext();
				void audio.resume().catch(() => {});
				// Loaded before the recording starts, so its first words aren't missing.
				const send = native
					? onMac
					: async (samples: Float32Array) => (await onDevice(samples)) ?? ((await studio()) ? studioTranscript(samples, signal) : undefined);
				parts = await Promise.race([live(audio, stream, send).catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, 1500))]);
			} catch {
				// The whole recording is still transcribed when it ends.
			}
			if (signal.aborted) return release();
			capture.start();
			nativeReady = Promise.resolve(native?.prepare?.()).catch(() => false);
			void prepare();
			parts?.start();
			try {
				if (!audio) throw new Error("No Web Audio");
				meter = waveform(node, audio, stream);
			} catch {
				// MediaRecorder can still work when Web Audio is unavailable.
				node.classList.add("no-waveform");
			}
			const started = Date.now();
			emit({ voice: { phase: "recording", seconds: 0 } });
			timer = setInterval(() => {
				const seconds = Math.floor((Date.now() - started) / 1000);
				if (seconds >= 120) void finish();
				else emit({ voice: { phase: "recording", seconds } });
			}, 1000);
		} catch (error) {
			fail(error instanceof DOMException && error.name === "NotAllowedError" ? "Allow microphone access to dictate." : "Couldn’t open the microphone.");
		}
	};
	node.addEventListener(
		"click",
		(event) => {
			if ((event.target as Element).closest(".finish-dictation")) void finish();
		},
		{ signal },
	);
	window.addEventListener("pagehide", () => end({ voice: null }), { signal });
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape") end({ voice: null });
		},
		{ signal },
	);
	void start();
	return () => {
		controller.abort();
		if (recorder?.state === "recording") recorder.stop();
		release();
	};
}

export const Dictate = Mount.makeStream("Dictate", {}, (node: HTMLElement) =>
	Stream.callback<Update>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => capture(node, (update) => Queue.offerUnsafe(queue, update))),
			(stop) => Effect.sync(stop),
		),
	),
);
