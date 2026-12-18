'use strict'

const path = require('node:path')
const { app, BrowserWindow, Menu, ipcMain, screen, session, clipboard } = require('electron')
const { Worker } = require('node:worker_threads')

const IDLE_WIDTH = 148
const IDLE_HEIGHT = 62
const MAX_WIDTH = 320
const INFERENCE_TIMEOUT_MS = 120_000

if (process.env.VOICE_FLOAT_DEBUG) {
  app.commandLine.appendSwitch('remote-debugging-port', '9333')
}
if (process.env.VOICE_FLOAT_FAKE_AUDIO) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
  app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.VOICE_FLOAT_FAKE_AUDIO)
}

let win = null
let worker = null
let workerStatus = 'loading'
let workerError = ''
let sequence = 0
const pending = new Map()

function broadcast(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function setStatus(status, message = '') {
  workerStatus = status
  workerError = message
  broadcast('asr:status', { status, message })
}

function startWorker() {
  if (worker) return
  setStatus('loading')
  worker = new Worker(path.join(__dirname, 'worker', 'transcriber.js'))

  worker.on('message', (message) => {
    if (message.type === 'status') {
      if (message.status === 'ready') setStatus('ready')
      else if (message.status === 'error') setStatus('error', message.message)
      return
    }
    if (message.type !== 'result') return
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.ok) entry.resolve({
      text: message.text,
      audioSeconds: message.audioSeconds,
      inferenceSeconds: message.inferenceSeconds,
    })
    else entry.reject(new Error(message.error))
  })

  worker.on('error', (error) => {
    setStatus('error', error.message)
    rejectAll(new Error(`语音识别进程异常：${error.message}`))
    worker = null
  })

  worker.on('exit', (code) => {
    worker = null
    if (code !== 0 && workerStatus !== 'error') setStatus('error', `识别进程退出（${code}）`)
    rejectAll(new Error('语音识别进程已退出'))
  })
}

function rejectAll(error) {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer)
    entry.reject(error)
  }
  pending.clear()
}

function transcribe(samples) {
  if (!(samples instanceof Float32Array)) return Promise.reject(new Error('音频数据无效'))
  if (workerStatus === 'error') return Promise.reject(new Error(workerError || '语音模型未就绪'))
  if (!worker) startWorker()

  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('识别超时'))
    }, INFERENCE_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    worker.postMessage({ type: 'transcribe', id, samples, language: 'zh' }, [samples.buffer])
  })
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay()
  win = new BrowserWindow({
    width: IDLE_WIDTH,
    height: IDLE_HEIGHT,
    x: workArea.x + workArea.width - IDLE_WIDTH - 28,
    y: workArea.y + 28,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    type: 'toolbar',
    show: false,
    title: '语音输入',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })

  win.setAlwaysOnTop(true, 'floating')
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  win.once('ready-to-show', () => {
    win.show()
    win.setPosition(workArea.x + workArea.width - IDLE_WIDTH - 28, workArea.y + 28)
    if (process.env.VOICE_FLOAT_DEV) win.webContents.openDevTools({ mode: 'detach' })
  })

  win.webContents.on('context-menu', (_event, params) => {
    const items = []
    if (params.isEditable) {
      items.push(
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' }, { role: 'selectAll' }, { type: 'separator' },
      )
    }
    items.push(
      {
        label: win.isAlwaysOnTop() ? '取消置顶' : '保持置顶',
        click: () => win.setAlwaysOnTop(!win.isAlwaysOnTop(), 'floating'),
      },
      { label: '清空文本', click: () => win.webContents.send('ui:clear') },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    )
    Menu.buildFromTemplate(items).popup({ window: win })
  })
  win.on('closed', () => { win = null })
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission === 'media')
    })
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'media')

    ipcMain.on('window:close', () => app.quit())
    ipcMain.on('window:minimize', () => win?.minimize())
    ipcMain.on('window:resize', (_event, size) => {
      if (!win) return
      const width = Math.max(IDLE_WIDTH, Math.min(MAX_WIDTH, Math.round(Number(size?.width) || IDLE_WIDTH)))
      const bounds = win.getBounds()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const maxHeight = Math.max(IDLE_HEIGHT, workArea.y + workArea.height - bounds.y - 12)
      const height = Math.max(IDLE_HEIGHT, Math.min(maxHeight, Math.round(Number(size?.height) || IDLE_HEIGHT)))
      if (bounds.width === width && bounds.height === height) return
      win.setBounds({ x: bounds.x + bounds.width - width, y: bounds.y, width, height })
    })
    ipcMain.handle('clipboard:write', (_event, text) => {
      clipboard.writeText(String(text ?? ''))
      return true
    })
    ipcMain.handle('app:info', () => ({
      version: app.getVersion(),
      status: workerStatus,
      error: workerError,
    }))
    ipcMain.handle('asr:transcribe', (_event, samples) => transcribe(samples))
    if (process.env.VOICE_FLOAT_DEBUG) {
      ipcMain.handle('debug:clipboard', () => clipboard.readText())
    }

    createWindow()
    startWorker()
  })

  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    rejectAll(new Error('应用正在退出'))
    if (worker) {
      worker.terminate()
      worker = null
    }
  })
}
