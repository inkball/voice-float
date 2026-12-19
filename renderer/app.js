'use strict'

const api = window.voiceFloat

const els = {
  record: document.getElementById('record'),
  copy: document.getElementById('copy'),
  text: document.getElementById('text'),
}

const PADDING = 6
const CAPSULE_WIDTH = 136
const CAPSULE_HEIGHT = 50
const IDLE_WIDTH = CAPSULE_WIDTH + PADDING * 2
const TEXT_WIDTH = 320
const TEXT_GAP = 8
const TEXT_MIN_HEIGHT = 44
const MAX_RECORDING_MS = 5 * 60 * 1000

let appState = 'loading' // loading | ready | recording | transcribing | error
let recording = null
let lastError = ''
let resizeQueued = false
let displayedLevel = 0

/* ---------------- layout ---------------- */

function measureTextHeight() {
  const available = (window.screen && window.screen.availHeight) || 900
  const maxHeight = Math.max(120, available - 110)
  els.text.style.height = 'auto'
  const height = Math.min(maxHeight, Math.max(TEXT_MIN_HEIGHT, els.text.scrollHeight))
  els.text.style.height = `${height}px`
  return height
}

function layout() {
  const focused = document.activeElement === els.text
  const hasText = els.text.value.trim().length > 0
  const visible = hasText || focused
  els.text.classList.toggle('visible', visible)

  const width = visible ? TEXT_WIDTH : IDLE_WIDTH
  let height = PADDING * 2 + CAPSULE_HEIGHT
  if (visible) height += TEXT_GAP + measureTextHeight()

  api.resize({ width, height })
}

function scheduleLayout() {
  if (resizeQueued) return
  resizeQueued = true
  requestAnimationFrame(() => {
    resizeQueued = false
    layout()
  })
}

/* ---------------- UI state ---------------- */

function render() {
  const recordingNow = appState === 'recording'
  const busy = appState === 'loading' || appState === 'transcribing'
  els.record.disabled = !(appState === 'ready' || recordingNow)
  els.record.classList.toggle('recording', recordingNow)
  els.record.classList.toggle('busy', busy)
  els.record.classList.toggle('failed', appState === 'error')
  els.record.setAttribute('aria-label', recordingNow ? '停止录音' : '开始录音')
  els.record.title = appState === 'error' && lastError ? lastError : (recordingNow ? '停止录音' : '开始录音')
  els.copy.disabled = els.text.value.trim().length === 0
}

function flashFailure(message) {
  lastError = message
  els.record.classList.add('failed')
  els.record.title = message
  setTimeout(() => {
    els.record.classList.remove('failed')
    if (appState !== 'error') els.record.title = '开始录音'
  }, 1600)
}

/* ---------------- recording ---------------- */

async function startRecording() {
  if (appState !== 'ready') return
  appState = 'loading'
  render()

  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
  } catch (error) {
    appState = 'ready'
    render()
    flashFailure(error && error.name === 'NotAllowedError' ? '麦克风权限被拒绝' : '无法打开麦克风')
    return
  }

  try {
    const context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
    await context.audioWorklet.addModule('recorder-worklet.js')
    const source = context.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(context, 'recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    const silence = context.createGain()
    silence.gain.value = 0
    source.connect(node)
    node.connect(silence)
    silence.connect(context.destination)

    recording = {
      stream,
      context,
      source,
      node,
      silence,
      chunks: [],
      samples: 0,
      sampleRate: context.sampleRate,
      startedAt: Date.now(),
      level: 0,
    }

    node.port.onmessage = (event) => {
      const chunk = event.data
      if (!(chunk instanceof Float32Array) || !recording) return
      recording.chunks.push(chunk)
      recording.samples += chunk.length
      updateLevel(chunk)
      if (Date.now() - recording.startedAt >= MAX_RECORDING_MS) void stopRecording()
    }

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (appState === 'recording') void stopRecording()
      })
    }

    appState = 'recording'
    displayedLevel = 0
    render()
  } catch (error) {
    for (const track of stream.getTracks()) track.stop()
    appState = 'ready'
    render()
    flashFailure('录音初始化失败')
  }
}

function updateLevel(chunk) {
  let sum = 0
  for (let i = 0; i < chunk.length; i += 1) sum += chunk[i] * chunk[i]
  const rms = Math.sqrt(sum / chunk.length)
  const db = 20 * Math.log10(rms + 1e-7)
  // -55 dB 视为静音，-12 dB 视为满格；说话音量在这之间连续变化。
  const target = Math.min(1, Math.max(0, (db + 55) / 43))
  const smoothing = target > displayedLevel ? 0.55 : 0.18
  displayedLevel += (target - displayedLevel) * smoothing
  els.record.style.setProperty('--level', displayedLevel.toFixed(3))
}

function resample(input, fromRate, toRate) {
  if (fromRate === toRate) return input
  const ratio = toRate / fromRate
  const length = Math.max(1, Math.round(input.length * ratio))
  const output = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i / ratio
    const index = Math.floor(position)
    const next = Math.min(index + 1, input.length - 1)
    const fraction = position - index
    output[i] = input[index] * (1 - fraction) + input[next] * fraction
  }
  return output
}

function concatenate(chunks, total) {
  const output = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

async function stopRecording() {
  if (appState !== 'recording' || !recording) return
  const current = recording
  recording = null
  displayedLevel = 0
  els.record.style.setProperty('--level', '0')
  appState = 'transcribing'
  render()

  if (current.stream) for (const track of current.stream.getTracks()) track.stop()
  try { current.node.disconnect() } catch {}
  try { current.source.disconnect() } catch {}
  try { current.silence.disconnect() } catch {}
  await new Promise((resolve) => setTimeout(resolve, 90))
  try { await current.context.close() } catch {}

  const durationSeconds = current.samples / current.sampleRate
  if (durationSeconds < 0.25) {
    appState = 'ready'
    render()
    flashFailure('录音太短')
    return
  }

  let samples = concatenate(current.chunks, current.samples)
  if (current.sampleRate !== 16000) samples = resample(samples, current.sampleRate, 16000)

  try {
    const result = await api.transcribe(samples)
    const piece = (result.text || '').trim()
    if (!piece) {
      appState = 'ready'
      render()
      flashFailure('没有识别到语音')
      return
    }

    const existing = els.text.value
    els.text.value = existing.trim().length
      ? `${existing.replace(/\s+$/, '')}\n${piece}`
      : piece
    layout()
    els.text.scrollTop = els.text.scrollHeight
    appState = 'ready'
    render()
  } catch (error) {
    appState = 'ready'
    render()
    flashFailure(`识别失败：${error.message || error}`)
  }
}

els.record.addEventListener('click', () => {
  if (appState === 'recording') void stopRecording()
  else void startRecording()
})

/* ---------------- copy ---------------- */

let copyResetHandle = null

async function copyText() {
  const value = els.text.value
  if (!value.trim()) return
  try {
    await api.copyText(value)
    els.copy.classList.add('copied')
    if (copyResetHandle) clearTimeout(copyResetHandle)
    copyResetHandle = setTimeout(() => els.copy.classList.remove('copied'), 1300)
  } catch {}
}

els.copy.addEventListener('click', () => { void copyText() })

els.text.addEventListener('input', () => {
  render()
  scheduleLayout()
})

els.text.addEventListener('focus', scheduleLayout)
els.text.addEventListener('blur', scheduleLayout)

/* ---------------- window ---------------- */

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') api.minimize()
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'q') api.close()
})

api.onClear(() => {
  els.text.value = ''
  els.text.classList.remove('visible')
  render()
  layout()
})

/* ---------------- startup ---------------- */

function applyReady() {
  if (appState === 'ready' || appState === 'recording') return
  appState = 'ready'
  lastError = ''
  render()
  layout()
}

function applyError(message) {
  appState = 'error'
  lastError = message || '语音模型加载失败'
  render()
  layout()
}

api.onStatus(({ status, message }) => {
  if (status === 'ready') applyReady()
  else if (status === 'error') applyError(message)
})

api.getInfo().then((info) => {
  if (info.status === 'ready') applyReady()
  else if (info.status === 'error') applyError(info.error)
}).catch(() => {})

render()
layout()
