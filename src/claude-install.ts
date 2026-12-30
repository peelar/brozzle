import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

const releases = "https://downloads.claude.ai/claude-code-releases";
const platform = `${process.platform}-${process.arch}`;
export const canInstallClaude = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].includes(platform);

/** Claude Code 2.1.352, which Brozzle installed before it kept a note of its copy. */
const UNNOTED = [
	"366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148",
	"172c1ec0299008064dc4247800cdfa93099a24d820832b159ca30295f8e4bdc0",
	"c8cb45c2b0d99c8ff8c8d5c82bee3164a367da500de74635afb656278edf8588",
	"8bc94a846d365351c589c3e249b3c15de0f4fa7b17e32b903ad137d9cfdfa2fa",
];

/** Anthropic's release key, 31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE in https://code.claude.com/docs/en/setup. */
const releaseKey = createPublicKey({
	format: "jwk",
	key: {
		kty: "RSA",
		e: "AQAB",
		n: "p28rSV5I8HmK8CK9GixBUZR_gtJxeOCsRXO4EJiej40jzBmQA3cWXGosVO82ZfFsRKVTtMC5iB_HH9sxjncrmYNWGroJNbx29m_FgYQBgkCXT4AfFl6rnnXqRGLZOerj_4AqE4yQ1GZbhBgR55Z7ro0ieKK8RHYUspBKAFHyWRhCCz6THW6YRbf0p_hG_08TOY6Sj3cJ7_AEoTRf9ZmVNX1k0KvbUSiVGpGY9OIHWgxRJUF2pArU4o_hk-sqGAgEUh8Bjvjwvz6-quLXPg-y0Y8Ugb1Fg6BUppam_zydYY_Q_-yNjnuF154gD1jEeeir8R5czs6zUHSbo2yXUpAsIdWYo5End8vGsluVmFExnUWm_fTVMGoM5Wm3v1VRepMydEnJ-atz4oQdmPQcKNAip5GJO2uyk--xFr9CpKvlR5jral92toYV_m-mur3va8ydamWBo_qG7_wt0sdS81IwH6lcu0SQ39rgKD-bdoPLv05EqVMYTFRI2QZEsWGYTMs0DOrfCIJFH50qyD0x4sWw1gEWeG3jDgY8cj2StZz-zjqzUd05CibcCzEAGm1EQg5y9D40tIsAU1OI7bpgQ9V0lC8lrqE7zJY66UK9Z1daA8jrdDi6migNjHFrXfT3V4QvMthCIO05q05SS3x2G3ZpIgmI-CePUPB1pDf-lhPkU1M",
	},
});

/** Whether Anthropic's key made this detached OpenPGP signature. Only knows the kind Anthropic uses: version 4, RSA with SHA-512. */
function signed(data: Buffer, armored: string) {
	const packet = Buffer.from(/\n\r?\n([A-Za-z0-9+/=\s]+?)\r?\n=/.exec(armored)?.[1] ?? "", "base64");
	// The packet's header takes 3 bytes. Then come version, type, key and hash algorithm.
	const body = packet.subarray(3);
	if (packet[0] !== 0x89 || body.length < 6 || body.readUInt32BE(0) !== 0x0400010a) return false;
	const hashed = body.subarray(0, 6 + body.readUInt16BE(4));
	const length = Buffer.alloc(4);
	length.writeUInt32BE(hashed.length);
	// After the fields that aren't signed come 2 bytes of the hash and 2 with the signature's length in bits.
	const signature = body.subarray(hashed.length + 2 + body.readUInt16BE(hashed.length) + 4);
	const padded = Buffer.concat([Buffer.alloc(Math.max(0, 512 - signature.length)), signature]);
	return verify("sha512", Buffer.concat([data, hashed, Buffer.from([4, 0xff]), length]), releaseKey, padded);
}

type Release = { version: string; size: number; checksum: string };

/** The newest release for this computer, from Anthropic's signed manifest. */
async function newestRelease(): Promise<Release> {
	const get = async (path: string) => {
		const response = await fetch(`${releases}/${path}`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error("Claude Code release unavailable");
		return Buffer.from(await response.arrayBuffer());
	};
	const version = (await get("latest")).toString().trim();
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Claude Code release unknown");
	const [manifest, signature] = await Promise.all([get(`${version}/manifest.json`), get(`${version}/manifest.json.sig`)]);
	if (!signed(manifest, signature.toString())) throw new Error("Claude Code release manifest isn't signed by Anthropic");
	const { version: named, platforms } = JSON.parse(manifest.toString());
	if (named !== version) throw new Error("Claude Code release manifest is for another version");
	const { size, checksum } = platforms[platform];
	return { version, size, checksum };
}

/** A slow connection may take as long as it keeps moving. */
const STALLED = 60_000;
const DAY = 24 * 60 * 60_000;

/** Downloads a release next to where it goes, and hands it over once it matches the manifest. */
async function download({ version, size, checksum }: Release, bin: string, progress: (percent: number) => void, use: (file: string) => Promise<void>) {
	await mkdir(bin, { recursive: true });
	// What a studio that stopped during a download left behind.
	for (const name of await readdir(bin)) {
		const left = join(bin, name);
		if (name.startsWith(".claude-install-") && Date.now() - (await stat(left)).mtimeMs > DAY) await rm(left, { force: true, recursive: true });
	}
	const directory = await mkdtemp(join(bin, ".claude-install-"));
	const file = join(directory, "claude");
	const stop = new AbortController();
	const { signal } = stop;
	const stalled = setTimeout(() => stop.abort(new Error("Claude Code download stalled")), STALLED);
	try {
		const response = await fetch(`${releases}/${version}/${platform}/claude`, { redirect: "error", signal });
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
		await use(file);
	} finally {
		clearTimeout(stalled);
		await rm(directory, { force: true, recursive: true });
	}
}

/** `note` keeps the checksum of the copy Brozzle installed, so an update never touches another one. */
export async function installClaude(destination: string, note: string, progress: (percent: number) => void) {
	const release = await newestRelease();
	await download(release, dirname(destination), progress, async (file) => {
		await writeFile(note, release.checksum);
		// Atomic and no clobber, even if someone installed the CLI while the download was running.
		await link(file, destination);
	});
}

/** Releases that didn't work here, so that each is downloaded once and not at every look. */
const refused = new Set<string>();

/** Replaces the copy Brozzle installed with the newest release, if that one `works`. */
export async function updateClaude(destination: string, note: string, works: (file: string) => Promise<boolean>, newest = newestRelease) {
	const before = await lstat(destination).catch(() => undefined);
	// Anthropic's own installer makes a link here, and that copy updates itself.
	if (!before?.isFile()) return;
	const hash = createHash("sha256");
	await pipeline(createReadStream(destination), hash);
	const current = hash.digest("hex");
	const noted = await readFile(note, "utf8").catch(() => "");
	if (!UNNOTED.includes(current) && !noted.includes(current)) return;
	const release = await newest();
	if (release.checksum === current || refused.has(release.checksum)) return;
	await download(
		release,
		dirname(destination),
		() => {},
		async (file) => {
			if (!(await works(file).catch(() => false))) {
				refused.add(release.checksum);
				throw new Error(`Claude Code ${release.version} doesn't work here`);
			}
			const now = await lstat(destination);
			if (now.ino !== before.ino || now.mtimeMs !== before.mtimeMs) return;
			// Both, as the studio can stop between these two steps.
			await writeFile(note, `${current}\n${release.checksum}`);
			// Atomic. A reply or sign-in in progress keeps running from the old file.
			await rename(file, destination);
		},
	);
}
