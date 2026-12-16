import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rename, rm, statfs } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { root } from "./accounts.ts";

const helper = process.env.COHERE_HELPER;
const file = "cohere-transcribe-2.0-Q8_0.gguf";
const url = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/" + file;
const digest = "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca";
const folder = join(root, "speech");
const model = join(folder, file);
const maxSamples = 121 * 16000;
let ready = false;
let busy = false;

async function verified(path: string) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(path), hash);
	return hash.digest("hex") === digest;
}

// The model belongs to the installation. Each recording gets a separate process and no file.
async function install() {
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const pending = model + ".partial";
	await rm(pending, { force: true });
	if (await verified(model).catch(() => false)) return;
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

export const speechAvailable = () => ready && !busy;

export async function dictate(req: IncomingMessage, res: ServerResponse) {
	if (!helper || !speechAvailable()) return res.writeHead(503).end();
	const bytes = Number(req.headers["content-length"]);
	if (
		req.headers["content-type"] !== "application/octet-stream" ||
		!Number.isSafeInteger(bytes) ||
		bytes <= 0 ||
		bytes % 4 !== 0 ||
		bytes > maxSamples * 4
	)
		return res.writeHead(400).end();

	// Bound simultaneous model memory across all workspaces. Busy clients keep their local fallback.
	busy = true;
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
		const text = await new Promise<string>((resolve, reject) => {
			const child = execFile(helper, [model], { env: {}, maxBuffer: 256 * 1024, signal: controller.signal }, (error, text) =>
				error ? reject(error) : resolve(text.trim()),
			);
			child.stdin!.on("error", cancel);
			child.stdin!.end(Buffer.concat(chunks));
		});
		res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text }));
	} catch {
		if (!res.destroyed) res.writeHead(503).end();
	} finally {
		clearTimeout(timeout);
		res.off("close", cancel);
		busy = false;
	}
}
