import {fitContour,matchContours,settings} from './contour.mjs'

import {workKey} from './playlist.js'
import {groupSettings,distinctLocations,commonContours} from './contour-groups.mjs'

const work=title=>workKey(title.split(' · ')[0])

export function analyzeContours({rows,skipped,total},{progress}={}) {
  const tracks=rows.map(r=>fitContour(r.raw))
  const songs=rows.map(({file,title,raw},i)=>({
    file,title,hash:raw.hash,duration:raw.duration,runs:tracks[i].runs.length
  }))
  const counts={sameWork:0,insufficient:0,searched:0,noMatch:0}
  const hits=[], excluded=[]
  const graph=tracks.map(()=>new Map())
  function exclude(i,j,reason) {
    counts[reason]++
    excluded.push({tracks:[i,j],reason})
  }
  const pairs=songs.length*(songs.length-1)/2
  let compared=0
  for (let i=0;i<songs.length;i++) for (let j=i+1;j<songs.length;j++) {
    if (progress && compared++%Math.max(1,Math.ceil(pairs/100))===0) progress(compared-1,pairs)
    if ((rows[i].work??work(songs[i].title))===(rows[j].work??work(songs[j].title))) {exclude(i,j,'sameWork');continue}
    if (!songs[i].runs || !songs[j].runs) {exclude(i,j,'insufficient');continue}
    counts.searched++
    const options=[]
    const hit=matchContours(tracks[i],tracks[j],h=>{
      if(h.score>=groupSettings.minPairScore) options.push(h)
    })
    if(options.length) graph[i].set(j,distinctLocations(options))
    if (!hit) {exclude(i,j,'noMatch');continue}
    hit.clips[0].track=i
    hit.clips[1].track=j
    hits.push(hit)
  }
  progress?.(pairs,pairs)
  hits.sort((a,b)=>b.rank-a.rank)
  return {settings,total,skipped,songs,counts,matches:hits,excluded,groupSettings,groups:commonContours(graph)}
}
