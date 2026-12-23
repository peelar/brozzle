import { app, dialog } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const file = "cohere-transcribe-2.0-Q8_0.gguf";
const url = "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/" + file;
const digest = "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca";
const folder = join(app.getPath("home"), "Library/Caches/Brozzle");
const model = join(folder, file);
const helper = join(app.isPackaged ? process.resourcesPath : join(import.meta.dirname, "dist"), "speech", "cohere");
const disabled = join(app.getPath("userData"), "use-whisper");
let downloading;
let verified;
let invalid = false;
let asking = false;
/** Reading the model from disk took up to 8 s of a recording. It stays loaded this long after the last one. */
const IDLE_MS = 10 * 60_000;
let engine;

/** The helper with the model loaded. Its first answer says it is ready; each later one answers a recording, in order. */
function start() {
	const child = spawn(helper, [model], { env: {}, stdio: ["pipe", "pipe", "ignore"] });
	const started = { child, answers: [() => {}], idle: undefined };
	let buffer = Buffer.alloc(0);
	child.stdout.on("data", (chunk) => {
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

function keep(current) {
	clearTimeout(current.idle);
	current.idle = setTimeout(() => current.child.stdin.end(), IDLE_MS).unref();
	return current;
}

async function verify(path) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(path), hash);
	invalid = hash.digest("hex") !== digest;
	if (invalid) throw new Error("Unexpected speech model");
	verified = (await stat(path)).mtimeMs;
}

async function download(win) {
	const pending = model + ".partial";
	try {
		await mkdir(folder, { recursive: true, mode: 0o700 });
		await rm(pending, { force: true });
		const response = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
		if (!response.ok || !response.body) throw new Error("Model unavailable");
		let bytes = 0;
		let lastUpdate = 0;
		const size = Number(response.headers.get("content-length"));
		await pipeline(
			response.body,
			async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					if (bytes > 2_500_000_000) throw new Error("Unexpected model size");
					if (!win.isDestroyed() && Date.now() - lastUpdate > 250) {
						win.setProgressBar(size ? bytes / size : 2);
						lastUpdate = Date.now();
					}
					yield chunk;
				}
			},
			createWriteStream(pending, { flags: "wx", mode: 0o600 }),
		);
		await verify(pending);
		await rename(pending, model);
		await rm(disabled, { force: true });
	} finally {
		if (!win.isDestroyed()) win.setProgressBar(-1);
		await rm(pending, { force: true });
	}
}

export function desktopSpeech(win, onStudio) {
	if (process.platform !== "darwin" || process.arch !== "arm64" || !existsSync(helper)) return [];
	const contents = win.webContents;
	const trusted = (event) => event.senderFrame === contents.mainFrame && onStudio(contents.getURL());
	const install = async () => {
		if (asking || downloading || win.isDestroyed()) return;
		asking = true;
		try {
			const { response } = await dialog.showMessageBox(win, {
				message: "Download Cohere Transcribe 2 for dictation?",
				detail: "The 2.35 GB model runs on this Mac. Brozzle uses Whisper while it downloads. Audio stays on this device with either model.",
				buttons: ["Download", "Use Whisper"],
				defaultId: 0,
				cancelId: 1,
			});
			if (response !== 0) return await writeFile(disabled, "");
			downloading = download(win);
			await downloading;
		} catch {
			await writeFile(disabled, "").catch(() => {});
			if (!win.isDestroyed())
				void dialog.showMessageBox(win, {
					message: "Couldn’t install Cohere Transcribe 2",
					detail: "Whisper remains available. Check your connection and free space, then retry from the Studio menu.",
				});
		} finally {
			asking = false;
			downloading = undefined;
		}
	};

	let active;
	const cancel = () => active?.abort();
	contents.on("did-start-navigation", (details) => {
		if (details.isMainFrame && !details.isSameDocument) cancel();
	});
	contents.once("destroyed", cancel);
	contents.ipc.handle("speech:prepare", async (event) => {
		if (!trusted(event) || downloading || existsSync(disabled) || invalid || !existsSync(model)) return false;
		if ((await stat(model)).mtimeMs !== verified) await verify(model).catch(() => {});
		if (invalid) return false;
		keep((engine ??= start()));
		return true;
	});
	contents.ipc.on("speech:cancel", (event) => {
		if (trusted(event)) cancel();
	});
	contents.ipc.handle("speech:transcribe", async (event, pcm) => {
		if (!trusted(event) || active || downloading || !(pcm instanceof ArrayBuffer) || !pcm.byteLength || pcm.byteLength % 4 || pcm.byteLength > 121 * 16000 * 4)
			return null;
		if (existsSync(disabled) || invalid) return null;
		if (!existsSync(model)) {
			void install();
			return null;
		}
		const controller = new AbortController();
		active = controller;
		try {
			if ((await stat(model)).mtimeMs !== verified) await verify(model);
			if (controller.signal.aborted) return null;
			const current = keep((engine ??= start()));
			return await new Promise((resolve) => {
				// The helper can't stop a recording halfway, so a cancelled one ends it.
				const stop = () => current.child.kill("SIGKILL");
				const timeout = setTimeout(stop, 120000);
				controller.signal.addEventListener("abort", stop, { once: true });
				current.answers.push((text) => {
					clearTimeout(timeout);
					controller.signal.removeEventListener("abort", stop);
					if (engine === current) keep(current);
					resolve(text === null ? null : text.trim());
				});
				const header = Buffer.alloc(4);
				header.writeUInt32LE(pcm.byteLength / 4);
				current.child.stdin.write(header);
				current.child.stdin.write(Buffer.from(pcm));
			});
		} catch {
			return null;
		} finally {
			active = undefined;
		}
	});
	return [
		{
			label: "Cohere Transcribe 2…",
			click: async () => {
				if (!existsSync(model) || invalid) return install();
				const { response } = await dialog.showMessageBox(win, {
					message: "Choose your local dictation model",
					buttons: ["Cohere Transcribe 2", "Whisper", "Cancel"],
					defaultId: 0,
					cancelId: 2,
				});
				if (response === 0) await rm(disabled, { force: true });
				if (response === 1) await writeFile(disabled, "");
			},
		},
	];
}
