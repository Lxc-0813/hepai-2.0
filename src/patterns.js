'use strict'

// A recording can contribute many lines but gets at most one vote per group.
// All positions on this grid are relative to the measured notes, not the
// additional playback margins. No melody is synthesized for listening.
function describeLine(line) {
  if(!line?.notes?.length)return null
  const ns=line.notes, start=ns[0].start, span=ns.at(-1).end-start
  if(ns.length<7 || span<3.5 || !(line.voiced>=.6) || line.reject) return null
  if(ns.some((n,i)=>i && (Math.abs(n.pitch-ns[i-1].pitch)>9 ||
    n.start-ns[i-1].end>Math.min(.95,span*.15))))return null
  const curve=[],pulse=[],counts=[],mask=[]
  for(let j=0;j<32;j++){
    const t=start+(j+.5)*span/32
    let weight=0,total=0,onset=0,closest=Infinity,near=0
    for(const [i,n] of ns.entries()){
      const d=Math.max(0,n.start-t,t-n.end)
      if(d<closest){closest=d;near=i}
      const w=Math.max(0,1-d/(span*.055))*Math.min(1,(n.end-n.start)/.24)
      weight+=w;total+=w*n.pitch
      onset+=Math.max(0,1-Math.abs(n.start-t)/(span*.036))
    }
    curve.push(weight ? total/weight : ns[near].pitch)
    mask.push(closest<=Math.min(.16,span*.025))
    pulse.push(Math.min(1,onset))
    counts.push(near)
  }
  const mean=curve.reduce((s,x)=>s+x,0)/32
  const p=curve.map(x=>x-mean), amp=Math.sqrt(p.reduce((s,x)=>s+x*x,0)/32)
  const range=Math.max(...p)-Math.min(...p)
  if(amp<.78 || range<2.6 || mask.filter(Boolean).length<25)return null
  return {p,shape:p.map(x=>x/amp),amp,range,span,mask,pulse,counts,line}
}

// Match the entire phrase. A local timing shift is allowed up to 3/32 of
// its length. Penalize stretched paths and count only jointly voiced bins.
function alignLines(a,b,trace=false) {
  const width=32, cost=new Float64Array(width*width).fill(Infinity)
  const back=new Int8Array(width*width)
  for(let i=0;i<width;i++)for(let j=Math.max(0,i-3);j<=Math.min(31,i+3);j++){
    const k=i*32+j
    let prev=k===0?0:i&&j?cost[k-33]:Infinity,step=33
    if(i && cost[k-32]+.36<prev){prev=cost[k-32]+.36;step=32}
    if(j && cost[k-1]+.36<prev){prev=cost[k-1]+.36;step=1}
    const pitch=Math.abs(a.p[i]-b.p[j]), shape=Math.abs(a.shape[i]-b.shape[j])
    const beat=Math.abs(a.pulse[i]-b.pulse[j])
    cost[k]=prev+(a.mask[i]&&b.mask[j] ? .45*pitch+.85*shape+.3*beat : .95)
    back[k]=step
  }
  let count=0,total=0,delta=0,square=0,rhythm=0
  const path=[]
  let voicedA=0,voicedB=0,lastA=-1,lastB=-1
  for(let k=1023;k>=0;k-=back[k]){
    const i=k>>5,j=k%32
    total++
    if(!a.mask[i] || !b.mask[j])continue
    if(i!==lastA)voicedA++
    if(j!==lastB)voicedB++
    lastA=i;lastB=j
    if(trace)path.push([i,j])
    count++
    delta+=Math.abs(a.p[i]-b.p[j])
    square+=(a.shape[i]-b.shape[j])**2
    rhythm+=Math.abs(a.pulse[i]-b.pulse[j])
  }
  if(!count)return null
  return {distance:cost[1023]/32,delta:delta/count,shape:Math.sqrt(square/count),
    rhythm:rhythm/count,coverage:Math.min(voicedA,voicedB)/32,stretch:total-32,path:path.reverse()}
}

// Cheap, symmetric screening before DTW. Keep real semitone amplitude and
// relative shape separate so tiny fluctuations cannot imitate large leaps.
function patternPair(a,b) {
  if(Math.min(a.amp,b.amp)/Math.max(a.amp,b.amp)<.56 ||
     Math.min(a.span,b.span)/Math.max(a.span,b.span)<.62)return null
  let square=0
  for(let i=0;i<32;i++){
    square+=(a.shape[i]-b.shape[i])**2
    if(square>32*.91**2)return null
  }
  const m=alignLines(a,b)
  if(!m || m.coverage<.75 || m.delta>1.05 || m.shape>.5 || m.distance>.92 || m.rhythm>.39 || m.stretch>8)return null
  return m
}

// A listening cue must be true for EVERY recording, even before time warping.
// Search coarse intervals for the strongest common excursion and, if present,
// the reversal. The highlighted notes explain the match, they do not define it.
function patternLevels(x) {
  return Array.from({length:8},(_,i)=>{
    const part=x.d.p.slice(i*4,i*4+4).filter((_,j)=>x.d.mask[i*4+j])
    return part.length>=2 ? part.reduce((s,y)=>s+y,0)/part.length : NaN
  })
}
function commonTurn(members) {
  const levels=members.map(patternLevels)
  function move(i,j) {
    const delta=levels.map(p=>p[j]-p[i])
    const sign=Math.sign(delta[0])
    const values=delta.map(x=>sign*x)
    return {sign,low:Math.min(...values),high:Math.max(...values)}
  }
  let best
  for(let a=0;a<7;a++)for(let b=a+1;b<8;b++){
    const one=move(a,b)
    if(!(one.low>=1.55))continue
    for(let c=b;c<8;c++){
      const two=c>b?move(b,c):null
      if(two && (!(two.low>=1.4) || two.sign===one.sign))continue
      const score=one.low+(two?two.low+1.2:0)-.09*(c-a)
      if(!best || best.score<score)best={a,b,c,one,two,score}
    }
  }
  if(!best)return null
  const {a,b,c,one,two}=best
  const when=i=>['起句','开头','前段','中段','中段偏后','后段','临近句尾','句尾'][i]
  const direction=one.sign>0?'上行':'下行'
  const title=two ? (one.sign>0?when(b)+'抬高，随后回落':when(b)+'下探，随后回升') :
    (a===0?(one.sign>0?'从低处':'从高处'):'从'+when(a))+(b-a>=4?'整体':'明显')+direction
  const extent=m=>(m.low.toFixed(1)===m.high.toFixed(1)?m.low.toFixed(1):m.low.toFixed(1)+'–'+m.high.toFixed(1))+' 个半音'
  const net=levels.map(p=>p[c]-p[a])
  const ending=two && net.every(x=>Math.abs(x)<=1.6)?'，回到接近起点的音区':
    two && net.every(x=>x<=-2)?'，落到比起点更低的音区':
    two && net.every(x=>x>=2)?'，停在比起点更高的音区':''
  const summary=two?'听'+when(b)+(one.sign>0?'怎样抬高，再往下落':'怎样往下走，再向上抬')+ending+'。':
    '对比'+when(a)+'和'+when(b)+'，听音区怎样'+(one.sign>0?'升高':'降低')+'。'
  const description='从'+when(a)+'到'+when(b)+'，各句都'+direction+'约 '+extent(one)+
    (two?'，到'+when(c)+'又'+(one.sign>0?'回落':'回升')+'约 '+extent(two):'')+'。'
  return {...best,title,summary,description}
}

function patternClip(item,cue,reference) {
  const {d}=item, ns=d.line.notes
  const first=d.counts[cue.b*4],last=d.counts[cue.b*4+3]
  // Assign a common progress coordinate to the notes via the DTW path.
  // Only jointly measured positions may receive peer outlines.
  const mapping=ns.map(()=>[])
  for(const [i,j] of alignLines(reference.d,d,true).path)
    mapping[d.counts[j]].push(i)
  const slots=mapping.map(xs=>xs.length?xs[Math.floor(xs.length/2)]:null)
  return {...d.line,focus:first,focusLength:last-first+1,slots}
}

// Complete-link neighbourhoods. Grow from each anchor by minimizing the
// worst distance to the current set. Restrict votes to distinct recordings.
function discoverPatterns(rows) {
  const items=[],seen=new Set()
  for(const row of rows) {
    if(!row.track || row.track.reason || row.omitted)continue
    const key=row.songId || row.key || row
    if(seen.has(key)) continue
    seen.add(key)
    for(const line of row.track.lines || []){
      const d=describeLine(line)
      if(d)items.push({row,d})
    }
  }
  const eligible=new Set(items.map(x=>x.row)).size
  const result={considered:items.length,eligible,groups:[]}
  if(eligible<3)return result
  const graph=items.map(()=>new Map())
  for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
    if(items[i].row===items[j].row)continue
    const pair=patternPair(items[i].d,items[j].d)
    if(pair){graph[i].set(j,pair);graph[j].set(i,pair)}
  }
  const candidates=[],visited=new Set()
  for(const [root,links] of graph.entries()){
    if(links.size<2)continue
    let pool=Array.from(links,([id,m])=>({id,worst:m.distance}))
    const ids=[root]
    while(pool.length){
      const next=pool.reduce((x,y)=>x.worst<=y.worst?x:y).id
      ids.push(next)
      pool=pool.filter(x=>graph[next].has(x.id))
      for(const x of pool)x.worst=Math.max(x.worst,graph[next].get(x.id).distance)
    }
    if(ids.length<3)continue
    const key=ids.slice().sort((a,b)=>a-b).join(',')
    if(visited.has(key))continue
    visited.add(key)
    const sumDistance=i=>ids.reduce((s,j)=>s+(i===j?0:graph[i].get(j).distance),0)
    const sums=new Map(ids.map(i=>[i,sumDistance(i)]))
    ids.sort((a,b)=>sums.get(a)-sums.get(b))
    const members=ids.map(i=>items[i]), cue=commonTurn(members)
    if(!cue)continue
    const pairs=ids.flatMap((a,i)=>ids.slice(i+1).map(b=>graph[a].get(b)))
    const mean=field=>pairs.reduce((s,m)=>s+m[field],0)/pairs.length
    const strict=pairs.filter(m=>m.distance<=.8 && m.shape<=.44 && m.delta<=.9 && m.rhythm<=.35).length
    const consistency=strict/pairs.length
    const score=Math.log2(ids.length)+.48*consistency+.18*Math.min(9,cue.score)-mean('distance')+
      .10*members.reduce((s,x)=>s+Math.min(8,x.d.span),0)/members.length
    candidates.push({members,cue,delta:mean('delta'),strict,pairs:pairs.length,score})
  }
  const used=new Set()
  for(const group of candidates.sort((a,b)=>b.score-a.score)){
    if(group.members.some(x=>used.has(x)))continue
    const center=group.members[0]
    if(result.groups.some(g=>g.cue.title===group.cue.title ||
      alignLines(g.members[0].d,center.d)?.shape<.6))continue
    const extras=[]
    for(const x of group.members){
      used.add(x)
      x.clip=patternClip(x,group.cue,center)
    }
    const sources=new Set(group.members.map(x=>x.row))
    for(const x of items) {
      if(used.has(x) || !sources.has(x.row))continue
      if(!group.members.every(y=>patternPair(x.d,y.d)))continue
      const {a,b,c,one,two}=group.cue
      const levels=patternLevels(x)
      // Absolute timestamps introduce tiny rounding differences for identical
      // repeats later in a track. Compare at sub-cent tolerance.
      const matches=(v,m)=>v*m.sign>=m.low-1e-6 && v*m.sign<=m.high+1e-6
      if(!matches(levels[b]-levels[a],one) || (two&&!matches(levels[c]-levels[b],two)))continue
      used.add(x)
      extras.push({...x,clip:patternClip(x,group.cue,center)})
    }
    result.groups.push({...group,extras})
    if(result.groups.length>=6)break
  }
  return result
}

function samplePatternPairs(patterns,random=Math.random) {
  const pool=new Map()
  for(const group of patterns.groups){
    for(const [i,a] of group.members.entries())for(const b of group.members.slice(i+1)){
      const key=[a.row.index,b.row.index].sort((x,y)=>x-y).join('-')
      if(!pool.has(key))pool.set(key,{examples:[a,b]})
    }
  }
  const remaining=Array.from(pool.values()),picked=[]
  while(remaining.length && picked.length<10)
    picked.push(...remaining.splice(Math.floor(random()*remaining.length),1))
  return picked
}

function shuffleCheck(rows,trials=99,seed=2479) {
  if(!Number.isInteger(trials)||trials<1||trials>1000) throw Error('试验次数需为 1 到 1000')
  const patterns=discoverPatterns(rows)
  const originalSeed=seed
  const random=()=>((seed=seed*16807%2147483647)/2147483647)
  const pool=rows.filter(r=>r.track && !r.omitted && !r.track.reason)
    .map(row=>({...row,track:{lines:row.track.lines.filter(describeLine)}}))
  let unchanged=0
  function shuffled(line){
    const pitches=line.notes.map(n=>n.pitch)
    for(let trial=0;trial<64;trial++){
      for(let j=pitches.length-1;j>0;j--){
        const k=Math.floor(random()*(j+1))
        ;[pitches[k],pitches[j]]=[pitches[j],pitches[k]]
      }
      const candidate={...line,notes:line.notes.map((n,k)=>({...n,pitch:pitches[k]}))}
      if(describeLine(candidate))return candidate
    }
    unchanged++
    return line
  }
  const peaks=[]
  for(let i=0;i<trials;i++){
    const randomRows=pool.map(row=>({...row,track:{lines:row.track.lines.map(shuffled)}}))
    const result=discoverPatterns(randomRows)
    if(result.considered!==patterns.considered)throw Error('对照候选数发生变化')
    peaks.push(result.groups[0]?.score??-Infinity)
  }
  return {seed:originalSeed,trials,unchanged,eligible:patterns.eligible,considered:patterns.considered,
    groups:patterns.groups.map(g=>({title:g.cue.title,count:g.members.length,extra:g.extras.length,
      pairs:g.pairs,strict:g.strict,score:g.score,atLeast:peaks.filter(v=>v>=g.score).length}))}
}

// Run the same controls as the CLI without copying audio, song names,
// file handles, or unrelated features to the worker.
function checkPatterns(profile,finish) {
  if(!profile.patterns.groups.length)return ()=>{}
  const code=[describeLine,alignLines,patternPair,patternLevels,commonTurn,patternClip,
    discoverPatterns,shuffleCheck].map(fn=>fn.toString()).join('\n')+
    '\nself.onmessage=({data})=>self.postMessage(shuffleCheck(data))'
  const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}))
  let worker
  try {
    worker=new Worker(url)
    worker.onmessage=({data})=>{worker.terminate();finish(data)}
    worker.onerror=()=>{worker.terminate();finish(null)}
    worker.postMessage(profile.valid.map(({index,track,key,songId})=>({index,key,songId,track:{lines:track.lines}})))
  } catch {
    worker?.terminate()
    finish(null)
  } finally {URL.revokeObjectURL(url)}
  return ()=>worker?.terminate()
}

if(typeof module!=='undefined')module.exports={describeLine,alignLines,patternPair,discoverPatterns,samplePatternPairs,shuffleCheck}
