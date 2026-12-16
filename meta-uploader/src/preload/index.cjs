const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("metaUploader", {
  getDefaults: () => ipcRenderer.invoke("get-defaults"),
  listProfiles: () => ipcRenderer.invoke("list-profiles"),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  pickFile: (filters) => ipcRenderer.invoke("pick-file", filters),
  checkUpdates: (manifestUrl) => ipcRenderer.invoke("check-updates", manifestUrl),
  installAppUpdate: () => ipcRenderer.invoke("install-app-update"),
  startRun: (config) => ipcRenderer.invoke("start-run", config),
  stopRun: () => ipcRenderer.invoke("stop-run"),
  onLog: (cb) => subscribe("run-log", cb),
  onStatus: (cb) => subscribe("run-status", cb),
  onAppUpdate: (cb) => subscribe("app-update", cb),
});
