"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function markDesktop() {
  if (document.documentElement) document.documentElement.classList.add("ribbon-desktop");
}
markDesktop();
document.addEventListener("DOMContentLoaded", markDesktop);

contextBridge.exposeInMainWorld("Capacitor", {
  isNativePlatform: () => true,
  isPluginAvailable: (name) => name === "RibbonLan",
  nativePromise: (plugin, method, options) => {
    if (plugin !== "RibbonLan") return Promise.reject(new Error("Unknown plugin"));
    return ipcRenderer.invoke("ribbon-lan", method, options || {});
  },
  addListener: (plugin, event, cb) => {
    if (plugin !== "RibbonLan" || typeof cb !== "function") {
      return Promise.resolve({ remove: async () => {} });
    }
    const channel = "lan:" + event;
    const handler = (_evt, data) => cb(data);
    ipcRenderer.on(channel, handler);
    return Promise.resolve({
      remove: async () => {
        ipcRenderer.removeListener(channel, handler);
      },
    });
  },
});
