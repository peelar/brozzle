import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } from "electron";
import { desktopSpeech } from "./speech.js";
import { desktopUpdates } from "./updates.js";
import { startLocal } from "./local.js";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const sandbox = { sandbox: true, contextIsolation: true, nodeIntegration: false };
let updates;
let setupWindow;
let studioWindow;
let local;
let quitting = false;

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

function studioAddress(address) {
	const url = URL.parse(address);
	if (url && url.href === `${url.origin}/`) {
		const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.protocol === "https:" || (loopback && url.protocol === "http:")) return url;
	}
	throw new Error("Use an HTTPS studio address or HTTP on localhost. Enter the origin without credentials or a path.");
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
		width: 580,
		height: 570,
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
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	void win.loadFile(join(import.meta.dirname, "setup.html"), { query: { address, error } });
}

function openStudio(studio, checked = false, embedded = false) {
	const win = new BrowserWindow({
		title: "Brozzle",
		width: 1280,
		height: 850,
		webPreferences: {
			...sandbox,
			preload: join(import.meta.dirname, "update-preload.cjs"),
			additionalArguments: [`--brozzle-version=${app.getVersion()}`],
		},
	});
	updates.attach(win);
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
			if (win.isDestroyed() || error.code === "ERR_ABORTED") return;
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
					{ label: "Design Library", click: () => void show("/designs") },
					{ label: "Prints", click: () => void show("/prints") },
					{ type: "separator" },
					...desktopSpeech(win, onStudio),
					{ label: "Change Studio…", click: () => showSetup(embedded ? "" : studio.origin) },
					{
						label: "Copy Studio Page Link",
						click: () => {
							if (win.isDestroyed()) return;
							const url = contents.getURL();
							if (onStudio(url)) void clipboard.writeText(url).catch((error) => console.error("Couldn’t copy the studio link:", error));
						},
					},
					// The page with the code that signs in a phone or another computer.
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
			{ role: "windowMenu" },
		]),
	);
	void show("/");
}

if (!app.requestSingleInstanceLock()) app.quit();
else
	app
		.whenReady()
		.then(async () => {
			updates = desktopUpdates();
			let connecting = false;
			ipcMain.handle("setup:connect", async (event, address) => {
				const win = setupWindow;
				if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || (address !== null && typeof address !== "string"))
					return "Open Brozzle’s setup window to change studios.";
				if (connecting) return "Brozzle is already checking a studio.";
				connecting = true;
				const embedded = address === null;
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
					if (win.isDestroyed()) return;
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
					if (win.isDestroyed()) return;
					openStudio(studio, true, embedded);
					win.close();
					if (!embedded) await stopLocal();
				} finally {
					connecting = false;
				}
			});

			const override = app.commandLine.getSwitchValue("studio") || process.env.BROZZLE_STUDIO_URL;
			const studio = override ? studioAddress(override) : await savedStudio();
			if (studio) openStudio(studio);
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
