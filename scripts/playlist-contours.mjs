import {parentPort,workerData} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {analyzeContours} from '../src/contour-catalog.mjs'
import {workKey} from '../src/playlist.js'

// The expensive search runs off the server thread. Cache only this ordered
// selection, including its pitch tracks and the titles used for cover matching.
const tracks=workerData
const key=createHash('sha256').update(JSON.stringify(tracks)).digest('hex')
const dir=new URL('../private/acdf/',import.meta.url)
const file=new URL('contours-v3-'+key+'.json',dir)
const cached=await readFile(file,'utf8').then(JSON.parse).catch(()=>null)
if (cached) {
  // Earlier exports also stored listening exercises in this cache.
  delete cached.trials
  parentPort.postMessage({result:cached})
}
else {
  const rows=tracks.map(({title,raw})=>({title,raw,work:workKey(title)}))
  const progress=(n,total)=>parentPort.postMessage({progress:n===total?'核对多曲共同起伏':'比较旋律 '+n+' / '+total+' 对'})
  const {songs,counts,matches,groups}=analyzeContours({rows,skipped:[],total:rows.length},{progress})
  const eligible=songs.filter(s=>s.runs).length
  // The input is already deduplicated, so every usable track faces every other usable track.
  const coverage=songs.map((s,i)=>({row:tracks[i].index,compared:s.runs?eligible-1:0,matched:0}))
  const clip=c=>({row:tracks[c.track].index,start:c.playStart,end:c.playEnd})
  const trace=c=>c.curve.map(point=>Number(point[1].toFixed(2)))
  // Keep every accepted pair, with distinct locations promoted for the first page.
  const used=tracks.map(()=>[])
  const examples=[],later=[]
  for(const hit of matches) {
    for(const c of hit.clips)coverage[c.track].matched++
    const pair={score:hit.score,clips:hit.clips.map(clip),curves:[trace(hit.clips[0]),trace(hit.clips[1]).map(v=>Number((v-hit.shift).toFixed(2)))]}
    if(hit.clips.some(c=>used[c.track].some(p=>p.end>c.start && p.start<c.end)))later.push(pair)
    else {
      for(const c of hit.clips)used[c.track].push(c)
      examples.push(pair)
    }
  }
  const result={coverage,searched:counts.searched,matched:matches.length,groupCount:groups.length,examples:examples.concat(later),
    groups:groups.map(g=>({score:g.weakest,clips:g.members.map(clip),curves:g.members.map(trace)}))}
  await mkdir(dir,{recursive:true})
  await writeFile(file,JSON.stringify(result)).catch(()=>{})
  parentPort.postMessage({result})
}
