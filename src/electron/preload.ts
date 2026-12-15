import { contextBridge, ipcRenderer } from 'electron';

// The renderer only gets this one function. No Node, no tokens, no filesystem.
contextBridge.exposeInMainWorld('jlcon', {
  rpc: (method: string, params?: unknown) => ipcRenderer.invoke('rpc', method, params ?? {}),
});
