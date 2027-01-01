// Features are calculated per recording, then averaged with one vote per song.
function profileMedian(values) {
  const x = values.slice().sort((a,b)=>a-b), i = x.length >> 1
  return x.length ? (x[i] + x[x.length-1-i]) / 2 : null
}

// Keep whole, non-overlapping phrases. A rest or an untracked interval is
// a hard boundary. A long release relative to the local pulse can close a
// phrase even when the next attack immediately follows it.
function segmentPhrases(events) {
  const phrases = []
  let run = []
  function finish() {
    if (run.length) phrases.push(run)
    run = []
  }
  for (const n of events) {
    if (n.pitch === null || n.end-n.start < .119) {
      finish()
      continue
    }
    const last = run.at(-1)
    if (last && n.start-last.end > .15) finish()
    else if (run.length>=3) {
      const local = profileMedian(run.slice(-6,-1).map(x=>x.end-x.start))
      const held = last.end-last.start
      const resolved = last.beats===undefined ? held>=.55 : last.beats>=1
      if (resolved && held>=1.8*local && held>=.4) finish()
    }
    run.push(n)
  }
  finish()
  return phrases
}

function profileTrack(input) {
  const {duration,coverage,rhythm,events,band}=input
  // Keep the existing interval statistics and exact local motif matcher as
  // controls. The new partition supplies context, not extra matched notes.
  const split=typeof module==='undefined' ? segmentByRules : require('./phrase-rules.js').segmentByRules
  const partition=split(input)
  const lines=partition.filter(line=>!line.reject)
  const primary=lines.reduce((best,line)=>!best || line.quality>best.quality ? line : best,null)
  const lengths = [], spacing = [], bins = [0,0,0,0], phrases = [], holds = []
  const runs = segmentPhrases(events)
  let example = null
  for (const notes of runs) {
    const start = notes[0].start, end = notes.at(-1).end
    const durations = notes.map(x=>x.end-x.start)
    lengths.push(...durations)
    const steps = notes.slice(1).map((x,i)=>{
      const step = x.pitch-notes[i].pitch, jump = Math.abs(step)
      bins[jump === 0 ? 0 : jump <= 2 ? 1 : jump <= 4 ? 2 : 3]++
      spacing.push(x.start-notes[i].start)
      return step
    })
    // A suspect octave jump disqualifies the phrase as an example. Never
    // trim the offending note and call the remaining fragment a whole phrase.
    if (steps.some(x=>Math.abs(x)>7)) continue
    const clip = {start,end,notes,steps}
    if (!example || notes.length>example.notes.length) example = clip
    if (notes.length < 4) continue
    for (let i=3;i<notes.length;i++) {
      if (durations[i]>=.599999 && durations.slice(i-3,i).every(d=>d<=.350001))
        holds.push({...clip, focus:i-3, sustain:durations[i]})
    }
    if (new Set(notes.map(x=>x.pitch)).size < 3) continue
    const total = durations.reduce((a,b)=>a+b,0)
    const fractions = durations.map(d=>d/total)
    const onsets = notes.slice(1).map((x,i)=>(x.start-notes[i].start)/(notes.at(-1).start-start))
    phrases.push({...clip,fractions,onsets})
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
  const timing = [0,0,0,0]
  for (const s of spacing) timing[s<.2 ? 0 : s<.3 ? 1 : s<.5 ? 2 : 3]++
  return {duration, coverage, covered, bpm, pairs, reason, count:lengths.length,band,
    timing:timing.map(v=>v/(pairs||1)),
    bins:bins.map(n=>n/(pairs||1)), spacing:profileMedian(spacing), length:profileMedian(lengths),
    holds, phrases, example, phraseCount:runs.filter(r=>r.length>=4).length,
    lines,primary,partitionCount:partition.length}
}

function phraseDistance(x,y) {
  const distance = (a,b)=>a.reduce((s,v,i)=>s+Math.abs(v-b[i]),0)/2
  return Math.max(distance(x.fractions,y.fractions),distance(x.onsets,y.onsets))
}

function groupPhrases(valid,context) {
  const groups=new Map()
  for(const row of valid) {
    for(const phrase of row.track.phrases) {
      if(context && !context(row.track,phrase)) continue
      const key=phrase.steps.join(',')
      if(!groups.has(key)) groups.set(key,new Map())
      const members=groups.get(key)
      if(!members.has(row)) members.set(row,[])
      members.get(row).push(phrase)
    }
  }
  return groups
}

// Keep at most one match per pair of recordings before sampling. Repeated
// choruses within a track cannot fill the whole listening test.
function samplePhrasePairs(valid,random=Math.random,context) {
  const unique = new Map()
  for(const group of groupPhrases(valid,context).values()) {
    const rows=Array.from(group.keys())
    for(let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++) {
      const a=rows[i], b=rows[j], key=a.index+'-'+b.index
      for(const left of group.get(a)) for(const right of group.get(b)) {
        const distance=phraseDistance(left,right)
        if (distance>.18 || distance>=(unique.get(key)?.distance ?? Infinity)) continue
        unique.set(key,{distance,examples:[{row:a,clip:left},{row:b,clip:right}]})
      }
    }
  }
  const remaining=Array.from(unique.values()), result=[], used=new Set()
  while (result.length<10 && remaining.length) {
    const fresh=remaining.filter(pair=>pair.examples.every(x=>!used.has(x.clip)))
    const options=fresh.length ? fresh : remaining
    const pair=options[Math.floor(random()*options.length)]
    for (const x of pair.examples) used.add(x.clip)
    result.push(pair)
    remaining.splice(remaining.indexOf(pair),1)
  }
  return result
}

function listeningProfile(rows,context,discover) {
  const dedupe=typeof module==='undefined'?uniqueWorks:require('./playlist.js').uniqueWorks
  const selected = dedupe(rows.filter(r=>r.track && !r.omitted))
  const valid = selected.filter(r=>!r.track.reason)
  const sum = f => valid.reduce((v,r)=>v+f(r.track),0)
  const duration = sum(t=>t.duration)
  const meanBins = [0,1,2,3].map(i=>sum(t=>t.bins[i])/(valid.length||1))
  const small = t => t.bins[0]+t.bins[1]
  const patterns=discover?.(valid)
  const groups = patterns ? new Map() : groupPhrases(valid,context)
  // Require every counted track to match the same complete reference
  // phrase, including the release of its last note.
  let motif = null
  for (const group of groups.values()) {
    if (group.size < Math.max(2,motif?.size ?? 0)) continue
    for (const [row,left] of group) for (const clip of left) {
      const matches = new Map([[row,[clip]]])
      let error = Infinity, other
      for (const [b,right] of group) {
        if (row===b) continue
        let best = Infinity, closest
        for (const y of right) {
          const d = phraseDistance(clip,y)
          if (d<best) { best=d; closest=y }
        }
        if (best>.18) continue
        matches.set(b,[closest])
        if (best<error) { error=best; other={row:b,clip:closest} }
      }
      const size = matches.size, steps = clip.steps
      if (!other || size<(motif?.size ?? 2)) continue
      if (motif && size===motif.size && (steps.length<motif.steps.length ||
          (steps.length===motif.steps.length && error>=motif.error))) continue
      motif = {size,steps,examples:[{row,clip},other],error,group:matches}
    }
  }
  const by = f => valid.slice().sort((a,b)=>f(b.track)-f(a.track))
  const byHolds = by(t=>t.holds.length)
  return {rows,selected,valid,duration,meanBins,motif,patterns,
    tempoCoverage:duration ? sum(t=>t.covered)/duration : 0,
    tempoCount:sum(t=>Number(t.bpm!==null)),
    smallCount:sum(t=>Number(small(t)>.5)), pairs:sum(t=>t.pairs),
    phraseCount:sum(t=>t.phraseCount),spacing:profileMedian(valid.map(r=>r.track.spacing)),
    length:profileMedian(valid.map(r=>r.track.length)),
    holds:sum(t=>t.holds.length),holdCount:sum(t=>Number(t.holds.length>0)),
    smooth:by(small)[0], leaps:by(t=>t.bins[3])[0], longest:byHolds[0]}
}

if (typeof module !== 'undefined') module.exports = {profileTrack,listeningProfile,segmentPhrases,samplePhrasePairs,profileMedian}
