import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

export type Voice = { phase: "requesting" | "recording" | "transcribing"; seconds: number };
type Update = { voice: Voice | null; text?: string; error?: string };

// A recording belongs to one mounted composer. Leaving it discards audio, including a late permission grant.
function capture(node: HTMLElement, emit: (update: Update) => void) {
	const controller = new AbortController();
	const { signal } = controller;
	let recorder: MediaRecorder | undefined;
	let stream: MediaStream | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	const release = () => {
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
	const finish = () => {
		if (recorder?.state !== "recording" || signal.aborted) return;
		recorder.stop();
		release();
		emit({ voice: { phase: "transcribing", seconds: 0 } });
	};
	const upload = async (clip: Blob) => {
		if (signal.aborted) return;
		if (!clip.size) return fail("No recording captured. Check the microphone and try again.");
		try {
			const response = await fetch("/api/dictation", { method: "POST", body: clip, signal });
			const result = await response.json();
			if (!response.ok || !result.text) return fail(result.error || "Couldn’t transcribe that recording.");
			end({ voice: null, text: result.text });
		} catch {
			fail("Dictation didn’t reach the studio. Check your connection.");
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
				if (!signal.aborted) void upload(new Blob(chunks, { type: capture.mimeType || type }));
			};
			capture.start();
			const started = Date.now();
			emit({ voice: { phase: "recording", seconds: 0 } });
			timer = setInterval(() => {
				const seconds = Math.floor((Date.now() - started) / 1000);
				if (seconds >= 120) finish();
				else emit({ voice: { phase: "recording", seconds } });
			}, 1000);
		} catch (error) {
			fail(
				error instanceof DOMException && error.name === "NotAllowedError" ? "Allow microphone access to dictate." : "Couldn’t open the microphone.",
			);
		}
	};
	node.addEventListener(
		"click",
		(event) => {
			if ((event.target as Element).closest(".finish-dictation")) finish();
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
