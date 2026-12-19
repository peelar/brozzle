import { fork, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";

// Keep the renderer sandboxed. The server and its slicer run outside Electron,
// with no Electron flags, shell credentials or inherited printer configuration.
export async function startLocal(onStopped) {
	const root = app.isPackaged ? join(process.resourcesPath, "studio") : join(import.meta.dirname, "..");
	const data = join(app.getPath("userData"), "studio");
	await mkdir(data, { recursive: true, mode: 0o700 });
	const portFile = join(data, "port");
	const port = Number(await readFile(portFile, "utf8").catch(() => 0));
	const env = {
		HOME: app.getPath("home"),
		TMPDIR: app.getPath("temp"),
		PATH: app.isPackaged ? "/usr/bin:/bin:/usr/sbin:/sbin" : process.env.PATH,
		SOLIDCRAFT: app.isPackaged ? join(root, "solidcraft/solidcraft-cli") : process.env.SOLIDCRAFT,
		TAILSCALE: process.env.TAILSCALE,
		OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
		OPENAI_MODEL: process.env.OPENAI_MODEL,
		DATA_DIR: data,
		HOST: "127.0.0.1",
		BROZZLE_DESKTOP: "1",
		PORT: String(Number.isInteger(port) && port > 1023 && port <= 65535 ? port : 0),
	};
	const child = app.isPackaged
		? spawn(join(root, "bin/brozzle-studio"), [], { cwd: root, stdio: ["ignore", "inherit", "inherit", "ipc"], env })
		: fork(join(root, "src/server.ts"), [], { cwd: root, execPath: "node", execArgv: [], env });
	let stopping = false;
	/** Waiting for a login code from the server, in order. */
	const asked = [];
	const exited = new Promise((resolve) => child.once("close", resolve));
	const stop = async () => {
		stopping = true;
		child.kill("SIGTERM");
		const force = setTimeout(() => child.kill("SIGKILL"), 8000);
		await exited;
		clearTimeout(force);
	};
	try {
		const bound = await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error("Studio startup timed out.")), 30000);
			child.once("error", reject);
			child.once("close", () => {
				clearTimeout(timeout);
				reject(new Error("The local studio stopped during startup."));
			});
			child.on("message", (port) => {
				if (port?.code !== undefined) return asked.shift()?.(port.code);
				clearTimeout(timeout);
				if (Number.isInteger(port) && port > 1023 && port <= 65535) resolve(port);
				else reject(new Error("Invalid studio port."));
			});
		});
		await writeFile(portFile, String(bound), { mode: 0o600 });
		const url = new URL(`http://127.0.0.1:${bound}`);
		void exited.then(() => {
			if (!stopping) onStopped(url);
		});
		/** The address that signs a browser on this Mac in to the studio, once, and opens the page there. */
		const login = (path) =>
			new Promise((resolve, reject) => {
				asked.push((code) => {
					if (!code) return reject(new Error("The studio couldn’t sign this Mac in."));
					const page = new URL("/login", url);
					page.searchParams.set("next", path);
					page.hash = "code=" + code;
					resolve(page.href);
				});
				child.send("login-code", (error) => error && reject(error));
			});
		return { url, stop, login };
	} catch (error) {
		await stop();
		throw error;
	}
}
