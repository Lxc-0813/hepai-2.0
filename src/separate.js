// Spleeter 2stems operates on 512 x 1024 linear magnitude patches per channel.
// The waveform and all model calls stay in the browser worker.
async function createSeparator(assets) {
  const bytes = key => {
    const raw = atob(assets[key])
    const array = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i)
    assets[key] = null
    return array
  }
  const scriptURL = key => URL.createObjectURL(new Blob([bytes(key)], {type:'text/javascript'}))
  const runtime = scriptURL('runtime'), loader = scriptURL('loader')
  const ort = await import(runtime)
  ort.env.wasm.numThreads = 1
  const binary = URL.createObjectURL(new Blob([bytes('wasm')], {type:'application/wasm'}))
  ort.env.wasm.wasmPaths = {mjs: loader, wasm: binary}
  const open = key => ort.InferenceSession.create(bytes(key), {executionProviders:['wasm']})
  const voices = await open('vocals'), band = await open('backing')
  URL.revokeObjectURL(runtime)
  URL.revokeObjectURL(loader)
  URL.revokeObjectURL(binary)
  return async magnitudes => {
    const input = new ort.Tensor('float32', magnitudes, [2, 1, 512, 1024])
    const predict = async session => {
      const result = await session.run({[session.inputNames[0]]:input})
      const output = result[session.outputNames[0]]
      if (output.size !== magnitudes.length) throw new Error('人声模型输出维度错误')
      return output.data
    }
    const v = await predict(voices), b = await predict(band)
    for (let i = 0; i < v.length; i++) {
      const power = v[i] ** 2
      v[i] = power / (power + b[i] ** 2 + 1e-10)
    }
    return v
  }
}

// Periodic Hann windows overlap by 75%. Four squared windows sum to 1.5.
// Keep 16 context frames on either side of each patch, emit the central frames once.
async function separate(channels, predict, progress = () => {}, stream = null) {
  const N = 4096, hop = 1024, bins = 1024, patch = 512, margin = 16
  const stride = patch - 2 * margin, len = stream ? stream.length : channels[0].length
  const frames = Math.ceil(len / hop) + 3
  const voice = new Float32Array(stream ? (stride+3)*hop : len)
  const cos = new Float32Array(N), sin = new Float32Array(N), win = new Float32Array(N)
  const reverse = new Uint16Array(N)
  for (let i = 0; i < N; i++) {
    cos[i] = Math.cos(2 * Math.PI * i / N)
    sin[i] = Math.sin(2 * Math.PI * i / N)
    win[i] = .5 - .5 * cos[i]
    reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * N / 2)
  }
  const real = new Float32Array(N), imag = new Float32Array(N)
  function fft(direction) {
    for (let i = 0; i < N; i++) {
      const j = reverse[i]
      if (j <= i) continue
      const r = real[i], m = imag[i]
      real[i] = real[j]; real[j] = r
      imag[i] = imag[j]; imag[j] = m
    }
    for (let h = 1; h < N; h *= 2) {
      const step = N / (2 * h)
      for (let a = 0; a < N; a += 2 * h) {
        for (let i = a, k = 0; i < a + h; i++, k += step) {
          const j = i + h, c = cos[k], s = direction * sin[k]
          const r = c * real[j] - s * imag[j], m = s * real[j] + c * imag[j]
          real[j] = real[i] - r; real[i] += r
          imag[j] = imag[i] - m; imag[i] += m
        }
      }
    }
  }

  const block = patch * bins
  const re = new Float32Array(2 * block), im = new Float32Array(2 * block)
  const mag = new Float32Array(2 * block)
  for (let first = 0; first < frames; first += stride) {
    // On disk the input and overlap-add buffer have different origins.
    // Carry the last three hops forward, as in the full-waveform version.
    const inputOrigin=stream ? Math.max(0,(first-margin-3)*hop) : 0
    const outputOrigin=stream ? Math.max(0,(first-3)*hop) : 0
    if (stream) channels=stream.read(inputOrigin,Math.min(len,(first+stride+margin)*hop)-inputOrigin)
    mag.fill(0)
    const count = Math.min(stride, frames - first)
    for (let ch = 0; ch < channels.length; ch++) {
      const data = channels[ch]
      for (let t = 0; t < patch; t++) {
        const frame = first + t - margin
        if (frame < 0 || frame >= frames) continue
        const origin = (frame - 3) * hop
        const base = ch * block + t * bins
        for (let i = 0; i < N; i++) real[i] = (data[origin + i - inputOrigin] || 0) * win[i]
        imag.fill(0)
        fft(-1)
        re.set(real.subarray(0, bins), base)
        im.set(imag.subarray(0, bins), base)
        for (let k = 0; k < bins; k++) mag[base+k] = Math.sqrt(real[k]**2 + imag[k]**2)
      }
    }
    if (channels.length === 1) mag.copyWithin(block, 0, block)
    const mask = await predict(mag)
    for (let t = 0; t < count; t++) {
      const base = (margin + t) * bins
      real.fill(0); imag.fill(0)
      for (let k = 0; k < bins; k++) {
        const l = base + k, r = channels.length === 2 ? l + block : l
        real[k] = (re[l]*mask[l] + re[r]*mask[l+block]) / 2
        imag[k] = (im[l]*mask[l] + im[r]*mask[l+block]) / 2
        if (k) { real[N-k] = real[k]; imag[N-k] = -imag[k] }
      }
      fft(1)
      const origin = (first + t - 3) * hop
      for (let i = Math.max(0, -origin); i < Math.min(N, len-origin); i++)
        voice[origin + i - outputOrigin] += real[i] * win[i] / (1.5 * N)
    }
    if (stream) {
      const until=Math.min(len,(first+count-3)*hop)
      const n=until-outputOrigin
      stream.write(outputOrigin,voice.subarray(0,n),channels,outputOrigin-inputOrigin)
      voice.copyWithin(0,n)
      voice.fill(0,voice.length-n)
    }
    progress((first + count) / frames)
  }
  if (stream) return
  // Mono previews are complementary before 16-bit output quantization.
  const backing = channels[0]
  for (let i = 0; i < len; i++) {
    const mix = channels.length === 2 ? (backing[i] + channels[1][i]) * .5 : backing[i]
    backing[i] = mix - voice[i]
  }
  return {voice, backing}
}

function pcmWav(samples, rate = 44100) {
  const ab = new ArrayBuffer(44 + samples.length * 2), view = new DataView(ab)
  for (const [pos, text] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
    for (let i = 0; i < text.length; i++) view.setUint8(pos+i, text.charCodeAt(i))
  for (const [pos, n] of [[4,ab.byteLength-8],[16,16],[24,rate],[28,rate*2],[40,ab.byteLength-44]])
    view.setUint32(pos,n,true)
  for (const [pos,n] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(pos,n,true)
  const pcm = new Int16Array(ab,44)
  for (let i = 0; i < samples.length; i++)
    pcm[i] = Math.round(32767 * Math.min(1, Math.max(-1, samples[i])))
  return ab
}
if (typeof module !== 'undefined') module.exports = {separate, pcmWav}
