import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

// From Anthropic's signed release manifest. Verify manifest.json.sig with its documented release key before changing these pins.
const release = "https://downloads.claude.ai/claude-code-releases/2.1.352";
const targets: Record<string, [bytes: number, sha256: string]> = {
	"darwin-arm64": [332306800, "366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148"],
	"darwin-x64": [311676112, "172c1ec0299008064dc4247800cdfa93099a24d820832b159ca30295f8e4bdc0"],
	"linux-arm64": [343139912, "c8cb45c2b0d99c8ff8c8d5c82bee3164a367da500de74635afb656278edf8588"],
	"linux-x64": [319918768, "8bc94a846d365351c589c3e249b3c15de0f4fa7b17e32b903ad137d9cfdfa2fa"],
};
const platform = `${process.platform}-${process.arch}`;
const target = targets[platform];
export const claudeDownloadSize = target && Math.ceil(target[0] / 1_000_000);

/** A slow connection may take as long as it keeps moving. */
const STALLED = 60_000;

export async function installClaude(destination: string, progress: (percent: number) => void) {
	const [size, checksum] = target;
	const bin = dirname(destination);
	await mkdir(bin, { recursive: true });
	const directory = await mkdtemp(join(bin, ".claude-install-"));
	const file = join(directory, "claude");
	const stop = new AbortController();
	const { signal } = stop;
	const stalled = setTimeout(() => stop.abort(new Error("Claude Code download stalled")), STALLED);
	try {
		const response = await fetch(`${release}/${platform}/claude`, { redirect: "error", signal });
		if (!response.ok || !response.body) throw new Error("Claude Code download unavailable");
		const hash = createHash("sha256");
		let bytes = 0;
		await pipeline(
			response.body,
			async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					if (bytes > size) throw new Error("Claude Code download larger than expected");
					stalled.refresh();
					hash.update(chunk);
					progress(Math.floor((bytes / size) * 100));
					yield chunk;
				}
			},
			createWriteStream(file, { mode: 0o700, flags: "wx" }),
			{ signal },
		);
		if (bytes !== size || hash.digest("hex") !== checksum) throw new Error("Claude Code download did not match the release manifest");
		// Atomic and no clobber, even if someone installed the CLI while the download was running.
		await link(file, destination);
	} finally {
		clearTimeout(stalled);
		await rm(directory, { force: true, recursive: true });
	}
}
