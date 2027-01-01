import {fitContour,matchContours,settings} from './contour.mjs'

import {groupSettings,distinctLocations,commonContours} from './contour-groups.mjs'

function generator(seed) {
  let state=seed>>>0
  return ()=> {
    state=(Math.imul(1664525,state)+1013904223)>>>0
    return state/4294967296
  }
}
function shuffle(list,random) {
  for (let i=list.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1))
    ;[list[i],list[j]]=[list[j],list[i]]
  }
  return list
}
const overlap=(a,b)=>a.playStart<b.playEnd && b.playStart<a.playEnd
const work=title=>title.split(' · ')[0].normalize('NFKC').toLowerCase()
  .replace(/\([^)]*\)|\s+/g,'').trim()

// Same recording, same match and playback lengths, comparable measured F0.
// Do not reject a random draw just because it happens to sound similar.
export function controlFor(track,clip,blocked,random) {
  const {step,raw,offset,duration}=track
  const positions=[]
  const length=clip.end-clip.start
  const size=Math.round(length/step)
  for (const run of track.runs) {
    for (const p of run) {
      const start=p.time,end=start+length
      if (end>run.at(-1).end+1e-7) break
      const playStart=start-(clip.start-clip.playStart)
      const playEnd=playStart+(clip.playEnd-clip.playStart)
      if (playStart<0 || playEnd>duration) continue
      const i=Math.round((start-offset)/step)
      const coverage=raw.slice(i,i+size).filter(x=>x!==null).length/size
      const candidate={start,end,playStart,playEnd,coverage,track:clip.track}
      if (coverage>=settings.minCoverage && Math.abs(coverage-clip.coverage)<=.1 &&
          ![clip,...blocked].some(c=>overlap(c,candidate))) positions.push(candidate)
    }
  }
  return positions[Math.floor(random()*positions.length)]
}

export function experiment({rows,skipped,total},seed,{full=false}={}) {
  const random=generator(seed)
  const tracks=rows.map(r=>fitContour(r.raw))
  const songs=rows.map(({file,title,raw},i)=>({
    file,title,hash:raw.hash,duration:raw.duration,runs:tracks[i].runs.length
  }))
  const counts={sameWork:0,insufficient:0,searched:0,noMatch:0,overlap:0,noControl:0,overBudget:0}
  const hits=[], excluded=[]
  const graph=tracks.map(()=>new Map())
  function exclude(i,j,reason) {
    counts[reason]++
    if (full) excluded.push({tracks:[i,j],reason})
  }
  for (let i=0;i<songs.length;i++) for (let j=i+1;j<songs.length;j++) {
    if (work(songs[i].title)===work(songs[j].title)) {exclude(i,j,'sameWork');continue}
    if (!songs[i].runs || !songs[j].runs) {exclude(i,j,'insufficient');continue}
    counts.searched++
    const options=[]
    const hit=matchContours(tracks[i],tracks[j],full?h=>{
      if(h.score>=groupSettings.minPairScore) options.push(h)
    }:undefined)
    if(options.length) graph[i].set(j,distinctLocations(options))
    if (!hit) {exclude(i,j,'noMatch');continue}
    hit.clips[0].track=i
    hit.clips[1].track=j
    hits.push(hit)
  }
  const used=tracks.map(()=>[]), trials=[]
  for (const hit of hits.sort((a,b)=>b.rank-a.rank)) {
    if (trials.length>=settings.maxTrials) {counts.overBudget++;continue}
    if (hit.clips.some(c=>used[c.track].some(u=>overlap(u,c)))) {counts.overlap++;continue}
    const target=hit.clips[1]
    const control=controlFor(tracks[target.track],target,used[target.track],random)
    if (!control) {counts.noControl++;continue}
    for (const c of [...hit.clips,control]) used[c.track].push(c)
    trials.push({...hit,control})
  }
  shuffle(trials,random)
  const first=random()<.5?0:1
  const order=shuffle(trials.map((_,i)=>(i+first)%2),random)
  trials.forEach((t,i)=>{t.answer=order[i]})
  const result={settings,seed,total,skipped,songs,counts,trials}
  return full ? {...result,matches:hits,excluded,groupSettings,groups:commonContours(graph)} : result
}
