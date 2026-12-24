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
  pickWorkspace: () => ipcRenderer.invoke("relay", "workspace.pick", {}),
  detectAgents: () => ipcRenderer.invoke("relay", "agent.detect", {}),
  listAgents: () => ipcRenderer.invoke("relay", "agent.list", {}),
  saveAgent: (params: unknown) =>
    ipcRenderer.invoke("relay", "agent.save", params),
  removeAgent: (id: string) =>
    ipcRenderer.invoke("relay", "agent.remove", { id }),
  testAgent: (id: string) => ipcRenderer.invoke("relay", "agent.test", { id }),
  startCodexDaemon: () =>
    ipcRenderer.invoke("relay", "agent.startCodexDaemon", {}),
  bindAntigravitySession: (conversationId: string, workspacePath: string) =>
    ipcRenderer.invoke("relay", "agent.bindAntigravitySession", {
      conversationId,
      workspacePath,
    }),
  listRoles: () => ipcRenderer.invoke("relay", "role.list", {}),
  configureRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.configure", params),
  resetRole: (id: string) => ipcRenderer.invoke("relay", "role.reset", { id }),
  createCustomRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.createCustom", params),
  updateCustomRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.updateCustom", params),
  removeCustomRole: (id: string) =>
    ipcRenderer.invoke("relay", "role.removeCustom", { id }),
  listGroups: () => ipcRenderer.invoke("relay", "group.list", {}),
  getGroup: (id: string) => ipcRenderer.invoke("relay", "group.get", { id }),
  createGroup: (params: unknown) =>
    ipcRenderer.invoke("relay", "group.create", params),
  updateGroup: (params: unknown) =>
    ipcRenderer.invoke("relay", "group.update", params),
  removeGroup: (id: string) =>
    ipcRenderer.invoke("relay", "group.remove", { id }),
  chatState: (groupId: string) =>
    ipcRenderer.invoke("relay", "chat.state", { groupId }),
  chatSend: (params: unknown) =>
    ipcRenderer.invoke("relay", "chat.send", params),
  chatStop: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.stop", { runId }),
  chatPause: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.pause", { runId }),
  chatResume: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.resume", { runId }),
  chatAccept: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.accept", { runId }),
});
