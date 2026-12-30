// Refine the edges of a stable pitch run using 10 ms RMS blocks. A dropout in
// the pitch tracker alone is never evidence of a second articulation.
function articulate(notes, levels, duration, rhythm) {
  if (!levels) return notes
  const result = []
  const silent = .0032
  let segment = 0
  // Judge a possible second attack against neighbouring note values. Never
  // create an attack from the grid, or move the measured time onto a beat.
  function plausible(start, release, attack, end, depth, quiet, typical) {
    const segments = rhythm?.segments ?? []
    while (segment < segments.length && segments[segment].end <= attack) segment++
    const local = segments[segment]
    const beat = local && local.start <= attack ? 60/local.bpm : 0
    const short = Math.min(release-start, end-attack)
    if (short < .10-1e-8) return false
    // A real silence is stronger evidence than amplitude modulation.
    if (quiet) return true
    const minimum = Math.max(.12, Math.min(.18, beat ? beat/4 : typical*.5))
    if (short < minimum-1e-8) return false
    if (!beat || depth <= .2) return true
    const fits = seconds => {
      const beats = seconds/beat
      // Allow binary subdivisions and triplets with a small performance margin.
      return [4,3].some(d => Math.abs(beats - Math.round(beats*d)/d)*beat <= .035)
    }
    return fits(attack-start) && (fits(end-attack) || end-attack >= beat)
  }
  function edge(time, direction) {
    const at = Math.round(time * 100)
    // Search outwards for the nearest transition to/from silence. Leave
    // legato pitch changes alone if there is no acoustic boundary.
    for (let d = 0; d <= 5; d++) {
      for (const i of [at-d, at+d]) {
        if (i < 0 || i > levels.length) continue
        const left = levels[i-1] || 0, right = levels[i] || 0
        if (direction === 1 ? left < silent && right >= silent : left >= silent && right < silent)
          return Math.min(duration, i / 100)
      }
    }
    return time
  }
  for (let n = 0; n < notes.length; n++) {
    const note = notes[n], pitch = note.pitch
    let start = Math.max(result.at(-1)?.end ?? 0, edge(note.start, 1))
    const end = Math.min(notes[n+1]?.start ?? duration, edge(note.end, -1))
    const nearby = notes.slice(Math.max(0,n-4),n+5)
      .filter(x=>x!==note && x.end>start-3 && x.start<end+3)
      .map(x=>x.end-x.start).sort((a,b)=>a-b)
    const typical = nearby[nearby.length>>1] ?? .28
    // Require a valley with sustained energy on both sides and a rapid
    // recovery. A gentle swell or one weak block must not chop up a sustain.
    for (let i = Math.ceil(start*100)+10; i <= Math.floor(end*100)-10; i++) {
      const floor = Math.max(levels[i-2], levels[i-1])
      const after = Math.min(levels[i+1], levels[i+2], levels[i+3])
      if (after < silent || floor > .38*after || levels[i] < .28*after) continue
      let j = i-2
      while (j > i-12 && levels[j-1] < Math.max(silent, floor*2.2)) j--
      const before = Math.min(levels[j-1], levels[j-2], levels[j-3])
      if (j<3 || before < silent || floor > .45*before) continue
      const depth = floor/Math.min(before,after)
      if (!plausible(start,j/100,i/100,end,depth,floor<silent,typical)) continue
      result.push({start, end:j/100, pitch})
      start = i/100
      i += 9
    }
    result.push({start, end, pitch})
  }
  return result
}

// Convert detected frames to time-based numbered notation. Never snap playback.
function transcribe({freq, quiet, duration, step, offset, levels}, timing) {
  const midi = Array.from(freq, f => f > 0 ? 69 + 12 * Math.log2(f / 440) : null)
  const values = midi.map((value, i) => {
    const local = midi.slice(Math.max(0, i-2), i+3).filter(x => x !== null).sort((a,b) => a-b)
    if (local.length < 2 || (value === null && local.length < 3)) return null
    return local[Math.floor(local.length/2)]
  })
  const runs = []
  for (let i = 0; i < values.length; i++) {
    const x = values[i], prev = runs.at(-1)
    // Hysteresis avoids flipping back and forth at semitone boundaries.
    const pitch = x === null ? null :
      (prev && prev.pitch !== null && Math.abs(x-prev.pitch) <= .67 ? prev.pitch : Math.round(x))
    if (prev && prev.pitch === pitch) prev.last = i+1
    else runs.push({first:i, last:i+1, pitch})
  }
  const notes = []
  const boundary = i => Math.max(0, Math.min(duration, offset + (i-.5)*step))
  for (const run of runs) {
    if (run.pitch === null || run.last - run.first < 4) continue
    const start = boundary(run.first), end = boundary(run.last)
    const prev = notes.at(-1)
    if (prev && prev.pitch === run.pitch && start - prev.end <= step*2.1) prev.end = end
    else notes.push({start, end, pitch:run.pitch})
  }
  const events = []
  function gap(start, end) {
    if (end - start + 1e-8 < (levels ? .06 : .11)) return
    const a = levels ? Math.round(start*100) : Math.max(0, Math.ceil((start-offset)/step))
    const b = levels ? Math.round(end*100) : Math.min(freq.length,Math.ceil((end-offset)/step))
    let silent = 0
    for (let i = a; i < b; i++) if (levels ? levels[i] < .0032 : quiet?.[i]) silent++
    const rest = b > a && silent >= .7 * (b-a)
    if (rest || end - start >= .11) events.push({start,end,pitch:null,rest})
  }
  let cursor = 0
  // Estimate timing before accepting amplitude-based splits to avoid
  // reinforcing spurious attacks. The caller re-measures the final score.
  const rhythm = timing?.(notes)
  for (const n of articulate(notes, levels, duration, rhythm)) {
    gap(cursor,n.start)
    events.push(n)
    cursor = n.end
  }
  gap(cursor, duration)
  return events
}

function numberLabel(pitch, tonic = 0) {
  const delta = pitch - 60 - tonic
  const symbol = ['1','♯1','2','♯2','3','4','♯4','5','♯5','6','♯6','7'][(delta%12+12)%12]
  return {symbol, octave:Math.floor(delta/12)}
}

// Prefer page breaks between notes, not inside them. Split long sustains and gaps.
function scorePages(events, duration, width) {
  const span = Math.min(8, Math.max(1, Math.floor(width / 205)))
  const pages = []
  let first = 0, start = 0
  while (start < duration) {
    let end = Math.min(duration, start+span)
    while (first < events.length && events[first].end <= start) first++
    const items = []
    for (let i = first; i < events.length && events[i].start < end; i++) {
      const event = events[i]
      if (event.end > end && event.start > start + .55*span && event.start - start > .4) {
        end = event.start
        break
      }
      if (event.end > end && event.end - end < .12) end = event.end
      items.push(event)
    }
    pages.push({start,end,items})
    start = end
  }
  return pages
}
if (typeof module !== 'undefined') module.exports = {transcribe, numberLabel, scorePages}
