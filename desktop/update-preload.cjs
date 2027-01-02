// The isolated preload owns the button. The page gets no Node or update API.
const { contextBridge, ipcRenderer } = require("electron");
const version = process.argv.find((arg) => arg.startsWith("--brozzle-version="))?.slice("--brozzle-version=".length);
if (process.isMainFrame && version)
	contextBridge.exposeInMainWorld("brozzleDesktop", { version, changeStudio: true, releaseChannel: process.argv.includes("--brozzle-release-channel") });
// Only a person's click in Settings → Devices opens a native dialog. The page can't choose a release channel.
if (process.isMainFrame)
	window.addEventListener(
		"click",
		(event) => {
			if (!event.isTrusted || !(event.target instanceof Element)) return;
			if (event.target.closest("[data-desktop='change-studio']")) ipcRenderer.send("studio:change");
			if (event.target.closest("[data-desktop='release-channel']")) ipcRenderer.send("updates:channel");
		},
		true,
	);
if (process.isMainFrame && process.platform === "darwin" && process.arch === "arm64") {
	contextBridge.exposeInMainWorld("brozzleSpeech", {
		transcribe: (pcm) => ipcRenderer.invoke("speech:transcribe", pcm),
		cancel: () => ipcRenderer.send("speech:cancel"),
		prepare: () => ipcRenderer.invoke("speech:prepare"),
	});
}
let observer;
const buttons = new Map();
ipcRenderer.on("updates:ready", (_, version) => {
	observer?.disconnect();
	for (const button of buttons.values()) button.remove();
	buttons.clear();
	if (!version) return;
	function render() {
		for (const root of buttons.keys()) if (!root.isConnected) buttons.delete(root);
		for (const root of document.querySelectorAll(".side.rail, .side.menu, .studio-choice")) {
			if (buttons.get(root)?.parentNode === root) continue;
			const button = document.createElement("button");
			button.className = "button primary desktop-restart";
			button.textContent = "Restart for v" + version;
			button.addEventListener("click", (event) => {
				if (event.isTrusted) ipcRenderer.send("updates:restart");
			});
			root.append(button);
			buttons.set(root, button);
		}
	}
	observer = new MutationObserver(render);
	observer.observe(document.body, { childList: true, subtree: true });
	render();
});
