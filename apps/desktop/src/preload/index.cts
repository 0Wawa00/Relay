import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("relay", {
  status: () => ipcRenderer.invoke("relay", "system.status", {}),
  remove: (id: string, revision: number) =>
    ipcRenderer.invoke("relay", "local.remove", { id, revision }),
  list: () => ipcRenderer.invoke("relay", "local.list", {}),
  get: (id: string, index: number) =>
    ipcRenderer.invoke("relay", "local.get", { id, index }),
  create: (params: unknown) =>
    ipcRenderer.invoke("relay", "local.create", params),
  update: (params: unknown) =>
    ipcRenderer.invoke("relay", "local.update", params),
  save: (name: string, source: string) =>
    ipcRenderer.invoke("relay", "copy.export", { name, source }),
});
