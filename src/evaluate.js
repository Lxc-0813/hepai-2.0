// Compare monophonic notes in recording time. The reference uses integer
// MIDI pitches, with ties already joined. Rests are gaps between notes.
function evaluateScore(events, reference, duration) {
  const {from = 0, to = duration, notes} = reference ?? {}
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to > duration || from >= to)
    throw Error('复测区间应在录音时长内，且 from 小于 to。')
  if (!Array.isArray(notes) || !notes.length)
    throw Error('参考谱需要非空的 notes 数组。')
  for (const [i, note] of notes.entries()) {
    const {start,end,pitch} = note ?? {}
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
        !Number.isInteger(pitch) || pitch < 0 || pitch > 127 || (i && start < notes[i-1].end-1e-8))
      throw Error('请检查参考谱第 '+(i+1)+' 个音符的起止秒数、音高及是否重叠。')
  }
  const inRange = n => n.pitch !== null && n.start >= from && n.start < to
  const expected = notes.filter(inRange), actual = events.filter(inRange)
  if (!expected.length) throw Error('复测区间内没有参考音符。')

  // Each predicted onset can count only once. If the closest prediction
  // has been taken, try reassigning its owner before giving up a match.
  const tolerance = .1 + 1e-8
  let first = 0
  const candidates = expected.map(n => {
    while (first < actual.length && actual[first].start < n.start-tolerance) first++
    const ids = []
    for (let j = first; j < actual.length && actual[j].start <= n.start+tolerance; j++)
      if (actual[j].pitch === n.pitch) ids.push(j)
    return ids.sort((a,b) => Math.abs(actual[a].start-n.start)-Math.abs(actual[b].start-n.start))
  })
  // In an ambiguous pair with just one prediction, prefer the smaller
  // onset error even if the later reference note comes second in the file.
  const error = i => Math.abs(actual[candidates[i][0]].start-expected[i].start)
  const order = candidates.flatMap((ids,i) => ids.length ? [i] : []).sort((a,b)=>error(a)-error(b))
  function match(checkEnd) {
    const owner = new Int32Array(actual.length).fill(-1)
    function assign(i, seen) {
      const n = expected[i]
      for (const j of candidates[i]) {
        if (seen.has(j)) continue
        if (checkEnd && Math.abs(n.end-actual[j].end) > Math.max(.05,(n.end-n.start)*.2)+1e-8) continue
        seen.add(j)
        if (owner[j] === -1 || assign(owner[j],seen)) {
          owner[j] = i
          return true
        }
      }
      return false
    }
    let count = 0
    for (const i of order) if (assign(i,new Set())) count++
    return {owner,count}
  }
  const {owner,count} = match(false)
  const matched = new Set(owner), issues = []
  let repeats = 0, missed = 0, extra = 0
  for (let i = 1; i < expected.length; i++) {
    const prev = expected[i-1], n = expected[i]
    if (n.pitch !== prev.pitch || n.start-prev.end > .05+1e-8) continue
    repeats++
    if (!matched.has(i)) {
      missed++
      issues.push({time:n.start, label:'漏分候选'})
    }
  }
  // An unmatched attack well inside an already matched sustain may be an
  // extra cut. Errors near either edge require separate timing inspection.
  let i = 0
  for (const [j,n] of actual.entries()) {
    if (owner[j] !== -1) continue
    while (i < expected.length && expected[i].end <= n.start) i++
    const ref = expected[i]
    if (ref && matched.has(i) && n.pitch === ref.pitch &&
        n.start > ref.start+tolerance && n.start < ref.end-tolerance) {
      extra++
      issues.push({time:n.start,label:'误切候选'})
    }
  }
  const f1 = hits => 2*hits/(actual.length+expected.length)
  return {
    predicted:actual.length, expected:expected.length, count, repeats, missed, extra,
    precision:actual.length ? count/actual.length : null, recall:count/expected.length,
    f1:f1(count), offsetF1:f1(match(true).count), issues:issues.sort((a,b)=>a.time-b.time)
  }
}

if (typeof module !== 'undefined') module.exports = {evaluateScore}
