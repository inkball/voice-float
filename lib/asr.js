'use strict'

/**
 * Local SenseVoice transcription.
 *
 * The ONNX model and Silero VAD are the exact assets the DSH voice-input
 * bundle downloaded into ~/.dsh/speech-to-text/sensevoice, so nothing is
 * fetched at runtime and no audio ever leaves the machine.
 */

const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')

const HOME = os.homedir()
const DEFAULT_MODELS = path.join(HOME, '.dsh', 'speech-to-text', 'sensevoice', 'models')

function firstExisting(paths) {
  for (const candidate of paths) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

function resolveModelPaths() {
  const modelsRoot = process.env.VOICE_FLOAT_MODEL_DIR || DEFAULT_MODELS
  const model = process.env.VOICE_FLOAT_MODEL || firstExisting([
    path.join(modelsRoot, 'sensevoice-onnx', 'model.int8.onnx'),
    path.join(modelsRoot, 'sensevoice-onnx', 'model.onnx'),
  ])
  const tokens = process.env.VOICE_FLOAT_TOKENS || firstExisting([
    path.join(modelsRoot, 'sensevoice-onnx', 'tokens.txt'),
  ])
  const vad = process.env.VOICE_FLOAT_VAD || firstExisting([
    path.join(modelsRoot, 'silero', 'silero_vad.onnx'),
    path.join(modelsRoot, 'silero_vad.onnx'),
  ])
  const missing = []
  if (!model) missing.push('model.int8.onnx')
  if (!tokens) missing.push('tokens.txt')
  if (!vad) missing.push('silero_vad.onnx')
  if (missing.length) {
    throw new Error(`找不到本地语音模型（${missing.join('、')}）。请先在 DSH 插件里下载语音模型。`)
  }
  return { model, tokens, vad, modelsRoot }
}

function createTranscriber(options = {}) {
  const paths = resolveModelPaths()
  const threads = options.threads || 2
  const segmentSeconds = 30
  const vadThreshold = 0.5
  const minSpeechSeconds = 0.25
  const minSilenceSeconds = 0.5
  const vadOnsetPaddingSeconds = 0.3

  const sherpa = require('sherpa-onnx-node')

  const nativeConfig = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: paths.model,
        language: 'zh',
        useInverseTextNormalization: 1,
      },
      tokens: paths.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  }

  const recognizer = new sherpa.OfflineRecognizer(nativeConfig)
  const detector = new sherpa.Vad(
    {
      sileroVad: {
        model: paths.vad,
        threshold: vadThreshold,
        minSilenceDuration: minSilenceSeconds,
        minSpeechDuration: minSpeechSeconds,
        maxSpeechDuration: segmentSeconds,
        windowSize: 512,
      },
      sampleRate: 16000,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    segmentSeconds + minSilenceSeconds + 1,
  )

  function recognize(speech) {
    const stream = recognizer.createStream()
    // Copy: the native layer needs a buffer outside V8's memory cage.
    stream.acceptWaveform({ sampleRate: 16000, samples: Float32Array.from(speech) })
    recognizer.decode(stream)
    return recognizer.getResult(stream).text.trim()
  }

  /**
   * Decode one recording.
   * @param {Float32Array} samples mono 16 kHz PCM in [-1, 1]
   * @param {string} language SenseVoice language hint: zh, en, ja, ko, yue or auto
   */
  function transcribe(samples, language = 'zh') {
    if (!(samples instanceof Float32Array)) throw new Error('音频格式无效')
    if (samples.length < 16000 * 0.2) throw new Error('录音太短')

    const started = performance.now()
    nativeConfig.modelConfig.senseVoice.language = language
    recognizer.setConfig(nativeConfig)
    detector.reset()

    const texts = []
    const onsetPadding = Math.round(vadOnsetPaddingSeconds * 16000)
    let firstSegment = true

    const drain = () => {
      while (!detector.isEmpty()) {
        const segment = detector.front(false)
        let speech = segment.samples
        if (firstSegment) {
          firstSegment = false
          const from = Math.max(0, segment.start - onsetPadding)
          if (from < segment.start) {
            const restored = new Float32Array(segment.start - from + speech.length)
            restored.set(samples.subarray(from, segment.start))
            restored.set(speech, segment.start - from)
            speech = restored
          }
        }
        texts.push(recognize(speech))
        detector.pop()
      }
    }

    for (let offset = 0; offset < samples.length; offset += 512) {
      detector.acceptWaveform(samples.subarray(offset, offset + 512))
      drain()
    }
    detector.flush()
    drain()

    // Very short or quiet clips can fall below the VAD's minimum speech
    // length; retry the whole clip so a valid utterance is not lost.
    if (texts.every((text) => !text) && samples.length >= 16000 * 0.4) {
      const fallback = recognize(samples)
      if (fallback) texts.push(fallback)
    }

    return {
      text: texts.filter(Boolean).join(' ').trim(),
      audioSeconds: samples.length / 16000,
      inferenceSeconds: (performance.now() - started) / 1000,
    }
  }

  return { transcribe, paths }
}

module.exports = { createTranscriber, resolveModelPaths, DEFAULT_MODELS }
