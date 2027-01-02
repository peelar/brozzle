import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assetName, candidate, installedVersion, newer, readState, releaseChannel, update, writeState } from "./update.mjs";

test("only newer stable numeric releases from the fixed asset path qualify", () => {
	assert.ok(newer("0.10.0", "0.9.9"));
	for (const version of ["0.9.9", "0.1.1", "0.10.0-beta", "0.10.0/extra", "01.2.3", null]) {
		assert.equal(newer(version, "0.9.9"), false);
	}
	const asset = { name: assetName, digest: "sha256:" + "a".repeat(64), size: 10, state: "uploaded", browser_download_url: "https://example.test/" };
	const release = { tag_name: "v1.0.0", assets: [asset] };
	assert.equal(candidate(release, "0.9.9").url, "https://github.com/peelar/brozzle/releases/download/v1.0.0/" + assetName);
	assert.equal(candidate({ ...release, prerelease: true }, "0.1.0"), undefined);
	assert.equal(candidate({ ...release, draft: true }, "0.1.0"), undefined);
	assert.throws(() => candidate({ ...release, assets: [{ ...asset, digest: null }] }, "0.1.0"));
});

test("nightly updates opt in, compare counters numerically and graduate to the same stable version", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "brozzle-channel-"));
	t.after(() => rm(dir, { force: true, recursive: true }));
	assert.equal(releaseChannel(dir), "stable");
	await writeFile(join(dir, "nightly"), "");
	assert.equal(releaseChannel(dir), "nightly");
	const nightly = "0.6.1-nightly.10";
	const asset = { name: assetName, digest: "sha256:" + "a".repeat(64), size: 10, state: "uploaded" };
	const preview = { tag_name: "v" + nightly, prerelease: true, assets: [asset] };
	const previous = "0.6.1-nightly.9";
	assert.equal(candidate(preview, previous), undefined);
	assert.equal(candidate(preview, previous, "nightly").version, nightly);
	assert.equal(candidate({ ...preview, prerelease: false }, previous, "nightly"), undefined);
	assert.equal(candidate({ ...preview, draft: true }, previous, "nightly"), undefined);
	assert.equal(newer(previous, nightly, "nightly"), false);
	assert.equal(newer(nightly, "0.6.1", "nightly"), false);
	assert.equal(newer(nightly, "0.6.0", "nightly"), true);
	assert.equal(newer(nightly, "0.6.0"), false);
	assert.equal(newer("0.6.0", nightly), false);
	assert.equal(newer("0.6.1", nightly), true);
	assert.equal(newer("0.6.1", nightly, "nightly"), true);
	for (const suffix of ["0", "01", "beta", "1/extra", "1.1", "1+hash", ""]) {
		assert.equal(newer("0.6.1-nightly." + suffix, "0.6.0", "nightly"), false);
	}
});

test(
	"stage, defer, restart, recover from a failed swap and install while closed",
	{
		skip: process.platform !== "darwin" || process.arch !== "arm64",
	},
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "brozzle upgrade "));
		t.after(() => rm(root, { force: true, recursive: true }));
		const dir = join(root, "updates");
		const app = join(root, "Brozzle.app");
		const swap = join(root, "swap");
		await mkdir(join(dir, "requests"), { recursive: true });
		const run = (...args) => execFileSync(args[0], args.slice(1), { stdio: "pipe" });
		run("xcrun", "clang", join(import.meta.dirname, "swap.c"), "-o", swap);
		async function bundle(path, version) {
			const mac = join(path, "Contents/MacOS");
			await mkdir(mac, { recursive: true });
			await writeFile(
				join(path, "Contents/Info.plist"),
				JSON.stringify({
					CFBundleIdentifier: "io.github.peelar.brozzle",
					CFBundleExecutable: "Brozzle",
					CFBundleShortVersionString: version,
					CFBundlePackageType: "APPL",
				}),
			);
			run("plutil", "-convert", "xml1", join(path, "Contents/Info.plist"));
			run("cp", swap, join(mac, "Brozzle"));
			run("codesign", "--force", "--sign", "-", path);
		}
		await bundle(app, "0.9.0");
		const archive = join(root, "app.zip");
		let release;
		async function publish(version) {
			const bundlePath = join(root, version, "Brozzle.app");
			await bundle(bundlePath, version);
			await rm(archive, { force: true });
			run("ditto", "-c", "-k", "--keepParent", bundlePath, archive);
			const bytes = await readFile(archive);
			release = {
				tag_name: "v" + version,
				assets: [{ name: assetName, size: bytes.length, state: "uploaded", digest: "sha256:" + createHash("sha256").update(bytes).digest("hex") }],
			};
		}
		let busy = true;
		let opened = 0;
		let downloads = 0;
		const opts = {
			app,
			dir,
			swap,
			busy: () => busy,
			reopen: () => opened++,
			get: async (url) => {
				if (url.endsWith("/latest")) return { json: () => release };
				if (url.endsWith("/releases")) return { json: () => [release] };
				downloads++;
				return { body: createReadStream(archive) };
			},
		};
		await publish("0.10.0");
		const digest = release.assets[0].digest;
		release.assets[0].digest = "sha256:" + "0".repeat(64);
		await assert.rejects(update(opts), /checksum/);
		assert.equal(installedVersion(app), "0.9.0");
		release.assets[0].digest = digest;
		await update(opts);
		await update(opts);
		assert.equal(downloads, 2);
		assert.equal(installedVersion(app), "0.9.0");
		const ready = join(dir, "ready.json");
		assert.equal((await readState(ready)).version, "0.10.0");
		busy = false;
		await assert.rejects(update({ ...opts, swap: "/usr/bin/false" }));
		assert.equal(installedVersion(app), "0.9.0");
		await writeState(join(dir, "requests/restart.json"), { time: Date.now() });
		await update(opts);
		assert.equal(opened, 1);
		assert.equal(installedVersion(app), "0.10.0");
		assert.equal(await readState(ready), undefined);
		await publish("0.11.0");
		await update(opts);
		assert.equal(installedVersion(app), "0.11.0");
		assert.equal(opened, 1);
		await publish("0.12.0");
		busy = true;
		await update(opts);
		await writeFile(join(dir, "Brozzle.app/Contents/MacOS/Brozzle"), "corrupt");
		busy = false;
		await assert.rejects(update(opts));
		assert.equal(installedVersion(app), "0.11.0");
		assert.equal(await readState(ready), undefined);

		// A newer release replaces the one that waits. A failed download keeps it.
		const offline = async () => {
			throw new Error("offline");
		};
		busy = true;
		await update(opts);
		await publish("0.13.0");
		release.assets[0].size++;
		await assert.rejects(update(opts), /checksum/);
		assert.equal((await readState(ready)).version, "0.12.0");
		release.assets[0].size--;
		await update(opts);
		assert.equal((await readState(ready)).version, "0.13.0");
		assert.equal(installedVersion(join(dir, "Brozzle.app")), "0.13.0");
		// A restart installs it without asking GitHub, and so does a check while closed and offline.
		busy = false;
		await writeState(join(dir, "requests/restart.json"), { time: Date.now() });
		await update({ ...opts, get: offline });
		assert.equal(installedVersion(app), "0.13.0");
		assert.equal(opened, 2);
		await publish("0.14.0");
		busy = true;
		await update(opts);
		busy = false;
		await update({ ...opts, get: offline });
		assert.equal(installedVersion(app), "0.14.0");
		assert.equal(opened, 2);
		// A restart with nothing staged still reopens the app.
		await writeState(join(dir, "requests/restart.json"), { time: Date.now() });
		await update({ ...opts, get: offline });
		assert.equal(opened, 3);

		// Leaving Nightly invalidates a verified, staged preview, even while offline.
		const channel = join(dir, "nightly");
		await writeFile(channel, "");
		await publish("0.15.0-nightly.1");
		release.prerelease = true;
		busy = true;
		await update(opts);
		assert.equal((await readState(ready)).version, "0.15.0-nightly.1");
		await rm(channel);
		busy = false;
		await assert.rejects(update({ ...opts, get: offline }), /offline/);
		assert.equal(await readState(ready), undefined);
		assert.equal(installedVersion(app), "0.14.0");
	},
);
