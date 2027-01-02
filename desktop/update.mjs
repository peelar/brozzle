// A per-user launchd job runs this with the app's compiled studio binary, even when Electron is closed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

export const label = "io.github.peelar.brozzle.updater";
export function agentConfig(bundle, dir) {
	const runtime = join(bundle, "Contents/Resources/studio");
	return {
		Label: label,
		ProgramArguments: [join(runtime, "bin/brozzle-studio"), "--brozzle-update", dir],
		RunAtLoad: true,
		StartInterval: 3600,
		QueueDirectories: [join(dir, "requests")],
		// A person waits for this job during a restart, while it verifies a 1 GB app. Any lower priority can take minutes, and Brozzle reopened by hand meanwhile keeps the old version.
		ProcessType: "Interactive",
	};
}

export const assetName = "brozzle-macos-arm64.zip";
const repo = "peelar/brozzle";
const version = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-nightly\.([1-9]\d{0,14}))?$/;

export function releaseChannel(dir) {
	return existsSync(join(dir, "nightly")) ? "nightly" : "stable";
}

export function newer(next, current, channel = "stable") {
	const offered = typeof next === "string" && version.exec(next);
	const installed = typeof current === "string" && version.exec(current);
	if (!offered || !installed || (offered[4] && channel !== "nightly")) return false;
	for (let i = 1; i <= 3; i++) {
		if (offered[i] !== installed[i]) return Number(offered[i]) > Number(installed[i]);
	}
	// A stable release follows every nightly with the same major, minor and patch.
	return !!installed[4] && (!offered[4] || Number(offered[4]) > Number(installed[4]));
}

export function candidate(release, current, channel = "stable") {
	if (release.draft || !release.tag_name?.startsWith("v")) return;
	const next = release.tag_name.slice(1);
	if (Boolean(release.prerelease) !== next.includes("-nightly.") || !newer(next, current, channel)) return;
	const asset = release.assets.find((entry) => entry.name === assetName);
	if (
		!asset ||
		asset.state !== "uploaded" ||
		!/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
		!Number.isSafeInteger(asset.size) ||
		asset.size <= 0 ||
		asset.size > 2 ** 31
	)
		throw new Error("Missing or incomplete Mac release");
	return { version: next, size: asset.size, digest: asset.digest, url: `https://github.com/${repo}/releases/download/v${next}/${assetName}` };
}

async function download(url) {
	const response = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
	if (!response.ok || !response.url.startsWith("https://")) throw new Error(`GitHub returned ${response.status}`);
	return response;
}

export async function saveZip(body, file, expected) {
	const hash = createHash("sha256");
	let size = 0;
	await pipeline(
		body,
		async function* (chunks) {
			for await (const chunk of chunks) {
				size += chunk.length;
				if (size > expected.size) throw new Error("Unexpected download size");
				hash.update(chunk);
				yield chunk;
			}
		},
		createWriteStream(file, { flags: "wx" }),
	);
	if (size !== expected.size || "sha256:" + hash.digest("hex") !== expected.digest) throw new Error("Release checksum mismatch");
}

const run = (bin, ...args) => execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const field = (app, name) => run("/usr/bin/plutil", "-extract", name, "raw", "-o", "-", join(app, "Contents/Info.plist"));
export function installedVersion(app) {
	if (field(app, "CFBundleIdentifier") !== "io.github.peelar.brozzle" || field(app, "CFBundleExecutable") !== "Brozzle") throw new Error("Wrong application");
	return field(app, "CFBundleShortVersionString");
}

async function verify(app, expected) {
	if (!(await lstat(app)).isDirectory() || installedVersion(app) !== expected) throw new Error("Unexpected app version");
	run("/usr/bin/codesign", "--verify", "--deep", "--strict", app);
	const binary = await readFile(join(app, "Contents/MacOS/Brozzle"));
	if (binary.readUInt32LE(0) !== 0xfeedfacf || binary.readUInt32LE(4) !== 0x0100000c) throw new Error("Expected an Apple silicon app");
	// Bind the sealed bundle to the one extracted from the verified release.
	return createHash("sha256").update(binary).digest("hex");
}

export async function readState(path) {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch {
		return undefined;
	}
}

export async function writeState(path, state) {
	const temp = path + "." + process.pid;
	await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
	await rename(temp, path);
}

async function stage(dir, next, get) {
	const work = await mkdtemp(join(dir, "download-"));
	try {
		const zip = join(work, assetName);
		await saveZip((await get(next.url)).body, zip, next);
		run("/usr/bin/ditto", "-x", "-k", zip, work);
		const unpacked = join(work, "Brozzle.app");
		const seal = await verify(unpacked, next.version);
		// An older version may be waiting there. It stays until this one is verified.
		const staged = join(dir, "Brozzle.app");
		if (existsSync(staged)) await rename(staged, join(work, "replaced.app"));
		await rename(unpacked, staged);
		const ready = { version: next.version, seal };
		await writeState(join(dir, "ready.json"), ready);
		return ready;
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

function running() {
	try {
		run("/usr/bin/pgrep", "-x", "Brozzle");
		return true;
	} catch (error) {
		if (error.status === 1) return false;
		throw error;
	}
}

export async function update({ app, dir, swap, get = download, busy = running, reopen = () => run("/usr/bin/open", app) }) {
	await rm(join(dir, "requests/check"), { force: true });
	const staged = join(dir, "Brozzle.app");
	const marker = join(dir, "ready.json");
	const restart = join(dir, "requests/restart.json");
	const request = await readState(restart);
	if (request) await rm(restart, { force: true });
	const current = installedVersion(app);
	const channel = releaseChannel(dir);
	let ready = await readState(marker);
	const clear = async () => {
		await rm(marker, { force: true });
		await rm(staged, { recursive: true, force: true });
	};
	const restarting = request && Math.abs(Date.now() - request.time) < 60_000;
	if (!ready || !newer(ready.version, current, channel)) {
		await clear();
		ready = undefined;
	}
	if (restarting) {
		// The person waits for Brozzle to reopen, so this installs what is staged and leaves a newer release to the next check.
		for (let i = 0; i < 60 && busy(); i++) await sleep(500);
	} else {
		try {
			const releases = `https://api.github.com/repos/${repo}/releases`;
			const response = await get(channel === "nightly" ? releases : releases + "/latest");
			const feed = channel === "nightly" ? await response.json() : [await response.json()];
			let next;
			for (const release of feed) {
				next = candidate(release, next?.version ?? ready?.version ?? current, channel) ?? next;
			}
			if (next && channel === releaseChannel(dir)) ready = await stage(dir, next, get);
		} catch (error) {
			// Without a connection, a closed app still gets the version that is staged.
			if (!ready || busy()) throw error;
		}
	}
	if (busy()) return;
	if (!ready) {
		if (restarting) reopen();
		return;
	}
	try {
		try {
			if ((await verify(staged, ready.version)) !== ready.seal) throw new Error("Staged app changed");
		} catch (error) {
			await clear();
			throw error;
		}
		if (busy() || installedVersion(app) !== current || !newer(ready.version, current, releaseChannel(dir))) return;
		// If there is no permission to replace this bundle, leave it installed and
		// let the user reopen it. The next hourly check can try again.
		run(swap, staged, app);
		await clear();
	} finally {
		if (restarting && !busy()) reopen();
	}
}

export async function runUpdater(dir) {
	const runtimeDir = import.meta.url.startsWith("file:///$bunfs/") ? resolve(dirname(realpathSync(process.execPath)), "..") : import.meta.dirname;
	const app = resolve(runtimeDir, "../../..");
	await mkdir(dir, { recursive: true, mode: 0o700 });
	// launchd runs only one copy. Remove incomplete downloads left by a logout or interrupted check.
	for (const name of await readdir(dir)) {
		if (/^download-[a-zA-Z0-9]{6}$/.test(name)) await rm(join(dir, name), { recursive: true, force: true });
	}
	const result = join(dir, "result.json");
	try {
		await update({ app, dir, swap: join(runtimeDir, "bin/swap") });
		await writeState(result, { time: Date.now(), ok: true });
	} catch (error) {
		await writeState(result, { time: Date.now(), ok: false });
		console.error(error.message);
		process.exitCode = 1;
	}
}

if (import.meta.main) {
	await runUpdater(process.argv[2]);
}
