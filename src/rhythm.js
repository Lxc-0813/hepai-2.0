// Look for transients on the separated accompaniment. Log energy in both
// the waveform and its first difference lets a drum hit stand out over bass.
function backingPulses(samples, rate = 44100) {
  const hop = Math.round(rate / 100)
  const energy = new Float32Array(Math.floor(samples.length / hop))
  for (let i = 0; i < energy.length; i++) {
    let power = 0, treble = 0
    for (let j = i*hop; j < (i+1)*hop; j++) {
      power += samples[j] ** 2
      treble += (samples[j] - (samples[j-1] || 0)) ** 2
    }
    energy[i] = Math.log1p(power/hop * 1e4) + Math.log1p(treble/hop * 1e5)
  }
  const pulses = []
  for (let i = 0; i < energy.length; i++) {
    const strength = energy[i] - Math.max(energy[i-1] || 0, energy[i-2] || 0)
    if (strength < .7) continue
    const time = i / 100, prev = pulses.at(-1)
    if (prev && time - prev.time < .1) {
      if (strength <= prev.strength) continue
      pulses.pop()
    }
    pulses.push({time, strength})
  }
  return pulses
}

// Fit a local pulse, without assuming the first note is on a beat. Vote for
// phase on a circular histogram at each tempo. Penalise both missed attacks
// and empty beats so a double-time grid does not win merely by being denser.
function estimateRhythm(events, duration, backing = []) {
  const notes = events.filter(e => e.pitch !== null).map(e => ({time:e.start, strength:1}))
  function fit(pulses, start, end) {
    const local = pulses.filter(p => p.time >= start-3 && p.time <= end+3)
    if (local.length < 5) return null
    const first = local[0].time, last = local.at(-1).time
    if (!local.some(p => p.time >= start-.5 && p.time <= end+.5)) return null
    const total = local.reduce((sum,p) => sum + p.strength, 0)
    const votes = new Float64Array(101)
    let best = null
    for (let bpm = 60; bpm <= 180; bpm++) {
      const period = 60/bpm, bins = Math.round(period*100)
      const expected = 1 + (last-first)/period
      votes.fill(0)
      let peak = 0
      for (const p of local) {
        const phase = (p.time-first)/period % 1 * bins
        for (let b = Math.ceil(phase-5); b <= phase+5; b++) {
          const bin = (b+bins) % bins
          votes[bin] += p.strength * (1 - ((b-phase)/5) ** 2)
          if (votes[bin] > votes[peak]) peak = bin
        }
      }
      const score = 2*votes[peak] / (total * (1 + expected/local.length))
      if (score < .60 || score <= (best?.score ?? 0)) continue
      const origin = first + peak/bins * period
      let hits = 0
      for (const p of local) {
        const beat = (p.time-origin)/period
        if (Math.abs(beat - Math.round(beat))*period < .05) hits++
      }
      // With very few observations any one coincidence can create a
      // plausible tempo. Require five aligned attacks in this window.
      if (hits >= 5 && hits >= .5*expected && hits >= .3*local.length)
        best = {origin, period, bpm, score, first, last}
    }
    return best
  }

  const segments = [], beats = []
  for (let start = 0; start < duration; start += 2) {
    const end = Math.min(duration,start+2)
    const band = backing.length && fit(backing,start,end)
    const pulse = band || fit(notes,start,end)
    if (!pulse) continue
    const {origin, period, bpm, first, last} = pulse
    const a = Math.max(start,first-period), b = Math.min(end,last+period)
    if (b <= a) continue
    // Adjacent fits may put the same beat on opposite sides of the join.
    // Include a small overlap, then keep just one mark for that beat.
    const overlap = segments.at(-1)?.end === a ? .06 : 0
    segments.push({start:a, end:b, bpm, source:band ? '伴奏' : '音符'})
    for (let n = Math.ceil((a-overlap-origin)/period-1e-8); ; n++) {
      const t = origin+n*period
      if (t >= b-1e-8) break
      if (!beats.length || t - beats.at(-1) > .55*period) beats.push(Math.max(0,t))
    }
  }
  // Integrate across tempo changes. A gap in the estimate leaves the whole
  // duration unknown. Keep measured seconds for seeking and for comparison.
  let index = 0
  for (const e of events) {
    delete e.beats
    if (e.pitch === null && !e.rest) continue
    while (index < segments.length && segments[index].end <= e.start) index++
    let t = e.start, length = 0
    for (let i = index; i < segments.length && t < e.end; i++) {
      const s = segments[i]
      if (s.start > t+1e-8) break
      const until = Math.min(s.end,e.end)
      length += (until-t) * s.bpm/60
      t = until
    }
    if (t >= e.end) e.beats = length
  }
  return {segments, beats}
}

if (typeof module !== 'undefined') module.exports = {backingPulses, estimateRhythm}
