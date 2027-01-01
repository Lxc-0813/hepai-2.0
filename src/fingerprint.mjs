// G1 · local matches in two monophonic event streams, in recording seconds.
// A collision is a proposal. Only triples on the final one-to-one path count.
export const config = Object.freeze({
  minDuration: .10, maxRest: .75, maxStep: 3, maxWidth: 5,
  minSpan: .38, maxSpan: 3.6, maxInterval: 12, logRatioTolerance: .38,
  maxScale: 1.6, timeTolerance: .115, minNotes: 5, minVotes: 4,
  minCoverage: .62, minSeconds: 1.6, minRange: 3, topPerPair: 3, accentWeight: .03
})

const { maxStep, maxWidth, logRatioTolerance, maxScale, timeTolerance } = config
const length = note => note.end - note.start
const average = xs => xs.reduce((sum,x) => sum+x, 0) / xs.length
const span = (notes, i, j) => notes[j].start - notes[i].start

// Pulse peaks in the v1 cache come from the accompaniment. An absent peak
// is unknown. Never treat two missing accents as a perfect match.
function noteEvents({events, pulses = [], duration}) {
  if (!Array.isArray(events) || !Number.isFinite(duration) || duration <= 0)
    throw Error('无效的录音时长或事件表')
  const peaks = pulses.filter(p => Number.isFinite(p.time) && Number.isFinite(p.strength) && p.strength > 0)
    .sort((a,b) => a.time-b.time)
  const notes = []
  let section = 0, cursor = 0
  for (const {start,end,pitch,accent} of events) {
    if (pitch == null) continue
    if (![start,end,pitch].every(Number.isFinite) || start < 0 || end <= start ||
        end > duration + 1e-6 || start < notes.at(-1)?.end - 1e-6)
      throw Error('音符无效、重叠或超出录音')
    if (end-start < config.minDuration - 1e-6) continue
    if (start - notes.at(-1)?.end > config.maxRest) section++
    while (cursor < peaks.length && peaks[cursor].time < start-.08) cursor++
    let strength = null
    for (let p = cursor; p < peaks.length && peaks[p].time <= start+.08; p++)
      strength = Math.max(strength,peaks[p].strength)
    notes.push({start,end:Math.min(duration,end),pitch:Math.round(pitch),section,
      accent:Number.isFinite(accent) ? accent : strength})
  }
  return notes
}

function triple(notes,i,j,k) {
  const a = notes[i], b = notes[j], c = notes[k], width = c.start-a.start
  if (a.section !== c.section || width < config.minSpan-1e-8 || width > config.maxSpan+1e-8) return
  const d1 = b.pitch-a.pitch, d2 = c.pitch-b.pitch
  if ((!d1 && !d2) || Math.abs(d1)>config.maxInterval || Math.abs(d2)>config.maxInterval) return
  const ratio = Math.log2((b.start-a.start)/(c.start-b.start))
  const durations = [length(a)/width,length(b)/width,length(c)/width]
  const accents = [a,b,c].map(n => n.accent)
  // Signed intervals and the quantized log IOI ratio are the retrieval key.
  // Durations and accent ordering are softer evidence, checked after alignment.
  return {i,j,k,width,ratio,durations,accents,prefix:d1+','+d2+',',
    bin:Math.floor(ratio/logRatioTolerance)}
}

export function buildFingerprints(input) {
  const notes = noteEvents(input), index = new Map(), triples = []
  for (let i = 0; i < notes.length; i++) {
    for (let j = i+1; j <= i+maxStep && j < notes.length; j++) {
      for (let k = j+1; k <= Math.min(j+maxStep,i+maxWidth) && k < notes.length; k++) {
        const t = triple(notes,i,j,k)
        if (!t) continue
        const key = t.prefix+t.bin
        if (!index.has(key)) index.set(key,[])
        index.get(key).push(t)
        triples.push(t)
      }
    }
  }
  return {notes,index,triples,duration:input.duration}
}

// Each exact note pair already fixes the transposition. Votes from different
// alignment hypotheses here only prune seeds, never enter the final score.
function seeds(a,b) {
  const n = b.notes.length
  const support = new Uint16Array(a.notes.length*n), hits = []
  for (const x of a.triples) {
    for (let bin = x.bin-1; bin <= x.bin+1; bin++) {
      const bucket = b.index.get(x.prefix+bin)
      if (!bucket) continue
      for (const y of bucket) {
        if (Math.abs(x.ratio-y.ratio) > logRatioTolerance) continue
        const scale = y.width/x.width
        if (Math.max(scale,1/scale) > maxScale+1e-8) continue
        support[x.i*n+y.i]++
        support[x.j*n+y.j]++
        support[x.k*n+y.k]++
        hits.push(x,y)
      }
    }
  }
  return {support,hits,n}
}

function extend(a,b,x,y,step,scale,path) {
  const shift = b[y].pitch-a[x].pitch, tolerance = timeTolerance*Math.sqrt(scale)
  let i = x, j = y
  while (true) {
    let next, best = Infinity
    for (let u = i+step; a[u]?.section === a[i].section && Math.abs(u-i) <= maxStep; u+=step) {
      for (let v = j+step; b[v]?.section === b[j].section && Math.abs(v-j) <= maxStep; v+=step) {
        if (b[v].pitch-a[u].pitch !== shift) continue
        const error = Math.abs(span(b,y,v)-scale*span(a,x,u))
        const skipped = Math.abs(u-i)+Math.abs(v-j)-2
        const cost = skipped+error/tolerance
        if (error <= tolerance && cost < best) { next = [u,v]; best = cost }
      }
      if (best < 1) break
    }
    if (!next) break
    path.push(next)
    i = next[0]
    j = next[1]
  }
}

// Reduced major axis fit: both streams have onset error. Exchange the two
// songs and scale is inverted, with the same normalized timing residual.
function fit(a,b,path) {
  const meanA = average(path.map(([i]) => a[i].start))
  const meanB = average(path.map(([,j]) => b[j].start))
  let varianceA = 0, varianceB = 0
  for (const [i,j] of path) {
    varianceA += (a[i].start-meanA)**2
    varianceB += (b[j].start-meanB)**2
  }
  const scale = Math.sqrt(varianceB/varianceA), offset = meanB-scale*meanA
  if (scale < 1/maxScale-1e-8 || scale > maxScale+1e-8) return
  const errors = path.map(([i,j]) => Math.abs(b[j].start-(scale*a[i].start+offset)))
  const tolerance = timeTolerance*Math.sqrt(scale)
  if (Math.max(...errors) > tolerance) return
  return {scale,offset,meanError:average(errors),maxError:Math.max(...errors)}
}

// Enumerate each compatible triple just once. A run of unrelated local
// coincidences must not bridge an unsupported point in the reported path.
function evidence(a,b,path) {
  const covered = new Set(), durations = [], accents = []
  for (let u = 0; u < path.length-2; u++) {
    const [i,p] = path[u]
    for (let v = u+1; v < path.length-1; v++) {
      const [j,q] = path[v]
      if (j-i > maxStep || q-p > maxStep) break
      for (let w = v+1; w < path.length; w++) {
        const [k,r] = path[w]
        if (k-j > maxStep || r-q > maxStep || k-i > maxWidth || r-p > maxWidth) break
        const x = triple(a,i,j,k), y = triple(b,p,q,r)
        if (!x || !y || Math.abs(x.ratio-y.ratio) > logRatioTolerance ||
            Math.max(x.width/y.width,y.width/x.width) > maxScale+1e-8) continue
        covered.add(u).add(v).add(w)
        durations.push(average(x.durations.map((d,s) => Math.min(d/y.durations[s], y.durations[s]/d))))
        for (const [l,h] of [[0,1],[1,2],[0,2]]) {
          if ([x.accents[l],x.accents[h],y.accents[l],y.accents[h]].includes(null)) continue
          const dx = Math.sign(x.accents[l]-x.accents[h]), dy = Math.sign(y.accents[l]-y.accents[h])
          accents.push(1-Math.abs(dx-dy)/2)
        }
      }
    }
  }
  if (covered.size !== path.length || durations.length < config.minVotes) return
  return {votes:durations.length,duration:average(durations),accent:accents.length ? average(accents) : null,
    accentComparisons:accents.length}
}

function verify(a,b,path) {
  const [i,j] = path[0], [k,l] = path.at(-1)
  const coverage = path.length/Math.max(k-i+1,l-j+1)
  if (coverage < config.minCoverage || Math.min(a[k].end-a[i].start,b[l].end-b[j].start) < config.minSeconds) return
  const pitches = path.map(([u]) => a[u].pitch)
  if (new Set(pitches).size < 3 || Math.max(...pitches)-Math.min(...pitches) < config.minRange) return
  const line = fit(a,b,path)
  if (!line) return
  const e = evidence(a,b,path)
  if (!e) return
  const timing = 1-line.meanError/(timeTolerance*Math.sqrt(line.scale))
  const support = Math.min(1,(path.length-3)/6)
  const geometry = .35*support + .25*coverage + .25*timing + .15*e.duration
  // A small optional tie-breaker. Missing accent data contributes no bonus.
  const weight = e.accent === null ? 0 : config.accentWeight
  const score = (1-weight)*geometry + weight*e.accent
  return {score,geometry,coverage,timing,...e,...line,shift:b[j].pitch-a[i].pitch,path}
}

function overlaps(x,y,side) {
  const a = x.path[0][side], b = x.path.at(-1)[side]+1
  const c = y.path[0][side], d = y.path.at(-1)[side]+1
  return Math.min(b,d)-Math.max(a,c) >= .6*Math.min(b-a,d-c)
}

export function searchPair(a,b) {
  const {support,hits,n} = seeds(a,b)
  const candidates = [], seen = new Set()
  for (let h = 0; h < hits.length; h+=2) {
    const x = hits[h], y = hits[h+1]
    if (support[x.i*n+y.i] < 2 || support[x.j*n+y.j] < 2 || support[x.k*n+y.k] < 2) continue
    const scale = y.width/x.width, left = a.notes, right = b.notes
    if (Math.abs(span(right,y.i,y.j)-scale*span(left,x.i,x.j)) > timeTolerance*Math.sqrt(scale)) continue
    const path = []
    extend(left,right,x.i,y.i,-1,scale,path)
    path.reverse()
    path.push([x.i,y.i],[x.j,y.j],[x.k,y.k])
    extend(left,right,x.k,y.k,1,scale,path)
    if (path.length < config.minNotes) continue
    const key = path.join(';')
    if (seen.has(key)) continue
    seen.add(key)
    const match = verify(left,right,path)
    if (match) candidates.push(match)
  }
  candidates.sort((x,y) => y.score-x.score || y.path.length-x.path.length || y.votes-x.votes)
  const best = []
  for (const m of candidates) {
    if (best.some(p => overlaps(m,p,0) && overlaps(m,p,1))) continue
    best.push(m)
    if (best.length === config.topPerPair) break
  }
  const geometryBest = candidates.reduce((best,m) => !best || m.geometry > best.geometry ? m : best, null)
  return {matches:best,geometryBest}
}

// A third recording has to match the same notes through all three direct
// paths. Recheck the shared subset alone, excluding the longer pair contexts.
export function commonCore(a,b,c,ab,ac,bc) {
  if (ab.shift+bc.shift !== ac.shift) return
  const z = new Map(ac.path), via = new Map(bc.path)
  const path = ab.path.filter(([i,j]) => z.has(i) && z.get(i) === via.get(j))
  if (path.length < config.minNotes) return
  const first = verify(a.notes,b.notes,path)
  const second = verify(a.notes,c.notes,path.map(([i]) => [i,z.get(i)]))
  const third = verify(b.notes,c.notes,path.map(([i,j]) => [j,z.get(i)]))
  if (!first || !second || !third) return
  return {path:path.map(([i,j]) => [i,j,z.get(i)]),score:Math.min(first.score,second.score,third.score),
    edges:[first,second,third].map(({path,...metrics}) => metrics)}
}
