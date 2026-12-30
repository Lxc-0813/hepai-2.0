// Shared by the local browser worker and Node tests. Input is 12 kHz mono PCM.
function analyzePitch(samples, progress = () => {}) {
  const rate = 12000, hop = 360, size = 384, maxLag = 160
  const scores = new Float64Array(maxLag + 2)
  const frames = Math.max(0, Math.floor((samples.length - size - maxLag - 1) / hop) + 1)
  const quiet = new Uint8Array(frames)
  const raw = new Float32Array(frames)
  const freq = new Float32Array(frames)
  // YIN-style cumulative normalized difference. Prefer the first clear trough
  // over a deeper trough at an integer multiple of the period.
  for (let frame = 0; frame < frames; frame++) {
    if (frame % 150 === 0) progress(frame / frames)
    const start = frame * hop
    let energy = 0, sum = 0
    for (let j = start; j < start + size; j++) {
      sum += samples[j]
      energy += samples[j] ** 2
    }
    if (energy / size - (sum / size) ** 2 < 0.00001) { quiet[frame] = 1; continue }
    let cumulative = 0
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let delta = 0
      for (let j = start; j < start + size; j++)
        delta += (samples[j] - samples[j + lag]) ** 2
      cumulative += delta
      scores[lag] = cumulative ? delta * lag / cumulative : 1
      const i = lag - 1
      if (i < 2 || scores[i] > 0.16 || scores[i] >= scores[i-1] || scores[i] > scores[lag]) continue
      const curvature = scores[i-1] + scores[lag] - 2 * scores[i]
      const period = i + 0.5 * (scores[i-1] - scores[lag]) / curvature
      if (period >= 11.95 && period <= maxLag + 0.1) raw[frame] = rate / period
      break
    }
  }
  // Reject isolated peaks, leaving gaps intact.
  const near = (x, y) => y > 0 && Math.abs(12 * Math.log2(x / y)) < 1.5
  for (let i = 0; i < frames; i++) {
    if (raw[i] && (near(raw[i], raw[i-1]) || near(raw[i], raw[i+1]))) freq[i] = raw[i]
  }
  const voiced = freq.filter(x => x > 0).sort()
  const percentile = p => voiced[Math.floor(p * (voiced.length - 1))] || 0
  const step = hop / rate, duration = samples.length / rate
  const candidates = []
  // Compare median pitches in two nearby time windows. Never bridge long silence.
  const median = start => {
    const part = freq.slice(start, start + 5).filter(x => x > 0).sort()
    return part.length >= 4 ? part[Math.floor(part.length / 2)] : 0
  }
  for (let i = 0; i + 15 <= frames; i += 2) {
    const from = median(i), to = median(i + 10)
    if (!from || !to || freq.slice(i+5,i+10).filter(x => x > 0).length < 3) continue
    const change = 12 * Math.log2(to / from)
    if (Math.abs(change) >= 1.8) candidates.push({time: (i + 7.5) * step, change})
  }
  const highlights = []
  for (const c of candidates.sort((a,b) => Math.abs(b.change) - Math.abs(a.change))) {
    if (highlights.every(h => Math.abs(h.time - c.time) > 4)) highlights.push(c)
    if (highlights.length === 3) break
  }
  return { duration, step, offset: (size + maxLag) / (2 * rate), freq, quiet,
    coverage: voiced.length / (frames || 1), low: percentile(.1), high: percentile(.9),
    highlights: highlights.sort((a,b) => a.time - b.time) }
}

if (typeof module !== 'undefined') module.exports = { analyzePitch }
