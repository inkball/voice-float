'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const api = {
  transcribe: (samples) => ipcRenderer.invoke('asr:transcribe', samples),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  close: () => ipcRenderer.send('window:close'),
  minimize: () => ipcRenderer.send('window:minimize'),
  resize: (height) => ipcRenderer.send('window:resize', height),
  getInfo: () => ipcRenderer.invoke('app:info'),
  onClear: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('ui:clear', handler)
    return () => ipcRenderer.removeListener('ui:clear', handler)
  },
  onStatus: (callback) => {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('asr:status', handler)
    return () => ipcRenderer.removeListener('asr:status', handler)
  },
}

if (process.env.VOICE_FLOAT_DEBUG) {
  api.readClipboard = () => ipcRenderer.invoke('debug:clipboard')
}

contextBridge.exposeInMainWorld('voiceFloat', api)
