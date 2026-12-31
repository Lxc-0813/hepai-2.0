// Estimate coarse accompaniment features only from the separated backing.
// A half-second chroma frame uses a Hann window and equal-tempered filters.
function arrangement(samples,pulses,rate=44100) {
  const hop = Math.round(rate/2), size = Math.floor(hop/10)
  const buffer = new Float64Array(size)
  const hann = Float64Array.from(buffer,(_,i)=>.5-.5*Math.cos(2*Math.PI*i/size))
  const coeff = Array.from({length:43},(_,i)=>2*Math.cos(2*Math.PI*440*2**((i+36-69)/12)*10/rate))
  const frames = [], timeline = [], global = new Float64Array(12)
  const powers = [0,0,0], counts = [0,0,0]
  const duration = samples.length/rate
  let voiced = 0
  for (let frame=0; (frame+1)*hop<=samples.length; frame++) {
    const start=frame*hop
    let power=0
    for (let i=0;i<size;i++) {
      let value=0
      for(let j=0;j<10;j++) value+=samples[start+i*10+j]
      value/=10
      power+=value*value
      buffer[i]=value*hann[i]
    }
    const third=Math.min(2,Math.floor(3*(start+hop/2)/samples.length))
    powers[third]+=power/size
    counts[third]++
    timeline.push(null)
    if (power/size<1e-5) continue
    const chroma = new Float64Array(12)
    for(let k=0;k<coeff.length;k++) {
      let a=0,b=0
      const c=coeff[k]
      for(let i=0;i<size;i++) {
        const x=buffer[i]+c*a-b
        b=a; a=x
      }
      chroma[k%12]+=Math.sqrt(Math.max(0,a*a+b*b-c*a*b))
    }
    const sum=chroma.reduce((a,b)=>a+b,0)
    if (!sum) continue
    for(let k=0;k<12;k++) chroma[k]/=sum
    frames[frame]=Array.from(chroma)
    let top=0, second=0, chord=null
    for(let root=0;root<12;root++) for(const minor of [false,true]) {
      const triad=[chroma[root],chroma[(root+(minor?3:4))%12],chroma[(root+7)%12]]
      const mass=triad[0]+triad[1]+triad[2]
      if (mass>top) {
        second=top
        top=mass
        chord={root,minor,weakest:Math.min(...triad)}
      } else second=Math.max(second,mass)
    }
    if (top<.45 || top-second<.045 || chord.weakest<.065) continue
    for(let k=0;k<12;k++) global[k]+=chroma[k]
    voiced++
    timeline[frame]={root:chord.root,minor:chord.minor,start:frame*hop/rate,end:(frame+1)*hop/rate}
  }
  // Krumhansl–Kessler profiles. Only report a tonic when the best match
  // is reasonably strong and distinguishable from the competing keys.
  const profiles=[[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
    [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]]
  let best=-1, runner=-1, key=null
  for(const [minor,template] of profiles.entries()) {
    const mean=template.reduce((a,b)=>a+b,0)/12
    for(let tonic=0;tonic<12;tonic++) {
      let xx=0,yy=0,xy=0
      for(let i=0;i<12;i++) {
        const x=global[(i+tonic)%12]-voiced/12,y=template[i]-mean
        xx+=x*x; yy+=y*y; xy+=x*y
      }
      const score=xy/(Math.sqrt(xx*yy)||1)
      if (score>best) {runner=best;best=score;key={tonic,minor:Boolean(minor)}}
      else runner=Math.max(runner,score)
    }
  }
  const coverage=timeline.length ? voiced/timeline.length : 0
  const motion=[0,0,0,0,0], names=['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B']
  const roots=new Set(), changes=[]
  let last=null, sequence=[], longest=[]
  for(const ch of timeline) {
    if (!ch) {last=null;sequence=[];continue}
    ch.name=names[ch.root]+(ch.minor?'m':'')
    roots.add(ch.root)
    if (last) {
      const d=Math.abs(last.root-ch.root), delta=Math.min(d,12-d)
      motion[!delta?0:delta<=2?1:delta<=4?2:delta===5?3:4]++
      if (ch.name!==last.name) changes.push(ch.start)
    }
    if (last && ch.name===last.name) sequence.at(-1).end=ch.end
    else sequence.push({...ch})
    if (sequence.length>longest.length) longest=sequence
    last=ch
  }
  const pairs=motion.reduce((a,b)=>a+b,0)
  const reliable=coverage>=.15 && voiced>=16 && pairs>=8 && roots.size>=3
  if (!reliable || best<.55 || best-runner<.04) key=null
  if (key) key.name=names[key.tonic]+(key.minor?' 小调':' 大调')
  const clip=reliable && longest.length>=3 ? longest.slice(0,4) : []
  let functions=null
  if (key) {
    const degrees=key.minor ? ['I','♭II','II','III','♯III','IV','♭V','V','VI','♯VI','VII','♯VII'] :
      ['I','♭II','II','♭III','III','IV','♭V','V','♭VI','VI','♭VII','VII']
    for(const ch of clip) {
      const degree=degrees[(ch.root-key.tonic+12)%12]
      ch.degree=ch.minor ? degree.toLowerCase() : degree
    }
    // Aggregate scale degrees only when a tonic is supported. No raw
    // pitches, chord sequence or location is needed for comparison.
    functions=Array(12).fill(0)
    for (const ch of timeline) if (ch) functions[(ch.root-key.tonic+12)%12]+=1/voiced
  }
  const averages=powers.map((v,i)=>v/(counts[i]||1))
  const energy=averages.every(v=>v>=1e-6) ? 10*Math.log10(averages[2]/averages[0]) : null
  return {frames, coverage, key, functions, motion:reliable ? motion.map(v=>v/pairs) : null,clip,
    changeCount:changes.length, energy, pulseRate:duration>=8 ? pulses.length/duration : null}
}

function beatAccents(pulses,rhythm) {
  if (!pulses?.length) return null
  const {beats,segments}=rhythm
  const emphasis=[0,0,0]
  let i=0,j=0,count=0
  for(const p of pulses) {
    while(i<segments.length && segments[i].end<=p.time) i++
    const s=segments[i]
    if (!s || s.start>p.time) continue
    while(j+1<beats.length && Math.abs(beats[j+1]-p.time)<Math.abs(beats[j]-p.time)) j++
    if (beats[j]===undefined || beats[j]<s.start-.5 || beats[j]>s.end+.5) continue
    const offset=Math.abs(beats[j]-p.time)*s.bpm/60
    if (offset>.55) continue
    emphasis[offset<.13?0:offset>.37?1:2]+=p.strength
    count++
  }
  const sum=emphasis.reduce((a,b)=>a+b,0)
  return count>=16 && sum ? emphasis.map(v=>v/sum) : null
}
if (typeof module!=='undefined') module.exports={arrangement,beatAccents}
