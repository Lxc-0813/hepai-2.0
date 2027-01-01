// Continuous F0 in recording seconds. Only missing data can break the search
// grid. Neither note events nor proposed phrase boundaries are inputs.
export const settings = {
  version: 'contour-d1', maxGap: .24, sigma: [.07,.17], hop: .09,
  minSeconds: 2.4, minCoverage: .70, minRange: 2.3, minScore: .68,
  minTurn: 1.25, maxHeld: .64, minDurationRatio: .64, minRangeRatio: .57,
  maxWarp: .075, maxFineError: .86, maxTrials: 10
}
const median=values=>values.sort((a,b)=>a-b)[values.length>>1]
const mean=values=>values.reduce((a,b)=>a+b,0)/values.length
const span=values=>{
  const a=values.slice().sort((x,y)=>x-y), k=Math.floor(.06*a.length)
  return a[a.length-1-k]-a[k]
}

export function fitContour({freq,confidence,step,offset=0,duration}) {
  if (!(step>0 && step<=settings.hop && duration>0 && offset>=0))
    throw Error('无效的基频时间轴')
  const raw=Array.from(freq,(f,i)=>Number.isFinite(f) && f>0 && (confidence?.[i]??1)>.5
    ? 69+12*Math.log2(f/440) : null)
  // Suppress isolated octave slips without flattening sustained jumps.
  const clean=raw.map((p,i)=>{
    if (p===null) return null
    const near=raw.slice(Math.max(0,i-2),i+3).filter(x=>x!==null)
    if (near.length<3) return p
    const mid=median(near)
    return Math.abs(mid-p)>8 ? mid : p
  })
  const time=i=>offset+i*step
  const stride=Math.max(1,Math.round(settings.hop/step)), hop=stride*step
  const runs=[]
  function fit(first,last) {
    if ((last-first+1)*step<settings.minSeconds) return
    // Gaussian local fits. Missing frames have zero weight, including at
    // either end. Keep measured coverage separately from the fitted curve.
    function smooth(i,sigma) {
      const radius=Math.ceil(3*sigma/step)
      let weight=0, sum=0
      for(let j=Math.max(first,i-radius);j<=Math.min(last,i+radius);j++) {
        if (clean[j]===null) continue
        const w=(confidence?.[j]??1)*Math.exp(-.5*((j-i)*step/sigma)**2)
        sum+=w*clean[j]
        weight+=w
      }
      return sum/weight
    }
    const frames=[]
    for(let i=first;i<=last;i+=stride) {
      const end=Math.min(last+1,i+stride)
      const coverage=raw.slice(i,end).filter(x=>x!==null).length/(end-i)
      const [fine,broad]=settings.sigma.map(s=>smooth(i,s))
      frames.push({time:time(i),end:Math.min(duration,time(end)),coverage,fine,broad,
        relative:broad-smooth(i,.46)})
    }
    for (const [i,p] of frames.entries()) {
      const left=frames[Math.max(0,i-2)], right=frames[Math.min(frames.length-1,i+2)]
      const dt=right.time-left.time
      p.slope=(right.broad-left.broad)/dt
      // Signed curvature with time in seconds and height in units of 4 semitones.
      const accel=left===p || right===p ? 0 :
        2*((right.broad-p.broad)/(right.time-p.time)-(p.broad-left.broad)/(p.time-left.time))/dt
      p.curve=(accel/4)/(1+(p.slope/4)**2)**1.5
    }
    runs.push(frames)
  }
  let first=-1,last=-1
  for (let i=0;i<raw.length && time(i)<duration;i++) {
    if (raw[i]===null) continue
    if (first<0 || (i-last-1)*step>settings.maxGap+1e-8) {
      if (first>=0) fit(first,last)
      first=i
    }
    last=i
  }
  if (first>=0) fit(first,last)
  return {runs,hop,duration,step,offset,raw}
}

const diff=(a,b,scale)=>Math.min(2,Math.abs(a-b)/scale)
function reward(a,b) {
  const cost=.41*diff(a.relative,b.relative,1.15)+.41*diff(a.slope,b.slope,5)
    +.18*diff(a.curve,b.curve,5)
  return .52-cost-.22*(1-Math.min(a.coverage,b.coverage))
}

// Smith-Waterman restart with symmetric, slope-limited DTW steps.
// (1,2) and (2,1) charge the skipped cell as well as the endpoint.
function localPaths(a,b,visit) {
  const width=b.length+1, size=(a.length+1)*width
  const score=new Float32Array(size), parent=new Uint8Array(size)
  const previous=new Float32Array(width)
  for (let i=1;i<=a.length;i++) {
    let left=0
    for (let j=1;j<=b.length;j++) {
      const k=i*width+j, r=reward(a[i-1],b[j-1])
      let best=score[k-width-1], move=1
      if (j>1) {
        const wide=score[k-width-2]+.5*left-.13
        if (wide>best) {best=wide;move=2}
      }
      if (i>1) {
        const tall=score[k-2*width-1]+.5*previous[j]-.13
        if (tall>best) {best=tall;move=3}
      }
      previous[j]=left=r
      if (best+r>0) {score[k]=best+r;parent[k]=move}
    }
  }
  // Trace local maxima, including those on an open edge of the grid.
  for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++) {
    const k=i*width+j, s=score[k]
    if (s<4 || s<score[k-1] || s<score[k-width] ||
        (i<a.length && s<=score[k+width]) || (j<b.length && s<=score[k+1]) ||
        (i<a.length && j<b.length && s<=score[k+width+1])) continue
    const path=[]
    let x=i,y=j
    while (parent[x*width+y]) {
      const move=parent[x*width+y]
      path.push([a[x-1],b[y-1]])
      x-=move===3 ? 2 : 1
      y-=move===2 ? 2 : 1
    }
    visit(path.reverse())
  }
}

function interval(run,first,last,duration) {
  const start=first.time,end=last.end
  const region=run.slice(run.indexOf(first),run.indexOf(last)+1)
  // Stop near a gap when possible, never include context in the score.
  const playStart=Math.max(0,(start-run[0].time<.8 ? run[0].time : start)-.12)
  const playEnd=Math.min(duration,(run.at(-1).end-end<.8 ? run.at(-1).end : end)+.12)
  let low=Infinity,high=-Infinity,rise=0,fall=0
  for (const {broad} of region) {
    rise=Math.max(rise,broad-low)
    fall=Math.max(fall,high-broad)
    high=Math.max(high,broad)
    low=Math.min(low,broad)
  }
  const center=median(region.map(p=>p.fine))
  const held=region.filter(p=>Math.abs(p.fine-center)<.65).length/region.length
  const observed=region.reduce((sum,p)=>sum+p.coverage*(p.end-p.time),0)
  return {start,end,playStart,playEnd,turn:Math.min(rise,fall),held,coverage:observed/(end-start),
    range:span(region.map(p=>p.fine)),curve:region.map(p=>[p.time,p.fine,p.broad,p.coverage])}
}

function evaluate(path,a,b,A,B) {
  // Neighbourhoods outside the common motif bias the derivatives at the
  // two edges. Recover adjacent pitches consistent with the same shift.
  if (path.length<12) return null
  const offset=median(path.map(([p,q])=>q.fine-p.fine))
  for (const direction of [-1,1]) {
    const [p,q]=direction<0 ? path[0] : path.at(-1)
    let i=a.indexOf(p),j=b.indexOf(q)
    for (let k=0;k<5;k++) {
      i+=direction
      j+=direction
      if (!a[i] || !b[j] || Math.abs(a[i].fine+offset-b[j].fine)>1.1) break
      if (direction<0) path.unshift([a[i],b[j]])
      else path.push([a[i],b[j]])
    }
  }
  const [x,y]=path[0],[u,v]=path.at(-1)
  const d1=u.end-x.time,d2=v.end-y.time,length=Math.min(d1,d2)
  if (length<settings.minSeconds || length/Math.max(d1,d2)<settings.minDurationRatio) return null
  const clips=[interval(a,x,u,A.duration),interval(b,y,v,B.duration)]
  if (clips.some(c=>c.turn<settings.minTurn || c.held>settings.maxHeld ||
      c.range<settings.minRange || c.coverage<settings.minCoverage)) return null
  const ratio=Math.min(...clips.map(c=>c.range))/Math.max(...clips.map(c=>c.range))
  if (ratio<settings.minRangeRatio) return null
  // One transposition for the entire path. A drifting offset cannot be
  // explained away by repeatedly re-centering the two melodies.
  const shift=median(path.map(([p,q])=>q.fine-p.fine))
  const average=fn=>mean(path.map(([p,q])=>fn(p,q)))
  const errors={
    fine:average((p,q)=>diff(p.fine+shift,q.fine,1)),
    broad:average((p,q)=>diff(p.broad+shift,q.broad,1)),
    slope:average((p,q)=>diff(p.slope,q.slope*d2/d1,5)),
    curvature:average((p,q)=>diff(p.curve,q.curve,5)),
    warp:average((p,q)=>Math.abs((p.time-x.time)/d1-(q.time-y.time)/d2))
  }
  const {fine,broad,slope,curvature,warp}=errors
  const score=1-(.32*fine+.25*broad+.22*slope+.12*curvature+.09*(1-ratio)+warp)/1.75
  if (score<settings.minScore || fine>settings.maxFineError || warp>settings.maxWarp) return null
  const rank=score*Math.min(1,Math.sqrt(length/5))*Math.sqrt(clips[0].coverage*clips[1].coverage)
  return {clips,score,rank,shift,errors,path:[...path.map(([p,q])=>[p.time,q.time]),[u.end,v.end]]}
}

export function matchContours(A,B,visit) {
  let best=null
  for (const a of A.runs) for (const b of B.runs) localPaths(a,b,path=>{
    const hit=evaluate(path,a,b,A,B)
    if (hit && visit) visit(hit)
    if (hit && (!best || hit.rank>best.rank)) best=hit
  })
  return best
}
