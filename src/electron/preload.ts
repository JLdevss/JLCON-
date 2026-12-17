import { contextBridge, ipcRenderer } from 'electron';

// The renderer gets RPC, a write-only view of the OS vault and a folder picker. No Node, no tokens, no filesystem.
contextBridge.exposeInMainWorld('jlcon', {
  rpc: (method: string, params?: unknown) => ipcRenderer.invoke('rpc', method, params ?? {}),
  vault: {
    set: (name: string, value: string) => ipcRenderer.invoke('vault:set', name, value),
    has: (name: string) => ipcRenderer.invoke('vault:has', name),
    delete: (name: string) => ipcRenderer.invoke('vault:delete', name),
  },
  voice: (line:string) => ipcRenderer.invoke('voice:local',line),
  dictate: () => ipcRenderer.invoke('voice:dictate'),
  pickFolders: () => ipcRenderer.invoke('pick-folders'),
});
