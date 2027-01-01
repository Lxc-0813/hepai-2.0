import {buildFingerprints,commonCore,searchPair} from '../../src/fingerprint.mjs'

export const thresholds = [.65,.70,.75,.80]
export const shortlist = .75

// Permute pitch blocks inside a recording, keeping the observed onset grid,
// note lengths, accent proxies, pitch histogram and recording duration.
export function shufflePitch(track,blockSize,random) {
  const events = track.fp.notes.map(n => ({...n})), blocks = []
  for (let i=0; i<events.length; i+=blockSize)
    blocks.push(events.slice(i,i+blockSize).map(n => n.pitch))
  for (let i=blocks.length-1; i>0; i--) {
    const j = Math.floor(random()*(i+1))
    ;[blocks[i],blocks[j]] = [blocks[j],blocks[i]]
  }
  blocks.flat().forEach((pitch,i) => { events[i].pitch = pitch })
  return {...track,fp:buildFingerprints({events,duration:track.duration})}
}

function clip(track,indices) {
  const start = track.fp.notes[indices[0]].start, end = track.fp.notes[indices.at(-1)].end
  const skipped = []
  for (let i=indices[0]+1; i<indices.at(-1); i++) {
    if (!indices.includes(i)) skipped.push(track.fp.notes[i].start)
  }
  return {start,end,from:Math.max(0,start-1.5),to:Math.min(track.duration,end+1.5),
    onsets:indices.map(i => track.fp.notes[i].start),skipped}
}

function withClips(tracks,ids,match) {
  return {...match,ids,clips:ids.map((id,s) => clip(tracks[id],match.path.map(p => p[s])))}
}

export function search(tracks) {
  const pairs = [], groups = [], excluded = []
  const edges = tracks.map(() => new Map())
  let compared = 0, changed = 0, withAccents = 0, originalAbove = 0
  const workPairs = new Set()
  for (let i=0; i<tracks.length; i++) for (let j=i+1; j<tracks.length; j++) {
    if (tracks[i].work === tracks[j].work) { excluded.push([i,j]); continue }
    compared++
    const {matches,geometryBest} = searchPair(tracks[i].fp,tracks[j].fp)
    if (!matches.length) continue
    const best = matches[0]
    if (best !== geometryBest && best.geometry < geometryBest.geometry) changed++
    if (best.accent !== null) withAccents++
    if (geometryBest.geometry >= shortlist) originalAbove++
    if (best.score >= shortlist) workPairs.add(JSON.stringify([tracks[i].work,tracks[j].work].sort()))
    const results = matches.map(m => withClips(tracks,[i,j],m))
    edges[i].set(j,results)
    pairs.push(...results)
  }
  for (const [i,row] of edges.entries()) for (const [j,ab] of row) {
    for (const [k,bc] of edges[j]) {
      const ac = row.get(k)
      if (!ac) continue
      let best
      for (const x of ab) for (const y of ac) {
        if (x.path.at(-1)[0] < y.path[0][0] || y.path.at(-1)[0] < x.path[0][0]) continue
        for (const z of bc) {
          const core = commonCore(tracks[i].fp,tracks[j].fp,tracks[k].fp,x,y,z)
          if (core && (!best || core.score > best.score)) best = core
        }
      }
      if (best) groups.push(withClips(tracks,[i,j,k],best))
    }
  }
  const ranked = (a,b) => b.score-a.score || b.path.length-a.path.length
  pairs.sort(ranked)
  groups.sort(ranked)
  const winners = edges.flatMap(row => Array.from(row.values(),ms => ms[0]))
  const screened = winners.filter(m => m.score >= shortlist)
  const groupThresholds = thresholds.map(t => groups.filter(m => m.score >= t).length)
  const stats = {
    compared,excluded:excluded.length,hitPairs:winners.length,shortlisted:screened.length,
    workPairs:workPairs.size,works:new Set(screened.flatMap(m => m.ids.map(i => tracks[i].work))).size,
    belowTwoSeconds:screened.filter(m => m.clips.some(c => c.end-c.start<2)).length,
    withSkips:screened.filter(m => m.clips.some(c => c.skipped.length)).length,
    thresholds:thresholds.map(t => winners.filter(m => m.score >= t).length),
    changed,withAccents,originalAbove,groups:groups.length,groupThresholds
  }
  return {pairs,groups,excluded,stats}
}
