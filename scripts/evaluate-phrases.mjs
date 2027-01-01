// Reproduce route A on known-boundary fixtures and cached local measurements.
// No network, decoder or private data required for --synthetic.
import {readFile,writeFile,readdir,mkdir} from 'node:fs/promises'
import {resolve,join,relative,basename,extname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {segmentByRules,phraseContext} from '../src/phrase-rules.js'
import {segmentPhrases,profileTrack,profileMedian,listeningProfile} from '../src/profile.js'

const round=x=>x==null?null:Number(x.toFixed(3))
const span=notes=>notes.at(-1).end-notes[0].start
const sum=xs=>xs.reduce((s,x)=>s+x,0)
function distribution(values) {
  const sorted=values.slice().sort((a,b)=>a-b)
  const pct=p=>round(sorted[Math.round((sorted.length-1)*p)])
  return {count:values.length,median:round(profileMedian(values)),p10:pct(.1),p90:pct(.9),
    under2:values.filter(x=>x<2-1e-8).length}
}

// Sorted point events with a symmetric collar. Each point can be used once.
export function boundaryCounts(ref,pred,tolerance) {
  let i=0,j=0,hits=0
  while(i<ref.length && j<pred.length) {
    if(pred[j]<ref[i]-tolerance)j++
    else if(ref[i]<pred[j]-tolerance)i++
    else {hits++;i++;j++}
  }
  return {reference:ref.length,predicted:pred.length,hits}
}
const boundaries=groups=>groups.slice(1).map(notes=>notes[0].start)
function metrics(cases,tolerance) {
  const counts=cases.map(([ref,pred])=>boundaryCounts(ref,pred,tolerance))
  const reference=sum(counts.map(x=>x.reference)), predicted=sum(counts.map(x=>x.predicted))
  const hits=sum(counts.map(x=>x.hits))
  return {reference,predicted,hits,precision:predicted?round(hits/predicted):null,
    recall:reference?round(hits/reference):null,f1:reference+predicted?round(2*hits/(reference+predicted)):null}
}

export function syntheticBenchmark(seed=43109) {
  const random=()=>((seed=seed*16807%2147483647)/2147483647)
  const results={}
  for(const kind of ['breath','held','dropout','ambiguous']) {
    const baseline=[], rules=[]
    for(let trial=0;trial<24;trial++) {
      const ref=[],events=[]
      let t=0
      for(let part=0;part<6;part++) {
        const count=10+Math.floor(12*random())
        if(part)ref.push(t)
        for(let k=0;k<count;k++) {
          const tail=k===count-1
          const length=tail && kind==='held' ? .85+random()*.35 : .29+random()*.2
          events.push({start:t,end:t+length,pitch:56+Math.floor(random()*7)})
          t+=length
          const pause=tail ? (kind==='breath'||kind==='dropout' ? .49+.35*random() : 0) :
            (kind==='dropout' && random()<.23 ? .12+.1*random() : 0)
          if(pause) events.push({start:t,end:t+pause,pitch:null,rest:tail})
          t+=pause
        }
      }
      baseline.push([ref,boundaries(segmentPhrases(events))])
      rules.push([ref,boundaries(segmentByRules({events,duration:t}).map(l=>l.notes))])
    }
    results[kind]={old:metrics(baseline,.5),rules:metrics(rules,.5),old1:metrics(baseline,1),rules1:metrics(rules,1)}
  }
  return results
}

export async function evaluateDirectory(source,manifest) {
  const folder=resolve('private/phrase-features'), output=resolve('private/phrase-a')
  const titles=new Map()
  if(manifest){
    const data=JSON.parse((await readFile(manifest,'utf8')).replace(/^\uFEFF/,''))
    for(const r of data.rows) if(r.title)titles.set(String(r.id),[r.title,r.artist].filter(Boolean).join(' · '))
  }
  const seen=new Set(),songs=[],rows=[],rejected={},missing=[],measurements=[]
  const oldRaw=[],newRaw=[],oldCandidates=[],newCandidates=[],oldJitter=[],newJitter=[]
  let notes=0,kept=0,elapsed=0
  for(const name of (await readdir(source)).sort()) {
    if(!/\.(mp3|wav|flac|aac|m4a|ogg)$/i.test(name))continue
    const path=join(source,name),key=createHash('sha256').update(await readFile(path)).digest('hex')
    if(seen.has(key))continue
    seen.add(key)
    const raw=await readFile(join(folder,key+'.json'),'utf8').catch(()=>null)
    if(!raw){missing.push(key);continue}
    const input=JSON.parse(raw)
    if(input.version!==1)throw Error('请重新提取当前版本的特征')
    const track=profileTrack(input)
    const old=segmentPhrases(input.events)
    const t=performance.now()
    const all=segmentByRules(input)
    elapsed+=performance.now()-t
    const detected=input.events.filter(n=>n.pitch!==null)
    const grouped=all.flatMap(l=>l.notes)
    assert.equal(detected.length,grouped.length)
    assert.ok(grouped.every((n,i)=>n===detected[i]),'音符顺序被改变')
    for(const [i,l] of all.entries()){
      assert.ok(l.start>=0 && l.end<=input.duration && l.start<=l.notes[0].start && l.end>=l.notes.at(-1).end)
      if(i)assert.ok(l.start>=all[i-1].end-1e-8,'回放窗口交叠')
      if(l.reject)rejected[l.reject]=(rejected[l.reject]||0)+1
    }
    // A monotone, at most 20ms warp of every event boundary. This checks
    // sensitivity to timestamp noise, not agreement with a human reference.
    const warp=t=>t+.02*Math.sin(3.17*t)
    const changed=input.events.map(n=>({...n,start:warp(n.start),end:warp(n.end)}))
    const adjusted=segmentByRules({...input,events:changed,duration:warp(input.duration)})
    oldJitter.push([boundaries(old),boundaries(segmentPhrases(changed))])
    newJitter.push([boundaries(all.map(l=>l.notes)),boundaries(adjusted.map(l=>l.notes))])
    notes+=detected.length
    kept+=sum(track.lines.map(l=>l.notes.length))
    oldRaw.push(...old.map(span))
    newRaw.push(...all.map(l=>span(l.notes)))
    oldCandidates.push(...track.phrases.map(l=>span(l.notes)))
    newCandidates.push(...track.lines.map(l=>span(l.notes)))
    const index=songs.length
    rows.push({track,index})
    // Keep machine-readable, content-addressed boundaries separate from
    // the listening page. Future routes can compare the same underlying events.
    measurements.push({key,baseline:old.map(group=>[group[0].start,group.at(-1).end]),
      rules:all.map(l=>({start:l.notes[0].start,end:l.notes.at(-1).end,
        from:l.start,to:l.end,left:l.left,right:l.right,voiced:l.voiced,quality:l.quality,reject:l.reject}))})
    const id=basename(name,extname(name))
    const audio=relative(output,path)
    songs.push({name:titles.get(id)||id,duration:input.duration,
      src:audio===resolve(path)?pathToFileURL(path).href:audio.split(/[\\/]/).map(encodeURIComponent).join('/'),
      reason:track.reason,primary:track.lines.indexOf(track.primary),
      old:track.phrases.map(({start,end,notes})=>({start,end,count:notes.length})),
      lines:track.lines.map(l=>({start:l.start,end:l.end,count:l.notes.length,span:round(span(l.notes)),
        voiced:Math.round(l.voiced*100),left:l.left.reason,right:l.right.reason}))})
  }
  if(!songs.length || missing.length)throw Error('缺少本机特征，请先运行 scripts/extract-features.mjs。缺少 '+missing.length+' 份。')
  const profile=listeningProfile(rows,phraseContext)
  const summary={files:songs.length,eligibleTracks:profile.valid.length,duration:round(sum(songs.map(s=>s.duration))),
    baseline:{raw:distribution(oldRaw),candidates:distribution(oldCandidates),jitter:metrics(oldJitter,.5)},
    rules:{raw:distribution(newRaw),candidates:distribution(newCandidates),jitter:metrics(newJitter,.5),
      playback:distribution(songs.flatMap(s=>s.lines.map(l=>l.end-l.start))),
      perSong:distribution(songs.map(s=>s.lines.length)),withCandidates:songs.filter(s=>s.lines.length).length,
      notes,kept,rejected,elapsedMs:round(elapsed)},
    examples:profile.motif?.examples.map(({row,clip})=>{
      const line=phraseContext(row.track,clip)
      return {index:row.index,oldIndex:row.track.phrases.indexOf(clip),
        match:round(clip.end-clip.start),play:round(line.end-line.start)}
    })??[]}
  await mkdir(output,{recursive:true})
  const template=await readFile(new URL('./phrase-lab.html',import.meta.url),'utf8')
  const payload=JSON.stringify({summary,songs}).replaceAll('<','\\u003c')
  await writeFile(join(output,'index.html'),template.replace('/*LOCAL_DATA*/',()=>payload))
  const rulesHash=createHash('sha256').update(segmentByRules.toString().replaceAll('\r','')).digest('hex')
  await writeFile(join(output,'boundaries.json'),JSON.stringify({version:1,rulesHash,measurements}))
  await writeFile(join(output,'metrics.json'),JSON.stringify({rulesHash,summary,seed:43109,synthetic:syntheticBenchmark()},null,2))
  return summary
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  console.table(Object.entries(syntheticBenchmark()).map(([sample,x])=>({sample,old05:x.old.f1,rules05:x.rules.f1,old1:x.old1.f1,rules1:x.rules1.f1})))
  if(process.argv[2]!=='--synthetic') {
    console.dir(await evaluateDirectory(resolve(process.argv[2]||'private/netease/audio'),process.argv[3]),{depth:null})
    console.log('本机分句对照报告 private/phrase-a/index.html')
  }
}
