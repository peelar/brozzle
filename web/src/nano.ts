// Cohere Transcribe 2 Nano on this device. A person downloads it once; it then transcribes before the studio is asked.
import { Effect } from "effect";
import { Mount } from "effect/ui";
import { address, CACHE, FILES } from "./nano/files.ts";

type Nano = { ready: Promise<boolean>; loaded: boolean; transcribe(samples: Float32Array): Promise<string | undefined> };
let current: Nano | undefined;
/** The model couldn't load since this page opened. The studio takes over until the page is opened again. */
let unable = false;
/** Set while the model loads. Still there when the page opens: the phone closed the page for using too much memory. */
const LOADING = "brozzle-speech-loading";

/** Whether this device can run the model. The Mac app has a better one of its own. */
export async function canRun(): Promise<boolean> {
	if (window.brozzleSpeech || !navigator.gpu || !("caches" in window)) return false;
	const adapter = await navigator.gpu.requestAdapter().catch(() => null);
	return !!adapter?.features.has("shader-f16");
}

export async function isKept(): Promise<boolean> {
	if (!("caches" in window) || !(await caches.has(CACHE))) return false;
	const cache = await caches.open(CACHE);
	const found = await Promise.all(Object.keys(FILES).map((name) => cache.match(address(name))));
	return found.every(Boolean);
}

/** Fetches what is missing, so a download that was cut off goes on with the file it was at. */
export async function download(signal: AbortSignal, progress: (share: number) => void): Promise<void> {
	// Without this, iOS may clear the files when space runs low. It grants it to apps on the Home Screen.
	await navigator.storage?.persist?.().catch(() => false);
	const cache = await caches.open(CACHE);
	const total = Object.values(FILES).reduce((sum, size) => sum + size);
	let done = 0;
	for (const [name, size] of Object.entries(FILES)) {
		const before = done;
		if (!(await cache.match(address(name)))) {
			let response = await fetch(address(name), { signal });
			// The studio is still getting the file itself.
			while (response.status === 202) {
				await new Promise((resolve) => setTimeout(resolve, 1000));
				response = await fetch(address(name), { signal });
			}
			if (response.status !== 200 || !response.body) throw new Error("The studio couldn’t get the speech model. Check its internet connection and free space.");
			const counted = response.body.pipeThrough(
				new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
					transform(chunk, out) {
						done += chunk.length;
						progress(done / total);
						out.enqueue(chunk);
					},
				}),
			);
			await cache.put(address(name), new Response(counted, { headers: { "content-length": String(size) } }));
			if (done - before !== size) {
				await cache.delete(address(name));
				throw new Error("The download was cut off. Try again.");
			}
		}
		done = before + size;
		progress(done / total);
	}
	localStorage.removeItem(LOADING);
	unable = false;
}

export async function remove(): Promise<void> {
	stopCurrent?.();
	await caches.delete(CACHE);
	localStorage.removeItem(LOADING);
}

/** The model, loading or loaded. Nothing when it isn't on this device or couldn't load, so the studio transcribes. */
export async function nano(): Promise<Nano | undefined> {
	if (current) return current;
	if (unable || localStorage.getItem(LOADING) || !(await isKept().catch(() => false)) || !(await canRun())) return;
	return (current ??= start());
}

/** Whether the model is here but couldn't load, or took the page down with it. */
export const hasFailed = () => unable || (!current && !!localStorage.getItem(LOADING));

export async function retry(): Promise<boolean> {
	unable = false;
	localStorage.removeItem(LOADING);
	return (await (await nano())?.ready) ?? false;
}

/** Loads the model with the message box, and again when the app comes back, so it is ready before the microphone is pressed. */
export const WarmSpeech = Mount.make("WarmSpeech", {}, (_node: HTMLElement) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const warm = () => {
				if (!document.hidden) void nano().catch(() => {});
			};
			warm();
			document.addEventListener("visibilitychange", warm);
			return warm;
		}),
		(warm) => Effect.sync(() => document.removeEventListener("visibilitychange", warm)),
	).pipe(Effect.andThen(Effect.never)),
);

let stopCurrent: (() => void) | undefined;

function start(): Nano {
	localStorage.setItem(LOADING, "1");
	const worker = new Worker(new URL("./nano.worker.ts", import.meta.url), { type: "module" });
	const answers = new Map<number, (text: string | undefined) => void>();
	let count = 0;
	let idle: ReturnType<typeof setTimeout>;
	let settle: (ready: boolean) => void = () => {};
	const stop = () => {
		clearTimeout(idle);
		worker.terminate();
		localStorage.removeItem(LOADING);
		if (current === self) current = undefined;
		settle(false);
		for (const answer of answers.values()) answer(undefined);
		answers.clear();
	};
	const keep = () => {
		clearTimeout(idle);
		idle = setTimeout(stop, 10 * 60_000);
	};
	const self: Nano = {
		loaded: false,
		ready: new Promise((resolve) => (settle = resolve)),
		transcribe: (samples) =>
			new Promise((resolve) => {
				keep();
				answers.set(++count, resolve);
				worker.postMessage({ id: count, samples });
			}),
	};
	worker.onmessage = ({ data }: MessageEvent<{ ready?: true; failed?: true; id?: number; text?: string }>) => {
		if (data.ready) {
			self.loaded = true;
			localStorage.removeItem(LOADING);
			settle(true);
		}
		// While loading, this device can't run it. Later, the graphics driver lost its memory and a new worker starts clean.
		if (data.failed) {
			unable ||= !self.loaded;
			return stop();
		}
		if (data.id === undefined) return;
		answers.get(data.id)?.(data.text);
		answers.delete(data.id);
	};
	worker.onerror = () => {
		unable ||= !self.loaded;
		stop();
	};
	// Leaving the app while the model loads isn't a crash. Only a page that dies in view leaves the mark.
	const left = () => {
		if (current !== self || self.loaded) return document.removeEventListener("visibilitychange", left);
		if (document.hidden) localStorage.removeItem(LOADING);
		else localStorage.setItem(LOADING, "1");
	};
	document.addEventListener("visibilitychange", left);
	stopCurrent = stop;
	keep();
	return self;
}
