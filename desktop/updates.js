import { app, dialog, ipcMain, shell } from "electron";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { agentConfig, label, newer, readState } from "./update.mjs";

const releases = "https://github.com/peelar/brozzle/releases/latest";

export function desktopUpdates() {
	const home = app.getPath("home");
	const bundle = resolve(process.execPath, "../../..");
	const dir = join(app.getPath("userData"), "updates");
	const plist = join(home, "Library/LaunchAgents", label + ".plist");
	const disabled = join(dir, "disabled");
	const domain = "gui/" + process.getuid?.();
	const job = domain + "/" + label;
	const supported =
		app.isPackaged &&
		app.getPath("userData") === join(app.getPath("appData"), "Brozzle") &&
		["/Applications/Brozzle.app", join(home, "Applications/Brozzle.app")].includes(bundle);
	let win;
	let ready = "";
	let checking = 0;
	let restarting = false;
	let prompting = false;
	const launchctl = (...args) => execFileSync("/bin/launchctl", args, { stdio: "ignore", timeout: 5000 });
	const notify = (message) => dialog.showMessageBox({ message, buttons: ["OK"] });

	function register() {
		const config = JSON.stringify(agentConfig(bundle, dir));
		const xml = execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", "--", "-"], { input: config, encoding: "utf8" });
		if (existsSync(plist) && readFileSync(plist, "utf8") === xml) {
			try {
				launchctl("print", job);
				return;
			} catch {
				/* Load it again after a logout or failed registration. */
			}
		}
		mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
		writeFileSync(plist, xml, { mode: 0o600 });
		try {
			launchctl("bootout", job);
		} catch {
			/* First install. */
		}
		launchctl("bootstrap", domain, plist);
	}

	async function refresh() {
		const staged = await readState(join(dir, "ready.json"));
		ready = !existsSync(disabled) && newer(staged?.version, app.getVersion()) ? staged.version : "";
		if (win && !win.isDestroyed()) win.webContents.send("updates:ready", ready);
		if (checking) {
			const result = await readState(join(dir, "result.json"));
			if (result?.time >= checking && checking) {
				checking = 0;
				if (ready && result.ok) void restart();
				else void notify(result.ok ? "Brozzle is up to date." : "Couldn’t check for updates. Check your connection and try again.");
			}
		}
	}

	async function restart() {
		if (!ready || prompting || restarting) return;
		prompting = true;
		const { response } = await dialog.showMessageBox({
			message: `Restart for Brozzle v${ready}?`,
			detail: "Save your edits first. The local studio will stop briefly and reopen with your data.",
			buttons: ["Restart and Update", "Later"],
			defaultId: 1,
			cancelId: 1,
		});
		prompting = false;
		if (response !== 0 || !ready) return;
		restarting = true;
		app.quit();
	}

	if (supported) {
		mkdirSync(join(dir, "requests"), { recursive: true, mode: 0o700 });
		if (!existsSync(disabled)) {
			try {
				register();
			} catch {
				console.warn("Automatic updates unavailable. Use Check for Updates to retry.");
			}
		}
		watch(dir, { persistent: false }, (_, file) => {
			if (file === "ready.json" || file === "result.json") void refresh();
		});
		void refresh();
		app.on("will-quit", () => {
			if (!restarting || !ready) return;
			try {
				try {
					// The job may be downloading a newer version. The restart doesn't wait for it.
					launchctl("kill", "TERM", job);
				} catch {
					/* It isn't running. */
				}
				const pending = join(dir, "restart.tmp");
				writeFileSync(pending, JSON.stringify({ time: Date.now() }), { mode: 0o600 });
				renameSync(pending, join(dir, "requests/restart.json"));
				try {
					launchctl("kickstart", job);
				} catch {
					/* launchd also watches the queue. */
				}
			} catch {
				dialog.showErrorBox("Couldn’t request a restart", "Reopen Brozzle manually to continue.");
			}
		});
	}

	ipcMain.on("updates:restart", (event) => {
		if (win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) void restart();
	});

	function check() {
		if (!supported || existsSync(disabled)) return shell.openExternal(releases);
		if (ready) return restart();
		if (checking && Date.now() - checking < 30 * 60_000) return notify("Brozzle is checking for updates.");
		try {
			checking = Date.now();
			register();
			launchctl("kickstart", job);
		} catch {
			checking = 0;
			void notify("Couldn’t start the updater. Check that Brozzle is installed in Applications.");
		}
	}

	return {
		attach(window) {
			win = window;
			win.webContents.on("did-finish-load", () => {
				if (supported && win === window) void refresh();
			});
		},
		menu() {
			return {
				label: app.name,
				submenu: [
					{ role: "about" },
					{ label: "Check for Updates…", click: check },
					{
						label: "Automatically Check for Updates",
						type: "checkbox",
						enabled: supported,
						checked: supported && !existsSync(disabled),
						click: (item) => {
							try {
								if (item.checked) {
									rmSync(disabled, { force: true });
									register();
								} else {
									writeFileSync(disabled, "");
									rmSync(plist, { force: true });
									try {
										launchctl("bootout", job);
									} catch {
										/* Already stopped. */
									}
								}
								void refresh();
							} catch {
								item.checked = !existsSync(disabled);
								void notify("Couldn’t change the automatic update setting.");
							}
						},
					},
					{ type: "separator" },
					{ role: "services" },
					{ type: "separator" },
					{ role: "hide" },
					{ role: "hideOthers" },
					{ role: "unhide" },
					{ type: "separator" },
					{ role: "quit" },
				],
			};
		},
	};
}
