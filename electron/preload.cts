import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  store: {
    get: (key: string) => ipcRenderer.invoke('store:get', key),
    set: (key: string, value: unknown) => ipcRenderer.invoke('store:set', key, value),
    setBatch: (updates: Record<string, unknown>) => ipcRenderer.invoke('store:setBatch', updates),
    remove: (key: string) => ipcRenderer.invoke('store:remove', key),
    clearAll: () => ipcRenderer.invoke('store:clearAll'),
    allKeys: () => ipcRenderer.invoke('store:allKeys'),
  },

  dialog: {
    openFile: (filters?: Electron.FileFilter[]) => ipcRenderer.invoke('dialog:openFile', filters),
    saveFile: (defaultName: string, filters?: Electron.FileFilter[]) => ipcRenderer.invoke('dialog:saveFile', defaultName, filters),
  },

  file: {
    readAsBase64: (filePath: string) => ipcRenderer.invoke('file:readAsBase64', filePath),
    size: (filePath: string) => ipcRenderer.invoke('file:size', filePath),
    readRange: (filePath: string, start: number, end: number) => ipcRenderer.invoke('file:readRange', filePath, start, end),
    write: (filePath: string, content: string) => ipcRenderer.invoke('file:write', filePath, content),
    writeBytes: (filePath: string, base64: string) => ipcRenderer.invoke('file:writeBytes', filePath, base64),
  },

  net: {
    fetch: (url: string, options?: { method?: string; headers?: Record<string, string>; body?: string }) =>
      ipcRenderer.invoke('net:fetch', url, options),
    fetchImage: (url: string) => ipcRenderer.invoke('net:fetchImage', url),
    fetchRaw: (url: string, options?: { method?: string; headers?: Record<string, string>; bodyBase64?: string; timeoutMs?: number }) =>
      ipcRenderer.invoke('net:fetchRaw', url, options),
  },

  relay: {
    open: (url: string, token: string) => ipcRenderer.invoke('relay:open', url, token),
    send: (id: number, data: string) => ipcRenderer.send('relay:send', id, data),
    close: (id: number) => ipcRenderer.send('relay:close', id),
    onEvent: (cb: (event: { id: number; type: string; data?: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: { id: number; type: string; data?: string }) => cb(event);
      ipcRenderer.on('relay:event', listener);
      return () => {
        ipcRenderer.removeListener('relay:event', listener);
      };
    },
  },

  notify: (title: string, body: string) => ipcRenderer.invoke('notify', title, body),

  app: {
    version: () => ipcRenderer.invoke('app:version'),
  },

  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
  },

  shell: {
    setLabels: (labels: Record<string, string>) => ipcRenderer.send('shell:setLabels', labels),
  },

  platform: process.platform,
});
