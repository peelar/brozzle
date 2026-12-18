import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { root } from "./accounts.ts";

const helper = process.env.COHERE_HELPER;
const file = "cohere-transcribe-2.0-Q8_0.gguf";
const url = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/" + file;
const digest = "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca";
const size = 2_352_361_856;
const folder = join(root, "speech");
const model = join(folder, file);
const maxSamples = 121 * 16000;
/** Reading the model from disk added 1.7 s to a 5 s recording on a fast disk. It stays loaded this long after the last one. */
const IDLE_MS = 10 * 60_000;
let ready = false;

async function verified(path: string) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(path), hash);
	return hash.digest("hex") === digest;
}

// The model belongs to the installation. A file under its name was verified before it got that name,
// so start-up checks only its size: hashing 2.35 GB took seconds, and phones used Whisper meanwhile.
async function install() {
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pending = model + ".partial";
	await rm(pending, { force: true });
	if ((await stat(model).catch(() => undefined))?.size === size) return;
	const disk = await statfs(folder);
	if (disk.bavail * disk.bsize < 3_000_000_000) throw new Error("Insufficient space");
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
		if (!response.ok || !response.body) throw new Error("Download failed");
		let bytes = 0;
		await pipeline(
			response.body,
			async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					if (bytes > 2_500_000_000) throw new Error("Unexpected model size");
					yield chunk;
				}
			},
			createWriteStream(pending, { flags: "wx", mode: 0o600 }),
		);
		if (!(await verified(pending))) throw new Error("Unexpected speech model");
		await rename(pending, model);
	} finally {
		await rm(pending, { force: true });
	}
}

export async function prepareSpeech() {
	if (!helper) return;
	try {
		await access(helper, constants.X_OK);
		await install();
		ready = true;
	} catch {
		console.warn("Server dictation unavailable. Check COHERE_HELPER, network access and free space. Browsers will use Whisper.");
	}
}

export const speechAvailable = () => ready;

/** One helper process with the model loaded. Its first answer says it is ready; each later one answers a recording, in order. */
type Engine = { child: ChildProcessByStdio<Writable, Readable, null>; answers: ((text: string | null) => void)[]; idle?: NodeJS.Timeout };
let engine: Engine | undefined;

function start(): Engine {
	const child = spawn(helper!, [model], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
	const started: Engine = { child, answers: [() => {}] };
	let buffer = Buffer.alloc(0);
	child.stdout.on("data", (chunk: Buffer) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length >= 4) {
			const length = buffer.readInt32LE(0);
			if (buffer.length < 4 + Math.max(length, 0)) break;
			started.answers.shift()?.(length < 0 ? null : buffer.toString("utf8", 4, 4 + length));
			buffer = buffer.subarray(4 + Math.max(length, 0));
		}
	});
	const gone = () => {
		if (engine === started) engine = undefined;
		clearTimeout(started.idle);
		for (const answer of started.answers.splice(0)) answer(null);
	};
	child.once("exit", gone);
	child.once("error", gone);
	child.stdin.on("error", () => child.kill("SIGKILL"));
	return started;
}

function keep(current: Engine) {
	clearTimeout(current.idle);
	current.idle = setTimeout(() => current.child.stdin.end(), IDLE_MS).unref();
	return current;
}

/** The running helper, or a new one that loads the model while the recording goes on. Closing its input ends it. */
const running = () => keep((engine ??= start()));

// Recordings take turns on the one loaded model, which bounds its memory across all workspaces.
let turn: Promise<unknown> = Promise.resolve();

function transcribe(samples: Buffer, signal: AbortSignal) {
	const result = turn.then(
		() =>
			new Promise<string | null>((resolve) => {
				if (signal.aborted) return resolve(null);
				const current = running();
				const { child, answers } = current;
				// The helper can't stop a recording halfway, so a cancelled one ends it.
				const cancel = () => child.kill("SIGKILL");
				signal.addEventListener("abort", cancel, { once: true });
				answers.push((text) => {
					signal.removeEventListener("abort", cancel);
					if (engine === current) keep(current);
					resolve(text);
				});
				const header = Buffer.alloc(4);
				header.writeUInt32LE(samples.length / 4);
				child.stdin.write(header);
				child.stdin.write(samples);
			}),
	);
	turn = result;
	return result;
}

/** A browser asks when recording starts, so the model loads while the person speaks and the browser knows where to send it. */
export function prepareDictation(res: ServerResponse) {
	if (!helper || !ready) return res.writeHead(503).end();
	running();
	res.writeHead(204).end();
}

/** 16-bit samples ("audio/l16"), half the upload of the 32-bit floats older pages send. */
function floats(body: Buffer, type: string | undefined) {
	if (type === "application/octet-stream") return body;
	const out = Buffer.alloc(body.length * 2);
	for (let i = 0; i < body.length / 2; i++) out.writeFloatLE(body.readInt16LE(i * 2) / 32768, i * 4);
	return out;
}

export async function dictate(req: IncomingMessage, res: ServerResponse) {
	if (!helper || !ready) return res.writeHead(503).end();
	const type = req.headers["content-type"];
	const width = type === "application/octet-stream" ? 4 : type === "audio/l16;rate=16000" ? 2 : 0;
	const bytes = Number(req.headers["content-length"]);
	if (!width || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes % width !== 0 || bytes > maxSamples * width) return res.writeHead(400).end();

	const controller = new AbortController();
	const cancel = () => controller.abort();
	res.once("close", cancel);
	const timeout = setTimeout(() => {
		cancel();
		if (!req.complete) req.destroy();
	}, 120_000);
	try {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk);
		if (controller.signal.aborted) return res.destroy();
		const text = await transcribe(floats(Buffer.concat(chunks), type), controller.signal);
		if (text === null) throw new Error("Transcription failed");
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: text.trim() }));
	} catch {
		if (!res.destroyed) res.writeHead(503).end();
	} finally {
		clearTimeout(timeout);
		res.off("close", cancel);
	}
}
