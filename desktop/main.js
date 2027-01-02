import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } from "electron";
import { followNotices } from "./notices.js";
import { desktopSpeech } from "./speech.js";
import { desktopUpdates } from "./updates.js";
import { startLocal } from "./local.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const sandbox = { sandbox: true, contextIsolation: true, nodeIntegration: false };
let updates;
let setupWindow;
let studioWindow;
let local;
let quitting = false;
/** The studio on another computer the window shows, or null for this Mac's. */
let uses = null;
/** Stops following the notifications of the studio the window shows. */
let stopNotices = () => {};

async function localAddress() {
	local ??= startLocal((url) => {
		local = undefined;
		if (quitting || !studioWindow || !studioWindow.webContents.getURL().startsWith(url.origin + "/")) return;
		showSetup("", "The studio on this Mac stopped. Start it again to resume your work.");
		studioWindow.close();
	}).catch((error) => {
		local = undefined;
		throw error;
	});
	return (await local).url;
}

async function stopLocal() {
	const running = local;
	local = undefined;
	if (running)
		await running.then(
			(host) => host.stop(),
			() => {},
		);
}

app.on("before-quit", (event) => {
	if (quitting || !local) return;
	event.preventDefault();
	quitting = true;
	void stopLocal().finally(() => app.quit());
});
app.on("second-instance", () => (setupWindow ?? studioWindow)?.focus());

/** A studio's address, or the sign-in link a studio made (`brozzle pair`, or Connect a device), which also signs the app in. */
function studioAddress(address) {
	const url = URL.parse(address);
	const link = url?.pathname === "/login" && /^#code=[\w-]+$/.test(url.hash) && !url.search;
	if (url && !url.username && !url.password && (url.href === `${url.origin}/` || link)) {
		const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.protocol === "https:" || (loopback && url.protocol === "http:")) return url;
	}
	throw new Error("Enter the studio’s HTTPS address, or the sign-in link it showed.");
}

const studioData = () => join(app.getPath("userData"), "studio");
const SERVER_DOCS = "https://github.com/peelar/brozzle/blob/main/docs/server.md";

/** Packs this Mac's studio into one file, for a studio on another computer to move in (`brozzle import`). A studio that runs stops for it, and starts again. */
async function packStudio(filePath) {
	const running = !!local;
	// Stopped, so that its databases are complete on disk.
	await stopLocal();
	let failed;
	try {
		await promisify(execFile)("/usr/bin/tar", ["-czf", filePath, "-C", studioData(), "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
		await chmod(filePath, 0o600);
	} catch (error) {
		failed = error;
	}
	if (running) {
		try {
			openStudio(await localAddress(), true, true);
		} catch (error) {
			showSetup("", error.message);
		}
	}
	if (failed) throw failed;
}

async function exportStudio(win) {
	const { canceled, filePath } = await dialog.showSaveDialog(win, {
		title: "Export This Mac’s Studio",
		defaultPath: join(app.getPath("downloads"), "brozzle-studio.tar.gz"),
		buttonLabel: "Export",
		message: "The studio stops for a moment while it is packed. The file holds your printers’ access codes and AI sign-in, so keep it private.",
	});
	if (canceled || !filePath) return;
	try {
		await packStudio(filePath);
	} catch (error) {
		return dialog.showErrorBox("Brozzle couldn’t export the studio", error.message);
	}
	const command = `curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- ${filePath.split("/").pop()}`;
	const { response } = await dialog.showMessageBox({
		message: "Exported this Mac’s studio",
		detail: `Copy ${filePath.split("/").pop()} to the computer that will run the studio, and run this there:\n\n${command}\n\nThen choose Studio → Change Studio… here and paste the sign-in link it shows. This Mac keeps its own copy.`,
		buttons: ["Done", "Copy Command", "Show File"],
		defaultId: 1,
	});
	if (response === 1) void clipboard.writeText(command).catch((error) => console.error("Couldn’t copy the command:", error));
	if (response === 2) shell.showItemInFolder(filePath);
}

const preferenceFile = () => join(app.getPath("userData"), "studio-url");

async function savedStudio() {
	try {
		return studioAddress((await readFile(preferenceFile(), "utf8")).trim());
	} catch {
		return undefined;
	}
}

async function checkStudio(studio) {
	const health = await session.defaultSession.fetch(new URL("/api/health", studio).href, {
		redirect: "error",
		cache: "no-store",
		signal: AbortSignal.timeout(8_000),
	});
	if (!health.ok || typeof (await health.json())?.signedIn !== "boolean") throw new Error("Expected a self-hosted studio");
}

function showSetup(address = "", error = "") {
	if (setupWindow) return setupWindow.focus();
	const win = new BrowserWindow({
		title: "Set up Brozzle",
		// Tall enough for the page with an error on it, below the title bar.
		useContentSize: true,
		width: 580,
		height: 740,
		minWidth: 420,
		minHeight: 450,
		backgroundColor: "#f6f3e9",
		webPreferences: {
			...sandbox,
			partition: "brozzle-setup",
			preload: join(import.meta.dirname, "setup-preload.cjs"),
		},
	});
	setupWindow = win;
	win.on("closed", () => {
		setupWindow = undefined;
	});
	win.webContents.on("will-frame-navigate", (event) => event.preventDefault());
	win.webContents.on("will-redirect", (event) => event.preventDefault());
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (url === SERVER_DOCS) void shell.openExternal(url);
		return { action: "deny" };
	});
	void win.loadFile(join(import.meta.dirname, "setup.html"), { query: { address, error } });
}

function openStudio(studio, checked = false, embedded = false, first = "/") {
	const win = new BrowserWindow({
		title: "Brozzle",
		width: 1280,
		height: 850,
		webPreferences: {
			...sandbox,
			preload: join(import.meta.dirname, "update-preload.cjs"),
			additionalArguments: [`--brozzle-version=${app.getVersion()}`, ...(updates.supported ? ["--brozzle-release-channel"] : [])],
		},
	});
	updates.attach(win);
	uses = embedded ? null : studio.origin;
	const previous = studioWindow;
	studioWindow = win;
	previous?.close();
	win.on("closed", () => {
		if (studioWindow === win) studioWindow = undefined;
	});
	const { webContents: contents } = win;
	const onStudio = (address) => {
		const url = URL.parse(address);
		return url?.protocol === studio.protocol && url.origin === studio.origin && !url.username && !url.password;
	};
	// This Mac's own studio needs no login: the app gets a code from its server and signs the window in.
	// When that just happened and didn't hold, the login page says what else to do.
	let loggedInAt = -Infinity;
	const logIn = async (path) => {
		loggedInAt = performance.now();
		const host = await local;
		if (!host || win.isDestroyed()) return;
		const address = await host.login(path);
		if (!win.isDestroyed()) await win.loadURL(address);
	};
	const needsLogin = ({ url, isMainFrame }) => embedded && isMainFrame && new URL(url).pathname === "/login" && performance.now() - loggedInAt > 10_000;
	const restrictNavigation = (event) => {
		if (onStudio(event.url) && needsLogin(event)) {
			event.preventDefault();
			return void logIn(new URL(event.url).searchParams.get("next") ?? "/").catch((error) => console.error(error.message));
		}
		if (onStudio(event.url) || (!event.isMainFrame && event.url === "about:blank")) return;
		event.preventDefault();
	};
	contents.on("will-frame-navigate", restrictNavigation);
	contents.on("will-redirect", restrictNavigation);

	const permitted = (source, permission, address, audioOnly) =>
		source === contents && onStudio(address) && (permission === "clipboard-sanitized-write" || (permission === "media" && audioOnly));
	contents.session.setPermissionCheckHandler((source, permission, address, details) =>
		permitted(source, permission, address, details.mediaType === "audio" && details.isMainFrame),
	);
	contents.session.setPermissionRequestHandler((source, permission, reply, details) =>
		reply(permitted(source, permission, details.requestingUrl, details.isMainFrame && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio")),
	);

	/** The address for a browser on this Mac, which isn't signed in to the studio yet. */
	const forBrowser = async (address) => {
		if (!embedded || !onStudio(address)) return address;
		const { pathname, search } = new URL(address);
		return (await local).login(pathname + search);
	};

	let externalPrompt = false;
	async function offerBrowser(address) {
		const url = URL.parse(address);
		if (!url || url.username || url.password || (!onStudio(address) && url.protocol !== "https:") || externalPrompt) return;
		externalPrompt = true;
		try {
			const { response } = await dialog.showMessageBox(win, {
				message: "Open this link in your browser?",
				detail: url.origin,
				buttons: ["Cancel", "Open in Browser"],
				defaultId: 0,
				cancelId: 0,
			});
			if (response === 1) await shell.openExternal(await forBrowser(url.href));
		} finally {
			externalPrompt = false;
		}
	}
	// The studio opens its pictures, pages and files in this window, so a new window is only ever another site's, or an older studio's.
	contents.setWindowOpenHandler(({ url }) => {
		void offerBrowser(url).catch((error) => console.error(error.message));
		return { action: "deny" };
	});

	let connected = checked;
	const show = async (path) => {
		if (win.isDestroyed()) return;
		const address = new URL(path, studio);
		try {
			if (!connected) await checkStudio(studio);
			if (win.isDestroyed()) return;
			await win.loadURL(address.href);
			connected = true;
		} catch (error) {
			// Cancelling the redirect to the login page, to sign the window in instead, fails the load (ERR_FAILED).
			if (win.isDestroyed() || error.code === "ERR_ABORTED" || performance.now() - loggedInAt < 10_000) return;
			const { response } = await dialog.showMessageBox(win, {
				type: "warning",
				message: "Brozzle couldn’t open your studio",
				detail: embedded ? "Try opening the studio on this Mac again." : `Check that ${studio.origin} is a reachable self-hosted Brozzle studio.`,
				buttons: ["Close", "Try Again", "Change Studio…"],
				defaultId: 1,
				cancelId: 0,
			});
			if (win.isDestroyed()) return;
			if (response === 1) return show(path);
			if (response === 2) showSetup(embedded ? "" : studio.origin);
			win.close();
		}
	};

	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			...(process.platform === "darwin" ? [updates.menu()] : []),
			{
				label: "Studio",
				submenu: [
					{ label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => void show("/") },
					{ label: "Open a Design…", accelerator: "CmdOrCtrl+O", click: () => void show("/open") },
					{ label: "Projects", click: () => void show("/projects") },
					{ label: "Prints", click: () => void show("/prints") },
					{ type: "separator" },
					...desktopSpeech(win, onStudio),
					{ label: "Change Studio…", click: () => showSetup(embedded ? "" : studio.origin) },
					...(embedded
						? [
								{
									label: "Export This Mac’s Studio…",
									click: () => void exportStudio(win).catch((error) => dialog.showErrorBox("Brozzle couldn’t export the studio", error.message)),
								},
							]
						: []),
					{
						label: "Copy Studio Page Link",
						click: () => {
							if (win.isDestroyed()) return;
							const url = contents.getURL();
							if (onStudio(url)) void clipboard.writeText(url).catch((error) => console.error("Couldn’t copy the studio link:", error));
						},
					},
					{ label: "Connect a Device", click: () => void show("/connect") },
					{
						label: "Open Page in Browser",
						click: () => {
							if (win.isDestroyed()) return;
							const url = contents.getURL();
							if (onStudio(url))
								void forBrowser(url)
									.then((address) => shell.openExternal(address))
									.catch((error) => console.error(error.message));
						},
					},
				],
			},
			{ role: "editMenu" },
			{ label: "View", submenu: [{ role: "reload" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
			{
				label: "History",
				submenu: [
					{
						label: "Back",
						accelerator: "CmdOrCtrl+[",
						click: (_, focused) => {
							if (focused === win && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
						},
					},
					{
						label: "Forward",
						accelerator: "CmdOrCtrl+]",
						click: (_, focused) => {
							if (focused === win && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
						},
					},
				],
			},
			{ role: "windowMenu" },
		]),
	);
	// The studio's notifications go on with the window closed. A click shows their page, in a new window if need be.
	stopNotices();
	const open = (path) => {
		if (win.isDestroyed()) return openStudio(studio, true, embedded, path);
		win.show();
		win.focus();
		void show(path);
	};
	// Pause on a notification is the person's click, sent as the Printing page's Pause would be, from the signed-in window.
	const pause = (alert) => {
		if (win.isDestroyed() || !onStudio(contents.getURL())) return open("/prints");
		void contents
			.executeJavaScript(
				`fetch("/api/alerts/pause", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: ${JSON.stringify(alert)} }) }).then((r) => r.ok)`,
			)
			.then((paused) => paused || open("/prints"))
			.catch(() => open("/prints"));
	};
	stopNotices = followNotices(studio.origin, open, pause);
	void show(first);
}

let connecting = false;
/** Points the app at a studio and opens it, for the setup window and `brozzle use`. Null is this Mac's own. Says what went wrong. */
async function useStudio(address, setup) {
	if (connecting) return "Brozzle is already checking a studio.";
	connecting = true;
	const embedded = address === null;
	const abandoned = () => setup?.isDestroyed();
	try {
		let studio;
		try {
			studio = embedded ? await localAddress() : studioAddress(address.trim());
		} catch (error) {
			return error.message;
		}
		if (!embedded) {
			try {
				await checkStudio(studio);
			} catch {
				return "Brozzle couldn’t reach a self-hosted studio at this address. Check the address and try again.";
			}
		}
		if (abandoned()) return;
		const file = preferenceFile();
		try {
			if (embedded) await rm(file, { force: true });
			else {
				const pending = `${file}.${process.pid}.tmp`;
				await writeFile(pending, studio.origin, { mode: 0o600 });
				await rename(pending, file);
			}
		} catch {
			return "Brozzle couldn’t save the studio address on this Mac.";
		}
		if (abandoned()) return;
		openStudio(new URL(studio.origin), true, embedded, studio.pathname + studio.hash);
		setupWindow?.close();
		if (!embedded) await stopLocal();
	} finally {
		connecting = false;
	}
}

/** What `brozzle` asks the running app. */
async function answer({ command, address, file }) {
	if (command === "status") return { uses, window: studioWindow ? "studio" : setupWindow ? "setup" : "none" };
	if (command === "use" && (address === null || typeof address === "string")) {
		const error = await useStudio(address);
		return error ? { error } : { uses };
	}
	if (command === "export" && typeof file === "string" && file.startsWith("/")) {
		if (!existsSync(join(studioData(), "accounts.sqlite"))) return { error: "This Mac has no studio to export yet." };
		await packStudio(file);
		return { file };
	}
	if (command === "pair") return pairFromWindow();
	return { error: "This Brozzle doesn’t know that command. Update it." };
}

/**
 * A sign-in link for the studio on another computer that the window shows, made by the window itself, as Connect a
 * device makes one: only a device that is signed in gets one. For this Mac's studio, brozzle makes it.
 */
async function pairFromWindow() {
	if (!uses) return { uses: null };
	const win = studioWindow;
	const showing = win && !win.isDestroyed() && URL.parse(win.webContents.getURL())?.origin === uses;
	if (!showing) return { error: `Brozzle isn’t showing ${uses}. Open it with brozzle use ${uses}, then run brozzle pair again.`, uses };
	const { status, body } = await win.webContents.executeJavaScript(
		`fetch("/access/new-code", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
			.then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }))`,
	);
	if (status === 401) return { error: "signed-out", uses };
	const link = URL.parse(typeof body?.link === "string" ? body.link : "");
	if (status !== 200 || !link || link.pathname !== "/login" || !/^#code=[\w-]+$/.test(link.hash))
		return { error: `${uses} didn’t make a link: ${String(body?.error ?? `it answered ${status}`).replace(/\.$/, "")}.`, uses };
	return { uses, link: link.href };
}

/** `brozzle` on this Mac reaches the app over a socket only this user can open. */
function listenForCommands() {
	const path = join(app.getPath("userData"), "cli.sock");
	const server = createServer({ allowHalfOpen: true }, (socket) => {
		let question = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk) => (question += chunk));
		socket.on(
			"end",
			() =>
				void Promise.resolve()
					.then(() => answer(JSON.parse(question)))
					.catch((error) => ({ error: error.message }))
					.then((reply) => socket.end(JSON.stringify(reply))),
		);
		socket.on("error", () => {});
	});
	// This app holds the single-instance lock, so a socket left there is from one that crashed.
	void rm(path, { force: true })
		.then(() => server.listen(path, () => void chmod(path, 0o600)))
		.catch((error) => console.error("Couldn’t listen for the brozzle command:", error.message));
	app.on("will-quit", () => server.close());
}

/**
 * As T3 Code does, the first launch puts the brozzle command on PATH, quietly, and leaves one that is there already
 * alone. Only once: the person may remove it, and it stays removed.
 */
async function installCommand() {
	const marker = join(app.getPath("userData"), "cli-first-launch");
	if (!app.isPackaged || existsSync(marker)) return;
	await writeFile(marker, "");
	const run = promisify(execFile);
	// An app opened from the Finder has a short PATH. A terminal has the one the login shell makes.
	const { stdout: path } = await run(userInfo().shell || "/bin/zsh", ["-lc", 'printf %s "$PATH"'], { timeout: 10_000 }).catch(() => ({ stdout: "" }));
	const { stdout } = await run(join(process.resourcesPath, "studio/bin/brozzle"), ["install", "--json"], {
		env: { ...process.env, PATH: path || process.env.PATH },
		timeout: 30_000,
	}).catch((error) => ({ stdout: error.stdout ?? JSON.stringify({ error: error.message }) }));
	console.log("brozzle install:", stdout.trim());
}

if (!app.requestSingleInstanceLock()) app.quit();
else
	app
		.whenReady()
		.then(async () => {
			updates = desktopUpdates();
			ipcMain.handle("setup:connect", (event, address) => {
				const win = setupWindow;
				if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || (address !== null && typeof address !== "string"))
					return "Open Brozzle’s setup window to change studios.";
				return useStudio(address, win);
			});
			// The studio's Devices page offers what Studio → Change Studio… does.
			ipcMain.on("studio:change", (event) => {
				const win = studioWindow;
				if (win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) showSetup(uses ?? "");
			});
			listenForCommands();
			void installCommand().catch((error) => console.error("Couldn’t install the brozzle command:", error.message));

			const override = app.commandLine.getSwitchValue("studio") || process.env.BROZZLE_STUDIO_URL;
			const studio = override ? studioAddress(override) : await savedStudio();
			// A sign-in link from `brozzle use` or `--studio` signs the app in.
			if (studio) openStudio(new URL(studio.origin), false, false, studio.pathname + studio.hash);
			// The first time, the person chooses where the studio runs. A Mac that has one keeps using it.
			else if (!existsSync(studioData())) showSetup();
			else {
				try {
					const address = await localAddress();
					if (!quitting) openStudio(address, true, true);
				} catch (error) {
					if (!quitting) showSetup("", error.message);
				}
			}
		})
		.catch((error) => {
			dialog.showErrorBox("Brozzle couldn’t start", error.message);
			app.exit(1);
		});
