// Features are calculated per recording, then averaged with one vote per song.
function profileMedian(values) {
  const x = values.slice().sort((a,b)=>a-b), i = x.length >> 1
  return x.length ? (x[i] + x[x.length-1-i]) / 2 : null
}

function profileTrack({duration,coverage,rhythm,events}) {
  const lengths = [], spacing = [], bins = [0,0,0,0], phrases = [], holds = []
  let run = [], example = null
  for (const n of events) {
    if (n.pitch === null || n.end-n.start < .119) {
      run = []
      continue
    }
    lengths.push(n.end-n.start)
    if (!example || n.end-n.start > example.end-example.start) example = n
    const last = run.at(-1)
    if (last && n.start-last.end > .15) run = []
    if (run.length) {
      const jump = Math.abs(n.pitch-last.pitch)
      bins[jump === 0 ? 0 : jump <= 2 ? 1 : jump <= 4 ? 2 : 3]++
      spacing.push(n.start-last.start)
      // Avoid chaining across likely octave errors in the listening examples.
      if (jump > 7) run = []
    }
    run.push(n)
    if (run.length < 4) continue
    const notes = run.slice(-4), first = notes[0]
    const steps = notes.slice(1).map((x,i)=>x.pitch-notes[i].pitch)
    const clip = {start:first.start,end:n.end,steps}
    if (notes.slice(0,3).every(x=>x.end-x.start<=.350001) && n.end-n.start>=.599999)
      holds.push({...clip, sustain:n.end-n.start})
    if (steps.includes(0) || new Set(notes.map(x=>x.pitch)).size < 3) continue
    // Compare inter-onset proportions independently of absolute tempo and pitch.
    const fractions = notes.slice(1).map((x,i)=>(x.start-notes[i].start)/(n.start-first.start))
    phrases.push({...clip,fractions})
  }
  const pairs = spacing.length
  const segments = rhythm?.segments ?? []
  const span = s => s.end-s.start
  const covered = segments.reduce((sum,s)=>sum+span(s),0)
  let bpm = null, best = 0
  if (covered >= .30*duration && covered >= 8) {
    for (const s of segments) {
      const weight = segments.reduce((v,x)=>v+(Math.abs(s.bpm-x.bpm)<=4 ? span(x) : 0),0)
      if (weight > best && weight >= .60*covered) {
        best = weight
        bpm = s.bpm
      }
    }
  }
  const reason = coverage < .15 ? '稳定音高不足 15%' : pairs < 12 ? '连续音程不足 12 组' : ''
  return {duration, coverage, covered, bpm, pairs, reason, count:lengths.length,
    bins:bins.map(n=>n/(pairs||1)), spacing:profileMedian(spacing), length:profileMedian(lengths),
    holds, phrases, example:example && {start:example.start,end:example.end}}
}

function listeningProfile(rows) {
  const valid = rows.filter(r=>r.track && !r.track.reason)
  const sum = f => valid.reduce((v,r)=>v+f(r.track),0)
  const duration = sum(t=>t.duration)
  const meanBins = [0,1,2,3].map(i=>sum(t=>t.bins[i])/(valid.length||1))
  const small = t => t.bins[0]+t.bins[1]
  const groups = new Map()
  for (const row of valid) {
    for (const p of row.track.phrases) {
      const key = p.steps.join(',')
      if (!groups.has(key)) groups.set(key,new Map())
      const group = groups.get(key)
      if (!group.has(row)) group.set(row,[])
      group.get(row).push(p)
    }
  }
  // Count distinct tracks first. Among tied shapes favour the one whose
  // strongest cross-track pair has the closest relative attack timing.
  let motif = null
  for (const group of groups.values()) {
    if (group.size < Math.max(2,motif?.size ?? 0)) continue
    const byTrack = Array.from(group)
    let error = Infinity, examples
    for (let i = 0; i < byTrack.length; i++) {
      const [a,left] = byTrack[i]
      for (let j = i+1; j < byTrack.length; j++) {
        const [b,right] = byTrack[j]
        for (const x of left) for (const y of right) {
          const d = x.fractions.reduce((s,f,k)=>s+Math.abs(f-y.fractions[k]),0)/2
          if (d < error) {
            error = d
            examples = [{row:a,clip:x},{row:b,clip:y}]
          }
        }
      }
    }
    if (!motif || group.size > motif.size || error < motif.error)
      motif = {size:group.size, steps:examples[0].clip.steps, examples, error, group}
  }
  const by = f => valid.slice().sort((a,b)=>f(b.track)-f(a.track))
  const byHolds = by(t=>t.holds.length)
  return {rows,valid,duration,meanBins,motif,
    tempoCoverage:duration ? sum(t=>t.covered)/duration : 0,
    tempoCount:sum(t=>Number(t.bpm!==null)),
    smallCount:sum(t=>Number(small(t)>.5)), pairs:sum(t=>t.pairs),
    spacing:profileMedian(valid.map(r=>r.track.spacing)),
    length:profileMedian(valid.map(r=>r.track.length)),
    holds:sum(t=>t.holds.length),holdCount:sum(t=>Number(t.holds.length>0)),
    smooth:by(small)[0], leaps:by(t=>t.bins[3])[0], longest:byHolds[0]}
}

if (typeof module !== 'undefined') module.exports = {profileTrack,listeningProfile}
