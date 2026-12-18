'use strict'
const fs = require('node:fs')
const { createTranscriber } = require('../lib/asr')

function readWav(file) {
  const buf = fs.readFileSync(file)
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not wav')
  let offset = 12, fmt = null, data = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(offset + 10), rate: buf.readUInt32LE(offset + 12), bits: buf.readUInt16LE(offset + 22) }
    if (id === 'data') data = buf.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('bad wav')
  const scale = fmt.bits === 16 ? 32768 : 2147483648
  const read = fmt.bits === 16 ? (i) => data.readInt16LE(i) : (i) => data.readInt32LE(i)
  const bytes = fmt.bits / 8
  const frames = Math.floor(data.length / (bytes * fmt.channels))
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let c = 0; c < fmt.channels; c++) sum += read((i * fmt.channels + c) * bytes)
    mono[i] = sum / fmt.channels / scale
  }
  return { samples: mono, rate: fmt.rate }
}

function resample(input, from, to) {
  if (from === to) return input
  const ratio = to / from
  const out = new Float32Array(Math.round(input.length * ratio))
  for (let i = 0; i < out.length; i++) {
    const pos = i / ratio, i0 = Math.floor(pos), i1 = Math.min(i0 + 1, input.length - 1), t = pos - i0
    out[i] = input[i0] * (1 - t) + input[i1] * t
  }
  return out
}

const file = process.argv[2]
const language = process.argv[3] || 'zh'
const { samples, rate } = readWav(file)
const t0 = Date.now()
const transcriber = createTranscriber()
console.log('model loaded in', ((Date.now() - t0) / 1000).toFixed(2), 's')
const result = transcriber.transcribe(resample(samples, rate, 16000), language)
console.log(JSON.stringify(result, null, 2))
