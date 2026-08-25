import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { QuickShareApi } from '../shared/ipc.js'

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: QuickShareApi = {
  listTrustedPeers: () => ipcRenderer.invoke('listTrustedPeers'),
  forgetTrustedPeer: (peerId) => ipcRenderer.invoke('forgetTrustedPeer', peerId),
  listSessions: () => ipcRenderer.invoke('listSessions'),

  pickFiles: () => ipcRenderer.invoke('pickFiles'),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  startTransfer: (params) => ipcRenderer.invoke('startTransfer', params),
  confirmPairing: (peerId, destDir) => ipcRenderer.invoke('confirmPairing', peerId, destDir),
  rejectPairing: (peerId) => ipcRenderer.invoke('rejectPairing', peerId),
  respondToIncoming: (peerId, response) => ipcRenderer.invoke('respondToIncoming', peerId, response),
  cancelTransfer: (peerId) => ipcRenderer.invoke('cancelTransfer', peerId),

  getSettings: () => ipcRenderer.invoke('getSettings'),
  setSettings: (patch) => ipcRenderer.invoke('setSettings', patch),
  chooseDirectory: () => ipcRenderer.invoke('chooseDirectory'),
  listApplications: () => ipcRenderer.invoke('listApplications'),
  getAppVersion: () => ipcRenderer.invoke('getAppVersion'),

  onDevicesChanged: (cb) => subscribe('devicesChanged', cb),
  onSessionsChanged: (cb) => subscribe('sessionsChanged', cb),
  onError: (cb) => subscribe('error', cb),
}

contextBridge.exposeInMainWorld('quickshare', api)
