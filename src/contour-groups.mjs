import {settings} from './contour.mjs'

// Additional gates for groups. The existing two-song score is unchanged.
export const groupSettings={
  minPairScore:.75, minOverlap:.75, minCoreFraction:.70,
  maxShiftError:.75, maxMeanDrift:.15, samples:33
}
const mean=a=>a.reduce((sum,x)=>sum+x,0)/a.length
const duration=c=>c.end-c.start
const overlap=(p,q)=>Math.min(p.end,q.end)-Math.max(p.start,q.start)
const sameSpan=(a,b)=>overlap(a,b)>=groupSettings.minOverlap*Math.min(duration(a),duration(b))

// Keep alternate locations: a pair's top hit need not be the contour that
// recurs across several songs. Collapse near-identical paths at both ends.
export function distinctLocations(hits) {
  const kept=[]
  for (const h of hits.sort((a,b)=>b.score-a.score || b.rank-a.rank)) {
    if (!kept.some(x=>h.clips.every((c,i)=>sameSpan(c,x.clips[i])))) kept.push(h)
  }
  return kept
}

function intersect(a,b) {
  const start=Math.max(a.start,b.start),end=Math.min(a.end,b.end)
  const longest=Math.max(a.longest||duration(a),duration(b))
  if (end-start+1e-8<Math.max(settings.minSeconds,groupSettings.minOverlap*longest)) return null
  return {start,end,longest}
}

// Monotone interpolation in either direction. Never extrapolate a path.
function at(points,x,col=0,out=1) {
  let lo=0,hi=points.length-1
  if (x<=points[lo][col]) return points[lo][out]
  if (x>=points[hi][col]) return points[hi][out]
  while(hi-lo>1) {
    const mid=(lo+hi)>>1
    if(points[mid][col]<x) lo=mid
    else hi=mid
  }
  const a=points[lo],b=points[hi]
  return a[out]+(b[out]-a[out])*(x-a[col])/(b[col]-a[col])
}

function alignedGroup(ids,spans,anchors,edges) {
  // Trim all songs together on the first recording's clock. A different
  // direct path must agree with the resulting time and pitch maps.
  let {start,end}=spans[0]
  for (let i=1;i<ids.length;i++) {
    start=Math.max(start,at(anchors[i].path,spans[i].start,1,0))
    end=Math.min(end,at(anchors[i].path,spans[i].end,1,0))
  }
  if (end-start+1e-8<settings.minSeconds) return
  const clock=Array.from({length:groupSettings.samples},(_,i)=>start+(end-start)*i/(groupSettings.samples-1))
  const members=[]
  for (let i=0;i<ids.length;i++) {
    const times=i?clock.map(t=>at(anchors[i].path,t)):clock
    const left=times[0],right=times.at(-1)
    if(right-left+1e-8<Math.max(settings.minSeconds,spans[i].longest*groupSettings.minCoreFraction)) return
    const c=i?anchors[i].clips[1]:anchors[1].clips[0]
    const shift=i?anchors[i].shift:0
    const core=c.curve.filter(p=>p[0]>=left-1e-8 && p[0]<right)
    if(!core.length || mean(core.map(p=>p[3]))<settings.minCoverage) return
    let low=Infinity,high=-Infinity,rise=0,fall=0
    for(const [,,broad] of core) {
      rise=Math.max(rise,broad-low)
      fall=Math.max(fall,high-broad)
      low=Math.min(low,broad)
      high=Math.max(high,broad)
    }
    if (Math.min(rise,fall)<settings.minTurn) return
    members.push({track:ids[i],start:left,end:right,playStart:c.playStart,playEnd:c.playEnd,
      shift,curve:times.map(t=>[t,at(c.curve,t)-shift])})
  }
  const pairs=[]
  for(const {i,j,h} of edges) {
    const a=members[i],b=members[j]
    const drift=mean(a.curve.map(([t],k)=>Math.abs(at(h.path,t)-b.curve[k][0])))
    if(drift>groupSettings.maxMeanDrift) return
    pairs.push({i,j,score:h.score,shift:h.shift,drift,
      intervals:h.clips.map(c=>[c.start,c.end])})
  }
  const scores=pairs.map(p=>p.score)
  return {members,pairs,weakest:Math.min(...scores),average:mean(scores),
    duration:Math.min(...members.map(duration))}
}

// Enumerate cliques in track order. Each additional member must have a
// direct edge into every prior member, intersecting their current spans.
// No edge exists between two versions of the same normalized work.
export function commonContours(graph) {
  const found=[]
  function extend(ids,spans,anchors,edges) {
    const first=ids[0],last=ids.at(-1)
    for(const [id,options] of graph[first]) {
      if(id<=last) continue
      for(const anchor of options) {
        const shared=intersect(spans[0],anchor.clips[0])
        if(!shared) continue
        const next=spans.slice()
        next[0]=shared
        const j=ids.length
        const links=[{i:0,j,h:anchor}]
        function connect(i,span) {
          if(i===j) {
            const all=[...ids,id],windows=[...next,span],paths=[...anchors,anchor],pairs=[...edges,...links]
            const group=alignedGroup(all,windows,paths,pairs)
            if(group) found.push(group)
            // A shorter core can still give a more consistent time map.
            extend(all,windows,paths,pairs)
            return
          }
          for(const h of graph[ids[i]].get(id)||[]) {
            if(Math.abs(anchors[i].shift+h.shift-anchor.shift)>groupSettings.maxShiftError) continue
            const a=intersect(spans[i],h.clips[0]),b=intersect(span,h.clips[1])
            if(!a || !b) continue
            next[i]=a
            links.push({i,j,h})
            connect(i+1,b)
            links.pop()
          }
        }
        connect(1,anchor.clips[1])
      }
    }
  }
  for(const [i,neighbors] of graph.entries()) for(const [j,hits] of neighbors) {
    for(const h of hits) extend([i,j],h.clips,[null,h],[{i:0,j:1,h}])
  }

  // Keep the larger group at the same positions. A different passage by
  // the same set of artists remains a separate listening opportunity.
  const kept=[],byTrack=graph.map(()=>[])
  for(const g of found.sort((a,b)=>b.members.length-a.members.length ||
      b.weakest-a.weakest || b.average-a.average || b.duration-a.duration)) {
    const list=byTrack[g.members[0].track]
    if (list.some(prior=>g.members.every(m=>prior.members.some(p=>p.track===m.track && sameSpan(p,m))))) continue
    kept.push(g)
    for (const m of g.members) byTrack[m.track].push(g)
  }
  return kept
}
