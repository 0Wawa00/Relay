import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("relay", {
  status: () => ipcRenderer.invoke("relay", "system.status", {}),
});
