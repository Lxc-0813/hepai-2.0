// Convert detected frames to time-based numbered notation. No beat grid assumed.
function transcribe({freq, quiet, duration, step, offset}) {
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
    if (end - start < .11) return
    const a = Math.max(0, Math.ceil((start-offset)/step)), b = Math.min(freq.length,Math.ceil((end-offset)/step))
    let silent = 0
    for (let i = a; i < b; i++) if (quiet?.[i]) silent++
    const rest = b > a && silent >= .7 * (b-a)
    events.push({start,end,pitch:null,rest})
  }
  let cursor = 0
  for (const n of notes) {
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
