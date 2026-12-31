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

// B. A sparse self-similarity matrix over candidate phrases. Kept self-contained
// so the browser and the offline worker execute exactly the same algorithm.
function repetitionPhrases(events, rhythm, chroma) {
  const notes=events.filter(n=>Number.isFinite(n.pitch) && n.end-n.start>=.095)
  if (notes.length<4) return []
  const beats=rhythm?.beats || [], bins=32
  function beatAt(t) {
    let lo=0, hi=beats.length
    while (lo<hi) {
      const mid=(lo+hi)>>1
      if (beats[mid]<t) lo=mid+1
      else hi=mid
    }
    return lo
  }
  const edges=notes.map((n,i)=>{
    if (!i) return 1
    const last=notes[i-1], gap=n.start-last.end, k=beatAt(n.start)
    const close=Math.min(n.start-(beats[k-1] ?? -Infinity),(beats[k] ?? Infinity)-n.start)
    return Math.min(1,Math.max(0,gap)/.68 + (last.end-last.start>=.55 ? .28 : 0) +
      (close<.075 ? .12 : 0) + (Math.abs(n.pitch-last.pitch)>=4 ? .09 : 0))
  })
  edges.push(1)
  // Retain plausible alternative boundaries. Short unvoiced intervals can
  // be internal to a phrase. Do not interpolate across an instrumental break.
  const blocks=[], cuts=[0]
  for (let i=1;i<=notes.length;i++) {
    if (i===notes.length || notes[i].start-notes[i-1].end>=1.25) {
      cuts.push(i)
      blocks.push(cuts.splice(0))
      cuts.push(i)
      continue
    }
    const j=cuts.at(-1)
    if (notes[i].start-notes[j].start>=.84 || edges[i]>=.65) cuts.push(i)
    else if (cuts.length>1 && edges[i]>edges[j]) cuts[cuts.length-1]=i
  }
  function describe(a,b) {
    const start=notes[a].start, end=notes[b-1].end, length=end-start
    const grid=[start,...beats.slice(beatAt(start+.12),beatAt(end-.12)),end]
    const metered=grid.length>=5 && grid.every((t,i)=>!i || t-grid[i-1]<=1.05)
    const pitch=[], attack=[], harmony=[]
    let idx=a, voiced=0, low=Infinity, high=-Infinity
    for (let h=0;h<bins;h++) {
      const u=(h+.5)/bins, v=u*(grid.length-1), q=Math.floor(v)
      const t=metered ? grid[q]+(v-q)*(grid[q+1]-grid[q]) : start+u*length
      while (idx+1<b && notes[idx+1].start<=t) idx++
      const note=notes[idx], active=t<note.end
      pitch.push(active ? note.pitch : null)
      attack.push(active && t-note.start<.12)
      harmony.push(chroma?.[Math.floor(t*2)])
      if (active) {
        voiced++
        low=Math.min(low,note.pitch)
        high=Math.max(high,note.pitch)
      }
    }
    return {a,b,start,end,length,metered,pitch,attack,harmony,voiced,range:high-low,
      edge:(edges[a]+edges[b])/2,links:[]}
  }
  // Compare the diagonal of aligned sub-beat samples. One global pitch
  // shift per pair. The accompaniment alone can never qualify a match.
  const histogram=new Uint8Array(129)
  function score(x,y) {
    if (Math.min(x.range,y.range)<3 || Math.min(x.voiced,y.voiced)<16) return 0
    histogram.fill(0)
    let shift=0, mode=0, common=0, active=0
    for (let i=0;i<bins;i++) {
      const a=x.pitch[i], b=y.pitch[i]
      if (a!==null || b!==null) active++
      if (a===null || b===null) continue
      common++
      const d=Math.round(b-a), count=++histogram[d+64]
      if (count>mode) {shift=d;mode=count}
    }
    if (common<.64*active || mode<Math.max(9,.48*common)) return 0
    let melody=0, attacks=0, total=0, harmony=0, frames=0
    const matching=new Set()
    for (let i=0;i<bins;i++) {
      const a=x.pitch[i], b=y.pitch[i]
      if (x.attack[i] || y.attack[i]) total++
      if (x.attack[i] && y.attack[i]) attacks++
      if (a===null || b===null) continue
      const error=Math.abs(b-a-shift)
      melody+=error<.5 ? 1 : error<=1 ? .63 : error<=2 ? .2 : 0
      if (error<.5) matching.add(a)
      const c=x.harmony[i], d=y.harmony[i]
      if (!c || !d) continue
      for (let j=0;j<12;j++) harmony+=Math.min(c[j],d[(j+shift+72)%12])
      frames++
    }
    if (matching.size<3 || melody/common<.74) return 0
    const timing=total ? attacks/total : .5
    const s=.73*melody/common+.15*common/active+.12*timing
    const result=frames>=6 ? .94*s+.06*harmony/frames : s
    return result>=.79 ? Math.min(1,result) : 0
  }
  const windows=[]
  for (const block of blocks) {
    for (let i=0;i<block.length-1;i++) {
      const a=block[i], best=new Map()
      for (let j=i+1;j<block.length;j++) {
        const b=block[j], length=notes[b-1].end-notes[a].start
        if (length>12.5) break
        if (length<3.6 || b-a<4) continue
        // One strong ending per scale. No fixed number of notes.
        const scale=length<6 ? 5 : length<9 ? 8 : 11
        const strength=edges[b]-.08*Math.abs(length-scale)
        if (!best.has(scale) || strength>best.get(scale).strength) best.set(scale,{b,strength})
      }
      for (const {b} of best.values()) {
        const x=describe(a,b)
        if (x.voiced>=bins*.45 && x.range>=2) windows.push(x)
      }
    }
  }
  // Transfer strong boundary evidence from another rendition. Keep one
  // partner per overlapping region rather than counting sliding windows.
  const overlap=(x,y)=>x.start<y.end && y.start<x.end
  function link(x,y,similarity) {
    const quality=similarity+.09*y.edge
    if (x.links.some(p=>overlap(p.y,y) && p.quality>=quality)) return
    x.links=x.links.filter(p=>!overlap(p.y,y))
    x.links.push({y,similarity,quality})
    x.links.sort((a,b)=>b.quality-a.quality)
    if (x.links.length>4) x.links.pop()
  }
  windows.sort((x,y)=>x.length-y.length)
  for (let i=0;i<windows.length;i++) {
    const x=windows[i]
    for (let j=i+1;j<windows.length;j++) {
      const y=windows[j]
      if (x.length<.73*y.length) break
      if (overlap(x,y)) continue
      const s=score(x,y)
      if (s) {link(x,y,s);link(y,x,s)}
    }
  }
  for (const x of windows) {
    const support=x.links[0]
    x.rank=.34*x.edge+.14*x.voiced/bins+.10*Math.min(1,x.range/9)-
      .036*Math.abs(x.length-7.5)+(support ? .75*support.quality+.035*x.links.length : 0)
  }
  windows.sort((x,y)=>y.rank-x.rank || x.start-y.start)
  const taken=[], selected=[]
  // Estimate the local triad only when its chroma evidence is unambiguous.
  // A chord tone gets a small bonus. Non-chord tones may be anchors too.
  function chordTone(n) {
    const frame=chroma?.[Math.floor(n.start+n.end)]
    if (!frame) return false
    let top=0, second=0, hit=false
    for(let root=0;root<12;root++) for(const third of [3,4]) {
      const triad=[root,(root+third)%12,(root+7)%12]
      const values=triad.map(i=>frame[i]), mass=values[0]+values[1]+values[2]
      if (mass>top) {
        second=top
        top=mass
        hit=Math.min(...values)>=.065 && triad.includes(n.pitch%12)
      } else second=Math.max(second,mass)
    }
    return hit && top>=.45 && top-second>=.045
  }
  function clip(x) {
    const ns=notes.slice(x.a,x.b)
    const times=ns.map(n=>n.end-n.start).sort((a,b)=>a-b)
    const unit=Math.max(.22,times[times.length>>1])
    const salience=ns.map((n,i)=>{
      const d=n.end-n.start, k=beatAt(n.start)
      const beat=Math.min(n.start-(beats[k-1] ?? -Infinity),(beats[k] ?? Infinity)-n.start)<.085
      const turn=(n.pitch-ns[i-1]?.pitch)*(n.pitch-ns[i+1]?.pitch)>0
      return Math.min(1,.42*Math.min(1,d/(1.5*unit))+.26*Math.min(1,d/.58)+
        (beat ? .13 : 0)+(turn ? .08 : 0)+(chordTone(n) ? .11 : 0))
    })
    return {start:x.start,end:x.end,notes:ns,metered:x.metered,salience}
  }
  for (const x of windows) {
    if (taken.some(y=>overlap(x,y))) continue
    const peers=x.links.filter(p=>!taken.some(y=>overlap(p.y,y)))
    if (x.links.length && !peers.length) continue
    taken.push(x,...peers.map(p=>p.y))
    selected.push({...clip(x),repeats:peers.map(p=>({...clip(p.y),similarity:p.similarity}))})
    if (selected.length===15) break
  }
  return selected.sort((x,y)=>Number(!!y.repeats.length)-Number(!!x.repeats.length))
}

// A fragment can be shorter than the musical unit being replayed.
// Keep its actual match bounds distinct from the listening context.
function listeningContext(track,clip) {
  if (!clip || clip.chords || clip.repeats || clip.similarity!=null) return clip
  const focus=clip.focus ?? 0, length=clip.focusLength ?? (clip.focus==null ? clip.notes.length : 4)
  const first=clip.notes[focus], last=clip.notes[focus+length-1]
  if (!first || !last) return clip
  for (const phrase of track.passages || []) {
    for (const x of [phrase,...phrase.repeats]) {
      if (x.start>clip.start || x.end<clip.end) continue
      const at=x.notes.findIndex(n=>n.start===first.start)
      if (at<0 || !clip.notes.slice(focus,focus+length).every((n,i)=>x.notes[at+i]?.start===n.start)) continue
      return {...x,focus:at,focusLength:length,matchStart:first.start,matchEnd:last.end}
    }
  }
  // A baseline motif may fall between the selected windows. Find context
  // within the same vocal run, without crossing a long rest or a sustained note.
  if (clip.end-clip.start>=3.6 || !track.contextNotes) return clip
  const ns=track.contextNotes, at=ns.findIndex(n=>n.start===clip.start)
  if (at<0 || !clip.notes.every((n,i)=>ns[at+i]?.start===n.start)) return clip
  let left=at, right=at+clip.notes.length, best=null
  while (left>0 && ns[left].start-ns[left-1].end<1.25 && clip.end-ns[left-1].start<=10) left--
  while (right<ns.length && ns[right].start-ns[right-1].end<1.25 && ns[right].end-clip.start<=10) right++
  const edge=i=>!i || i===ns.length ? 1 :
    Math.min(1,(ns[i].start-ns[i-1].end)*1.6+(ns[i-1].end-ns[i-1].start>=.55 ? .35 : 0))
  for (let a=left;a<=at;a++) for (let b=at+clip.notes.length;b<=right;b++) {
    const start=ns[a].start,end=ns[b-1].end,span=end-start
    if (span<3.6 || span>10) continue
    const score=edge(a)+edge(b)-.17*Math.abs(span-7.5)-.035*Math.abs((clip.start-start)-(end-clip.end))
    if (!best || score>best.score) best={score,a,b,start,end}
  }
  if (!best) return clip
  return {start:best.start,end:best.end,notes:ns.slice(best.a,best.b),
    focus:at+focus-best.a,focusLength:length,matchStart:first.start,matchEnd:last.end}
}

function profileTrack({duration,coverage,rhythm,events,band}) {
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
  const passages=reason ? [] : repetitionPhrases(events,rhythm,band?.frames)
  if (band?.frames) {
    band={...band}
    delete band.frames
  }
  const contextNotes=reason ? [] : events.filter(n=>Number.isFinite(n.pitch) && n.end-n.start>=.095)
  return {passages,contextNotes,duration, coverage, covered, bpm, pairs, reason, count:lengths.length,band,
    timing:timing.map(v=>v/(pairs||1)),
    bins:bins.map(n=>n/(pairs||1)), spacing:profileMedian(spacing), length:profileMedian(lengths),
    holds, phrases, example, phraseCount:runs.filter(r=>r.length>=4).length}
}

function phraseDistance(x,y) {
  const distance = (a,b)=>a.reduce((s,v,i)=>s+Math.abs(v-b[i]),0)/2
  return Math.max(distance(x.fractions,y.fractions),distance(x.onsets,y.onsets))
}

function groupPhrases(valid) {
  const groups=new Map()
  for(const row of valid) {
    for(const phrase of row.track.phrases) {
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
function samplePhrasePairs(valid,random=Math.random) {
  const unique = new Map()
  for(const group of groupPhrases(valid).values()) {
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

// Each side picks its own indices. Only the anchors share a pitch and
// timing constraint. Preserve every intervening note in the audio and score.
function compareAnchors(x,ix,y,iy) {
  const n=ix.length
  if (n<2 || n!==iy.length) return null
  const a=x.notes, b=y.notes
  const span=(notes,ids)=>notes[ids.at(-1)].start-notes[ids[0]].start
  const left=span(a,ix), right=span(b,iy), ratio=right/left
  if (!(ratio>=.65 && ratio<=1.54)) return null
  const shift=b[iy[0]].pitch-a[ix[0]].pitch
  let timing=0, duration=0, skipped=0
  for (let k=0;k<n;k++) {
    const p=a[ix[k]], q=b[iy[k]]
    if (q.pitch-p.pitch!==shift) return null
    const d=Math.abs(Math.log((q.end-q.start)/(ratio*(p.end-p.start))))
    if (!(d<=.69)) return null
    duration+=d
    if (!k) continue
    const gap=p.start-a[ix[k-1]].start, other=q.start-b[iy[k-1]].start
    const error=Math.abs(Math.log(other/(gap*ratio)))
    if (!(gap>0 && other>0 && error<=.34)) return null
    timing+=error
    for (const [clip,ids] of [[x,ix],[y,iy]]) {
      const i=ids[k-1], j=ids[k]
      if (j-i>4) return null
      let fill=0
      for (let m=i+1;m<j;m++) {
        const note=clip.notes[m]
        if (clip.salience?.[m]>=.68) return null
        fill+=note.end-note.start
        skipped++
      }
      if (fill>.50*(clip.notes[j].start-clip.notes[i].start)) return null
    }
  }
  const pitches=ix.map(i=>a[i].pitch)
  const weak=n<3 || Math.min(left,right)<2.4 || new Set(pitches).size<3 ||
    Math.max(...pitches)-Math.min(...pitches)<4
  const similarity=1-.48*timing/(n-1)-.34*duration/n-.06*skipped/(2*n)
  return {weak,similarity,shift,ratio,skipped}
}

// A three-anchor index retrieves candidates. Extend to the longest consistent
// sequence instead of displaying the index key as the match. Never chain
// A~B~C into an unsupported A~C claim. Bound stale postings for large lists.
function skeletonGroups(rows,limit=10) {
  const index=new Map(), groups=new Map()
  // Conservative title heuristic for alternate versions. Leave unidentified
  // local files distinct. Never infer the work from a melodic match itself.
  const work=row=>row.workId || (row.title || row.name || '').normalize('NFKC').toLowerCase()
    .split(' · ')[0].replace(/\.[a-z0-9]{2,5}$/i,'').replace(/\s*\([^()]*\)\s*$/,'').trim()
  const works=new Map(rows.map(row=>[row,work(row) || row]))
  for (const [r,row] of rows.entries()) {
    if (row.omitted || row.track?.reason) continue
    for (const [c,clip] of (row.track?.passages || []).entries()) {
      const seen=new Set()
      for (const threshold of [.68,.58,.49,.40,.32,.23]) {
        const ids=clip.notes.map((_,i)=>i).filter(i=>clip.salience?.[i]>=threshold)
        if (ids.length<3 || seen.has(ids.join())) continue
        seen.add(ids.join())
        for (let i=0;i+2<ids.length;i++) {
          const pitch=k=>clip.notes[ids[i+k]].pitch
          const key=(pitch(1)-pitch(0))+','+(pitch(2)-pitch(1))
          if (key==='0,0') continue
          if (!index.has(key)) index.set(key,[])
          const bucket=index.get(key)
          for (const ref of bucket) {
            if (works.get(ref.row)===works.get(row)) continue
            const x=ref.clip, a=ref.ids, j=ref.i
            let best
            for(let n=3;i+n<=ids.length && j+n<=a.length;n++) {
              if (pitch(n-1)-pitch(0)!==x.notes[a[j+n-1]].pitch-x.notes[a[j]].pitch) break
              const ix=a.slice(j,j+n), iy=ids.slice(i,i+n)
              const m=compareAnchors(x,ix,clip,iy)
              if (!m || m.weak || m.similarity<.82) continue
              best={...m,ix,iy}
            }
            if (!best) continue
            const id=ref.id+':'+best.ix.join()
            if (!groups.has(id)) groups.set(id,{ref,ix:best.ix,peers:new Map()})
            const g=groups.get(id)
            if ((g.peers.get(works.get(row))?.similarity ?? 0)<best.similarity)
              g.peers.set(works.get(row),{...best,row,clip})
          }
          bucket.push({id:r+'-'+c,row,clip,ids,i})
          if (bucket.length>200) bucket.shift()
        }
      }
    }
  }
  const result=[], used=new Set()
  for (const g of groups.values()) {
    const peers=[...g.peers.values()]
    g.best=peers.sort((a,b)=>b.similarity-a.similarity)[0]
    g.rank=g.best.similarity+.18*Math.min(7,g.ix.length)+.075*Math.log2(peers.length)
      -.008*g.best.skipped+(g.best.skipped ? .10 : 0)+(g.ref.clip.repeats?.length && g.best.clip.repeats?.length ? .04 : 0)
  }
  for (const {ref,ix,peers,best} of [...groups.values()].sort((a,b)=>b.rank-a.rank)) {
    if (used.has(ref.clip) || used.has(best.clip)) continue
    const example=(r,ids)=>({row:r.row,clip:{...r.clip,anchors:ids,focus:ids[0]}})
    result.push({size:1+peers.size,similarity:best.similarity,skipped:best.skipped,
      examples:[example(ref,ix),example(best,best.iy)]})
    used.add(ref.clip)
    used.add(best.clip)
    if (result.length>=limit) break
  }
  return result
}

function listeningProfile(rows) {
  const valid = rows.filter(r=>r.track && !r.track.reason && !r.omitted)
  const sum = f => valid.reduce((v,r)=>v+f(r.track),0)
  const duration = sum(t=>t.duration)
  const meanBins = [0,1,2,3].map(i=>sum(t=>t.bins[i])/(valid.length||1))
  const small = t => t.bins[0]+t.bins[1]
  const groups = groupPhrases(valid)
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
  return {rows,valid,duration,meanBins,motif,skeletons:skeletonGroups(valid),
    tempoCoverage:duration ? sum(t=>t.covered)/duration : 0,
    tempoCount:sum(t=>Number(t.bpm!==null)),
    smallCount:sum(t=>Number(small(t)>.5)), pairs:sum(t=>t.pairs),
    phraseCount:sum(t=>t.phraseCount),spacing:profileMedian(valid.map(r=>r.track.spacing)),
    length:profileMedian(valid.map(r=>r.track.length)),
    holds:sum(t=>t.holds.length),holdCount:sum(t=>Number(t.holds.length>0)),
    smooth:by(small)[0], leaps:by(t=>t.bins[3])[0], longest:byHolds[0]}
}

if (typeof module !== 'undefined') module.exports = {compareAnchors,skeletonGroups,repetitionPhrases,listeningContext,profileTrack,listeningProfile,segmentPhrases,samplePhrasePairs}
