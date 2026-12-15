import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DEFAULT_STUDIO = "http://localhost:8080";
const SETUP_GUIDE = "https://github.com/peelar/brozzle#run-it-from-source";
const sandbox = { sandbox: true, contextIsolation: true, nodeIntegration: false };
let setupWindow;
let studioWindow;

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

function showSetup(address = DEFAULT_STUDIO) {
	if (setupWindow) return setupWindow.focus();
	const win = new BrowserWindow({
		title: "Set up Brozzle",
		width: 580,
		height: 510,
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
	win.on("closed", () => { setupWindow = undefined; });
	win.webContents.on("will-frame-navigate", (event) => event.preventDefault());
	win.webContents.on("will-redirect", (event) => event.preventDefault());
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (url === SETUP_GUIDE) void shell.openExternal(url).catch((error) => console.error(error.message));
		return { action: "deny" };
	});
	void win.loadFile(join(import.meta.dirname, "setup.html"), { query: { address } });
}

function openStudio(studio, checked = false) {
	const win = new BrowserWindow({
		title: "Brozzle",
		width: 1280,
		height: 850,
		webPreferences: sandbox,
	});
	const previous = studioWindow;
	studioWindow = win;
	previous?.close();
	win.on("closed", () => { if (studioWindow === win) studioWindow = undefined; });
	const { webContents: contents } = win;
	const onStudio = (address) => {
		const url = URL.parse(address);
		return url?.protocol === studio.protocol && url.origin === studio.origin && !url.username && !url.password;
	};
	const restrictNavigation = (event) => {
		if (onStudio(event.url) || (!event.isMainFrame && event.url === "about:blank")) return;
		event.preventDefault();
	};
	contents.on("will-frame-navigate", restrictNavigation);
	contents.on("will-redirect", restrictNavigation);

	const clipboardWrite = (requestingContents, permission, address) =>
		requestingContents === contents && permission === "clipboard-sanitized-write" && onStudio(address);
	contents.session.setPermissionCheckHandler(clipboardWrite);
	contents.session.setPermissionRequestHandler((requestingContents, permission, reply, { requestingUrl }) =>
		reply(clipboardWrite(requestingContents, permission, requestingUrl)),
	);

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
			if (response === 1) await shell.openExternal(url.href);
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
				detail: `Check that ${studio.origin} is a reachable self-hosted Brozzle studio.`,
				buttons: ["Close", "Try Again", "Change Studio…"],
				defaultId: 1,
				cancelId: 0,
			});
			if (win.isDestroyed()) return;
			if (response === 1) return show(path);
			if (response === 2) showSetup(studio.origin);
			win.close();
		}
	};

	Menu.setApplicationMenu(Menu.buildFromTemplate([
		...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
		{
			label: "Studio",
			submenu: [
				{ label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => void show("/") },
				{ label: "Open a Design…", accelerator: "CmdOrCtrl+O", click: () => void show("/open") },
				{ label: "Design Library", click: () => void show("/designs") },
				{ label: "Prints", click: () => void show("/prints") },
				{ type: "separator" },
				{ label: "Change Studio…", click: () => showSetup(studio.origin) },
				{
					label: "Copy Studio Page Link",
					click: () => {
						if (win.isDestroyed()) return;
						const url = contents.getURL();
						if (onStudio(url)) clipboard.writeText(url);
					},
				},
				{
					label: "Open Page in Browser",
					click: () => {
						if (win.isDestroyed()) return;
						const url = contents.getURL();
						if (onStudio(url)) void shell.openExternal(url).catch((error) => console.error(error.message));
					},
				},
			],
		},
		{ role: "editMenu" },
		{ label: "View", submenu: [{ role: "reload" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
		{ role: "windowMenu" },
	]));
	void show("/");
}

app.whenReady().then(async () => {
	let connecting = false;
	ipcMain.handle("setup:connect", async (event, address) => {
		const win = setupWindow;
		if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || typeof address !== "string")
			return "Open Brozzle’s setup window to change studios.";
		if (connecting) return "Brozzle is already checking a studio.";
		let studio;
		try {
			studio = studioAddress(address.trim());
		} catch (error) {
			return error.message;
		}
		connecting = true;
		try {
			try {
				await checkStudio(studio);
			} catch {
				return "Brozzle couldn’t reach a self-hosted studio at this address. Check the address and try again.";
			}
			if (win.isDestroyed()) return;
			const file = preferenceFile();
			const pending = `${file}.${process.pid}.tmp`;
			try {
				await writeFile(pending, studio.origin, { mode: 0o600 });
				await rename(pending, file);
			} catch {
				return "Brozzle couldn’t save the studio address on this Mac.";
			}
			if (win.isDestroyed()) return;
			openStudio(studio, true);
			win.close();
		} finally {
			connecting = false;
		}
	});

	const override = app.commandLine.getSwitchValue("studio") || process.env.BROZZLE_STUDIO_URL;
	const studio = override ? studioAddress(override) : await savedStudio();
	if (studio) openStudio(studio);
	else showSetup();
}).catch((error) => {
	dialog.showErrorBox("Brozzle couldn’t start", error.message);
	app.exit(1);
});
