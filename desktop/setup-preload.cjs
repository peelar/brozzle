const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("studioSetup", {
	connect: (address) => ipcRenderer.invoke("setup:connect", address),
});
