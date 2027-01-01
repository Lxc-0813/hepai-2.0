'use strict'

// Route A. The worker serializes this function, so its helpers are local.
// All times are measured seconds. Gaps have no inferred pitches. The partition
// contains every measured note, including weak fragments we decline to play.
function segmentByRules({events,duration=events.at(-1)?.end??0,rhythm,band,pulses=[],barStarts=[],lineStarts=[]}) {
  const notes=[], rests=[]
  let quiet=0
  for (const event of events) {
    if (event.pitch===null) {
      if (event.rest) quiet+=event.end-event.start
      continue
    }
    if (!(Number.isFinite(event.pitch) && event.end>event.start)) continue
    notes.push(event)
    rests.push(quiet)
    quiet=0
  }
  const count=notes.length
  if (!count) return []
  const gap=i=>i>0 && i<count ? Math.max(0,notes[i].start-notes[i-1].end) : 0
  const length=n=>n.end-n.start
  const clamp=x=>Math.max(0,Math.min(1,x))
  const median=xs=>{
    xs.sort((a,b)=>a-b)
    return (xs[xs.length>>1]+xs[(xs.length-1)>>1])/2
  }
  // Local Boundary Detection Model inspired contrast. Normalizing by the
  // local scale prevents an isolated dropout from setting a whole song's scale.
  const intervals=[0], spacing=[0], pauses=[0]
  for(let i=1;i<count;i++) {
    intervals.push(Math.abs(notes[i].pitch-notes[i-1].pitch))
    spacing.push(notes[i].start-notes[i-1].start)
    pauses.push(gap(i))
  }
  function contrast(xs,i,floor) {
    const value=xs[i]
    const change=x=>x===undefined ? 0 : Math.max(0,value-x)/(floor+x+value)
    return clamp(value/floor)*.5*(change(i>1?xs[i-1]:undefined)+change(xs[i+1]))
  }
  // These input timelines are sorted. Downbeats and lyric starts are optional
  // external annotations. A strong backing attack alone is not a downbeat.
  function nearby(list,t,limit,time=x=>x) {
    let lo=0,hi=list.length
    while(lo<hi) {
      const m=(lo+hi)>>1
      if(time(list[m])<t-limit)lo=m+1
      else hi=m
    }
    return lo<list.length && time(list[lo])<=t+limit ? list[lo] : null
  }
  const typicalPulse=pulses.length?median(pulses.map(p=>p.strength)):Infinity
  const segments=rhythm?.segments || []
  const beats=rhythm?.beats || []
  let segment=0
  const edges=[{hard:true,score:1,reason:'开头'}]
  for(let i=1;i<count;i++) {
    const prev=notes[i-1], next=notes[i], t=next.start
    while(segment<segments.length && segments[segment].end<=t) segment++
    const local=segments[segment]
    const pulse=local && local.start<=t && local.bpm>0 ? 60/local.bpm : null
    const beat=pulse || .55
    const pause=pauses[i], silent=rests[i]>.6*pause
    // Only sustained silence or a large hole in the observations is absolute.
    const limit=silent ? Math.max(.9,Math.min(1.25,beat*1.8)) :
      Math.max(1.25,Math.min(1.7,beat*2.5))
    if (pause>=limit) {
      edges.push({hard:true,score:1,reason:silent?'长休止':'长空隙'})
      continue
    }
    const around=notes.slice(Math.max(0,i-6),Math.min(count,i+5))
    const typical=median(around.map(length))
    const held=length(prev)
    // A relatively long note in a fast run can still be very short. Require
    // both relative extension and audible sustain before rewarding a release.
    const release=clamp((held/Math.max(.12,typical)-1.25)/1.35)*clamp(held/.75)
    const sustained=.85+.16*clamp((held-.65)/.35)
    const breath=clamp((pause-.08)/(silent ? .4 : .65))
    const accent=.5*contrast(spacing,i,.2)+.25*contrast(pauses,i,.12)+.25*contrast(intervals,i,2)
    const before=notes[i-2]
    const turn=before && (prev.pitch-before.pitch)*(next.pitch-prev.pitch)<0
    const landing=band?.key && (prev.pitch-band.key.tonic)%12===0 && held>=typical
    const resolution=landing && before && [1,2,-1].includes(before.pitch-prev.pitch)
    // An estimated beat is weaker than a known bar start. Never assume 4/4.
    const bar=nearby(barStarts,t,.1)!==null
    const onBeat=pulse && nearby(beats,t,Math.min(.09,pulse*.15))!==null
    const strong=onBeat && nearby(pulses,t,.05,p=>p.time)?.strength>1.6*typicalPulse
    const lyric=nearby(lineStarts,t,.22)!==null
    const score=.96*breath+sustained*release+.52*accent+(turn ? .055 : 0)+
      (resolution ? .15 : landing ? .085 : 0)+(bar ? .23 : strong ? .13 : onBeat ? .075 : 0)+(lyric ? .48 : 0)
    const reason=lyric?'歌词行首':breath>.5?(silent?'休止':'起音间隔'):
      release>.45?'长音收束':bar?'小节起点':landing?'主音落点':strong?'伴奏重音':onBeat?'拍点':
      turn?'旋律转折':accent>.16?'局部对比':'弱边界'
    edges.push({hard:false,score,reason})
  }
  edges.push({hard:true,score:1,reason:'结尾'})

  // A shortest path over note boundaries. A cut earns local evidence, but
  // must also justify the lengths of BOTH neighbouring phrases. No time grid
  // cuts a sustained note. Each forced gap starts a new independent problem.
  function partition(first,last) {
    const cost=new Float64Array(last-first+1)
    const lower=new Float64Array(cost.length)
    const parent=new Int32Array(cost.length)
    for(let end=first+1;end<=last;end++) {
      let best=Infinity
      for(let begin=end-1;begin>=first;begin--) {
        const span=notes[end-1].end-notes[begin].start
        const short=Math.max(0,5.5-span), long=Math.max(0,span-10)
        const penalty=.075*(short*short+long*long)+.008*(span-8)**2
        const total=cost[begin-first]+penalty
        if(total<best) {best=total;parent[end-first]=begin}
        // Beyond 10s the penalty increases monotonically. Even the cheapest
        // earlier prefix cannot win when this lower bound exceeds the best.
        if(span>=10 && lower[begin-first]+penalty>=best) break
      }
      cost[end-first]=best+.77-edges[end].score
      lower[end-first]=Math.min(lower[end-first-1],cost[end-first])
    }
    const cuts=[]
    for(let end=last;end>first;end=parent[end-first])cuts.push(end)
    return cuts.reverse()
  }

  const lines=[]
  let first=0
  for(let i=1;i<=count;i++) {
    if (!edges[i].hard) continue
    for(const end of partition(first,i)) {
      const part=notes.slice(first,end)
      const start=part[0].start, finish=part.at(-1).end, span=finish-start
      const voiced=part.reduce((s,n)=>s+length(n),0)/span
      const diversity=new Set(part.map(n=>n.pitch)).size
      const leaps=part.slice(1).filter((n,k)=>Math.abs(n.pitch-part[k].pitch)>=11).length
      const reject=span<3.5?'有效跨度不足':part.length<3?'音符不足':
        voiced<.45?'空隙过多':diversity<2?'音高不变':
        leaps>Math.max(1,(part.length-1)*.25)?'疑似八度跳变':''
      const boundary=(clamp(edges[first].score)+clamp(edges[end].score))/2
      const quality=.45*clamp(voiced)+.28*boundary+.17*clamp(diversity/6)+
        .1*clamp(1-Math.abs(span-8)/8)-.2*leaps/part.length
      // Share free space with the adjacent phrase. Padding is for playback
      // only, never for duration tests, similarity or the feature summary.
      lines.push({notes:part,start:Math.max(0,start-Math.min(.15,first?gap(first)/2:start)),
        end:Math.min(duration,finish+Math.min(.22,end<count?gap(end)/2:duration-finish)),
        voiced,quality,reject,left:edges[first],right:edges[end]})
      first=end
    }
  }
  return lines
}

// An existing matcher may identify only a short motif. Never expand its
// evidence, or claim the surrounding notes match. Refuse unrelated context.
function phraseContext(track,clip) {
  if(!clip || !track.lines || clip.chords || clip.left) return clip
  const line=track.lines.find(l=>l.notes[0].start<=clip.start && l.notes.at(-1).end>=clip.end)
  if (!line) return null
  const offset=line.notes.findIndex(n=>n.start===clip.notes[0].start)
  if (offset<0) return null
  const focus=offset+(clip.focus??0)
  const focusLength=clip.focusLength??(clip.focus===undefined ? clip.notes.length : 4)
  return {...line,focus,focusLength,matchStart:line.notes[focus].start,
    matchEnd:line.notes[focus+focusLength-1].end}
}

if(typeof module!=='undefined')module.exports={segmentByRules,phraseContext}
