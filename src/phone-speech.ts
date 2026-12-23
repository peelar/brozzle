// The speech model a phone runs itself: Cohere Transcribe 2 Nano. The studio downloads it when a phone first asks and hands it on.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { root } from "./accounts.ts";

const weights = "https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4/resolve/9cc0018099d977756fb517f2f03c118a7661b661/";
const words = "https://raw.githubusercontent.com/rjwittams/earshot/1bbe47eaa50618d6bcc0599a164a4c35a00ba17f/app/assets/";
const files = new Map([
	["encoder-fp16.onnx", { from: weights, size: 728_663, sha256: "6cedf12c12bf5105f14f8ce2c8147cb3b3ea50bd3279c280c15daea279fe8a70" }],
	["encoder-fp16.onnx.data", { from: weights, size: 213_176_832, sha256: "cf98a431871280f6ebd481d92f6f43577186950a5318e548567c0dea9f36152b" }],
	["decoder.bin", { from: weights, size: 57_731_072, sha256: "909d47e667bac64b44c83d1887e96268ba014047ecc380a61a2c54d7bfd9af8e" }],
	["decoder.json", { from: weights, size: 10_956, sha256: "623bc25cd666b8bd020b1b03bbbe975e0f33a4114e2949b163dbd31993d9bc1c" }],
	["mel_filters.bin", { from: words, size: 131_584, sha256: "bce5ec5f194a5913f6508cee5a85512e7bad2352db8fc28f5c6ff75af8b09137" }],
	["tokenizer.json", { from: words, size: 174_739, sha256: "7f70ce599e9f1d768ad1bc2fade074711718893584993d1e947ac4417694d3e9" }],
]);
const folder = join(root, "speech", "nano");
const pending = new Map<string, Promise<void>>();
const failed = new Set<string>();

async function download(name: string, { from, size, sha256 }: { from: string; size: number; sha256: string }) {
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const disk = await statfs(folder);
	if (disk.bavail * disk.bsize < size + 200_000_000) throw new Error("Insufficient space");
	const draft = join(folder, `${name}.partial`);
	try {
		const response = await fetch(from + name, { signal: AbortSignal.timeout(30 * 60_000) });
		if (!response.ok || !response.body) throw new Error(`The download answered ${response.status}`);
		const hash = createHash("sha256");
		let bytes = 0;
		await pipeline(
			response.body,
			async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					if (bytes > size) throw new Error("Unexpected size");
					hash.update(chunk);
					yield chunk;
				}
			},
			createWriteStream(draft, { mode: 0o600 }),
		);
		if (hash.digest("hex") !== sha256) throw new Error("Unexpected contents");
		await rename(draft, join(folder, name));
	} finally {
		await rm(draft, { force: true });
	}
}

/** Answers 202 while the studio still downloads the file: a phone gives up on a request that stays silent for a minute. */
export async function phoneModel(name: string, res: ServerResponse) {
	const file = files.get(name);
	if (!file) return res.writeHead(404).end();
	const path = join(folder, name);
	// A file was verified before it got its name.
	if ((await stat(path).catch(() => undefined))?.size === file.size) {
		res.writeHead(200, {
			"content-type": "application/octet-stream",
			"content-length": file.size,
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		});
		// The phone may leave during the download.
		return pipeline(createReadStream(path), res).catch(() => {});
	}
	// Says once that it failed. The next request tries again.
	if (failed.delete(name)) return res.writeHead(503).end();
	if (!pending.has(name))
		pending.set(
			name,
			download(name, file)
				.catch((error: Error) => {
					failed.add(name);
					console.warn(`Couldn't download the phone's dictation model (${name}): ${error.message}`);
				})
				.finally(() => pending.delete(name)),
		);
	res.writeHead(202).end();
}
