// Cohere Transcribe 2 Nano on this device. A person downloads it once; it then transcribes before the studio is asked.
import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { address, CACHE, FILES } from "./nano/files.ts";

type Nano = { ready: Promise<boolean>; loaded: boolean; transcribe(samples: Float32Array): Promise<string | undefined> };
let current: Nano | undefined;
/** The model couldn't load since this page opened. The studio takes over until the page is opened again. */
let unable = false;
/** Set while the model loads. Still there when the page opens: the phone closed the page for using too much memory. */
const LOADING = "brozzle-speech-loading";

/** Whether this device can run the model. The Mac app has a better one of its own. */
async function canRun(): Promise<boolean> {
	if (window.brozzleSpeech || !navigator.gpu || !("caches" in window)) return false;
	const adapter = await navigator.gpu.requestAdapter().catch(() => null);
	return !!adapter?.features.has("shader-f16");
}

async function isKept(): Promise<boolean> {
	if (!("caches" in window) || !(await caches.has(CACHE))) return false;
	const cache = await caches.open(CACHE);
	const found = await Promise.all(Object.keys(FILES).map((name) => cache.match(address(name))));
	return found.every(Boolean);
}

const TOTAL = Object.values(FILES).reduce((sum, size) => sum + size);
const megabytes = (bytes: number) => Math.round(bytes / 1e6);
export const SIZE = `${megabytes(TOTAL)} MB`;
/** How much of the model is here, such as "117 of 272 MB". */
export const got = (percent: number) => `${megabytes((TOTAL * percent) / 100)} of ${SIZE}`;

export type Speech = {
	state: "checking" | "unable" | "none" | "downloading" | "kept" | "failed" | "loading";
	percent: number;
	error: string;
	/** The person said no, or went back to the studio. Settings still has the download. */
	declined: boolean;
	/** The download finished a moment ago. */
	isNew: boolean;
};
/** One for the page, so a download goes on while the person moves between the chat and Settings. */
let speech: Speech = { state: "checking", percent: 0, error: "", declined: false, isNew: false };
const watchers = new Set<(speech: Speech) => void>();
function tell(change: Partial<Speech>) {
	speech = { ...speech, ...change };
	for (const watcher of watchers) watcher(speech);
}
/** What the person chose on this device: "wanted" until the download is done, so it goes on when the page opens again, or "declined". */
const CHOICE = "brozzle-speech-choice";
const declined = () => localStorage.getItem(CHOICE) === "declined";

const isBusy = () => speech.state === "downloading" || speech.state === "loading";

async function look() {
	if (isBusy()) return;
	const state = !(await canRun()) ? "unable" : !(await isKept().catch(() => false)) ? "none" : hasFailed() ? "failed" : "kept";
	// It may have started while this looked.
	if (isBusy()) return;
	if (state === "none" && localStorage.getItem(CHOICE) === "wanted") return download();
	tell({ state, declined: declined() });
}

export const WatchSpeech = Mount.makeStream("WatchSpeech", {}, () =>
	Stream.callback<Speech>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const watcher = (speech: Speech) => void Queue.offerUnsafe(queue, speech);
				const back = () => {
					if (!document.hidden) void look();
				};
				watchers.add(watcher);
				watcher(speech);
				back();
				document.addEventListener("visibilitychange", back);
				return () => {
					watchers.delete(watcher);
					document.removeEventListener("visibilitychange", back);
				};
			}),
			(stop) => Effect.sync(stop),
		),
	),
);

let downloading: AbortController | undefined;
/** The studio couldn't get the model, or this device is full. Browsers name a lost connection in different ways, so anything else is one. */
const isFinal = ({ name }: Error) => name === "Error" || name === "QuotaExceededError";

/** Fetches what is missing. A download that was cut off goes on with the file it was at. */
async function fetchFiles(signal: AbortSignal) {
	// Without this, iOS may clear the files when space runs low. It grants it to apps on the Home Screen.
	await navigator.storage?.persist?.().catch(() => false);
	const cache = await caches.open(CACHE);
	let done = 0;
	const progress = () => {
		const percent = Math.floor((done / TOTAL) * 100);
		if (!signal.aborted && percent !== speech.percent) tell({ percent });
	};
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
						progress();
						out.enqueue(chunk);
					},
				}),
			);
			await cache.put(address(name), new Response(counted, { headers: { "content-length": String(size) } }));
			if (done - before !== size) {
				await cache.delete(address(name));
				throw new TypeError("Cut off");
			}
		}
		done = before + size;
		progress();
	}
}

export async function download(): Promise<void> {
	if (downloading) return;
	const controller = (downloading = new AbortController());
	const { signal } = controller;
	localStorage.setItem(CHOICE, "wanted");
	tell({ state: "downloading", percent: 0, error: "", declined: false });
	// A phone cuts the download off when the person leaves the app. It goes on when they come back.
	let left = document.hidden;
	const leave = () => (left ||= document.hidden);
	document.addEventListener("visibilitychange", leave);
	try {
		// Another tab may be at it. When that one is done, nothing is missing here.
		await navigator.locks.request(CACHE, { signal }, async () => {
			while (!declined())
				try {
					return await fetchFiles(signal);
				} catch (error) {
					if (signal.aborted || !left || isFinal(error as Error)) throw error;
					while (document.hidden) await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
					signal.throwIfAborted();
					left = false;
				}
		});
		if (signal.aborted) return;
		if (declined()) return tell({ state: "none", declined: true });
		localStorage.removeItem(CHOICE);
		localStorage.removeItem(LOADING);
		unable = false;
		tell({ state: "kept", isNew: true });
		setTimeout(() => tell({ isNew: false }), 4000);
	} catch (cause) {
		if (signal.aborted) return;
		const failure = cause as Error;
		// A page that closes fails its download too, and goes on with it when it opens again.
		if (isFinal(failure)) localStorage.removeItem(CHOICE);
		const error =
			failure.name === "QuotaExceededError"
				? "This device doesn’t have enough free space for the speech model."
				: isFinal(failure)
					? failure.message
					: `Stopped at ${got(speech.percent)}.`;
		tell({ state: "none", error });
	} finally {
		document.removeEventListener("visibilitychange", leave);
		if (downloading === controller) downloading = undefined;
	}
}

/** Leaves dictation to the studio: stops the download or deletes the model, and doesn't offer it again. */
export async function decline(): Promise<void> {
	localStorage.setItem(CHOICE, "declined");
	downloading?.abort();
	downloading = undefined;
	stopCurrent?.();
	localStorage.removeItem(LOADING);
	tell({ state: "none", error: "", declined: true });
	await caches.delete(CACHE);
}

/** The model, loading or loaded. Nothing when it isn't on this device or couldn't load, so the studio transcribes. */
export async function nano(): Promise<Nano | undefined> {
	if (current) return current;
	if (unable || localStorage.getItem(LOADING) || !(await isKept().catch(() => false)) || !(await canRun())) return;
	return (current ??= start());
}

/** Whether the model is here but couldn't load, or took the page down with it. */
const hasFailed = () => unable || (!current && !!localStorage.getItem(LOADING));

export async function retry(): Promise<void> {
	unable = false;
	localStorage.removeItem(LOADING);
	tell({ state: "loading" });
	const ready = await (await nano())?.ready;
	if (speech.state === "loading") tell({ state: ready ? "kept" : "failed" });
}

/** Loads the model with the message box, when its download is done and when the app comes back, so it is ready before the microphone is pressed. */
export const WarmSpeech = Mount.make("WarmSpeech", {}, (_node: HTMLElement) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const warm = () => {
				if (!document.hidden) void nano().catch(() => {});
			};
			const downloaded = ({ state }: Speech) => {
				if (state === "kept") warm();
			};
			warm();
			watchers.add(downloaded);
			document.addEventListener("visibilitychange", warm);
			return () => {
				watchers.delete(downloaded);
				document.removeEventListener("visibilitychange", warm);
			};
		}),
		(stop) => Effect.sync(stop),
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
