'use strict'

/**
 * Transcription worker: keeps the 230 MB model and CPU-bound decoding off
 * the Electron main thread so the floating window stays responsive.
 */

const { parentPort } = require('node:worker_threads')
const { createTranscriber } = require('../lib/asr')

let transcriber = null
let loadError = null

try {
  transcriber = createTranscriber()
  parentPort.postMessage({ type: 'status', status: 'ready' })
} catch (error) {
  loadError = error
  parentPort.postMessage({
    type: 'status',
    status: 'error',
    message: error instanceof Error ? error.message : String(error),
  })
}

parentPort.on('message', (message) => {
  if (!message || message.type !== 'transcribe') return
  const { id, samples, language } = message
  if (loadError) {
    parentPort.postMessage({ type: 'result', id, ok: false, error: loadError.message })
    return
  }
  try {
    const result = transcriber.transcribe(samples, language || 'zh')
    parentPort.postMessage({ type: 'result', id, ok: true, ...result })
  } catch (error) {
    parentPort.postMessage({
      type: 'result',
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})
