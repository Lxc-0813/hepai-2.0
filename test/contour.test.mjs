import test from 'node:test'
import assert from 'node:assert/strict'
import {fitContour,matchContours,settings} from '../src/contour.mjs'
import {commonContours} from '../src/contour-groups.mjs'
import {experiment,controlFor} from '../src/contour-trials.mjs'
import {separate} from '../src/separate.js'
import {analyzePitch} from '../src/pitch.js'

// Artificial plateaus, with no transcription or timing labels sent to DTW.
const arch=[0,3,7,4,2]
function source(shape=arch,{frames=20,shift=0,lead=40,tail=20}={}) {
  const freq=[...Array(lead).fill(0)]
  for (const [i,height] of shape.entries()) {
    const count=Array.isArray(frames)?frames[i]:frames
    freq.push(...Array(count).fill(height===null?0:220*2**((height+shift)/12)))
  }
  freq.push(...Array(tail).fill(0))
  return {freq,step:.03,duration:freq.length*.03}
}
const near=(a,b,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<=tolerance,a+' vs '+b)
const query=fitContour(source())
const find=raw=>matchContours(query,fitContour(raw))

test('D · 五音与六音、同音拆分、不同速度和移调都保留同一起伏',()=>{
  const cases=[
    source([0,3,7,6,4,2],{frames:[20,20,12,8,20,20],shift:5}),
    source([0,3,7,7,4,2],{frames:[20,20,10,10,20,20]}),
    source(arch,{frames:26,shift:-8,lead:83}),
    source(arch,{frames:[15,15,30,18,20]})
  ]
  for(const raw of cases) {
    const h=find(raw)
    assert.ok(h.score>.88)
    assert.ok(Object.values(h.errors).every(Number.isFinite))
    assert.ok(h.path.length>20)
    for (const [side,c] of h.clips.entries()) {
      near(h.path[0][side],c.start)
      near(h.path.at(-1)[side],c.end)
      for(let i=1;i<h.path.length;i++) {
        const delta=h.path[i][side]-h.path[i-1][side]
        assert.ok(delta>0 && delta<=2*settings.hop+1e-6)
      }
      assert.ok(0<=c.playStart && c.playStart<=c.start && c.end<=c.playEnd)
      assert.ok(c.playEnd<=(side ? raw.duration : query.duration))
    }
  }
  near(find(cases[0]).shift,5)
  near(find(cases[2]).shift,-8)
  const speed=find(cases[2])
  for (const [x,y] of speed.path) near(y,2.49+1.3*(x-1.2),.16)
})

test('D · 双侧在不同连续上下文中自由起止，区间不含回放余量',()=>{
  const a=fitContour(source([-6,-9,...arch,10,12],{lead:0}))
  const b=fitContour(source([10,5,...arch,-5,-10],{shift:3}))
  const result=matchContours(a,b)
  for (const [i,c] of result.clips.entries()) {
    const start=[1.2,2.4][i]
    near(c.start,start,.24)
    near(c.end,start+3,.24)
    assert.ok(c.playStart<c.start && c.playEnd>c.end)
  }
})

test('D · 短缺失保留标记，八度误检被抑制，低置信帧不作观测',()=>{
  const raw=source()
  raw.freq[72]*=2
  raw.freq.fill(0,90,94)
  raw.confidence=raw.freq.map(()=>1)
  raw.confidence[112]=.1
  raw.freq[112]*=3
  const h=find(raw)
  assert.ok(h.score>.94)
  assert.ok(h.clips[1].curve.some(p=>p[3]===0))
  assert.ok(h.clips[1].coverage<1)
  near(fitContour(raw).runs[0][11].fine,60,.1)
  const jump=fitContour(source([0,12,0,12,0]))
  near(jump.runs[0][10].fine,69,.1)
})

test('D · 长休止不可跨越，静音、长音、反向、偏峰和跨度不符时弃权',()=>{
  const gapped=source()
  gapped.freq.fill(0,83,97)
  for(const raw of [gapped,source([null,null,null,null,null]),
    source([0,0,0,0,0]),source([0,4,4,4,4]),source(arch.toReversed()),
    source([0,-3,-7,-4,-2]),source([0,1,2,1,0]),source([0,3,12,4,2]),
    source([0,3,5,7,2])]) assert.equal(find(raw),null)
  const split=fitContour(source([...arch,null,...arch]))
  assert.equal(split.runs.length,2)
  assert.ok(matchContours(split,split).clips.every(c=>c.end-c.start<=3.01))
})

test('D · 等时长随机对照只用同曲其他位置，固定种子复现且按作品去重',()=>{
  const rows=['甲','乙','甲（另版）','丙'].map((title,i)=>({
    title,raw:source([...arch,null,...arch,null,...arch],{shift:i,frames:20+i})
  }))
  const input={rows,total:rows.length,skipped:[]}
  const result=experiment(input,123)
  assert.deepEqual(result,experiment(input,123))
  assert.equal(result.counts.sameWork,1)
  assert.ok(result.trials.length>=1)
  const seen=[]
  for (const {clips,control,answer} of result.trials) {
    assert.ok([0,1].includes(answer))
    assert.equal(control.track,clips[1].track)
    near(control.end-control.start,clips[1].end-clips[1].start)
    near(control.playEnd-control.playStart,clips[1].playEnd-clips[1].playStart)
    for (const c of [...clips,control]) {
      assert.ok(seen.every(x=>x.track!==c.track || c.playStart>=x.playEnd || c.playEnd<=x.playStart))
      seen.push(c)
    }
  }
  assert.equal(controlFor(query,find(source()).clips[1],[],()=>0),undefined)
})

test('D · 基频质量输出与旧调用给出的频率一致',()=>{
  const samples=Float32Array.from({length:12000},(_,i)=>.2*Math.sin(i*2*Math.PI*260/12000))
  const quality=[]
  const {freq}=analyzePitch(samples,undefined,true,quality)
  assert.deepEqual(freq,analyzePitch(samples,undefined,true).freq)
  assert.ok(freq.every((f,i)=>f && quality[i]>.9 && quality[i]<=1))
})

test('分块推理与整段处理在跨块接缝、非整帧尾部逐样本一致',async()=>{
  const a=Float32Array.from({length:985137},(_,i)=>Math.sin(i*.04)*.3)
  const b=Float32Array.from(a,(_,i)=>Math.sin(i*.06)*.23)
  const predict=async mag=>mag.map(v=>v/(v+4))
  const full=await separate([a.slice(),b.slice()],predict)
  const streamed=new Float32Array(a.length)
  let next=0
  await separate(null,predict,undefined,{
    length:a.length,
    read:(start,n)=>[a.subarray(start,start+n),b.subarray(start,start+n)],
    write:(start,data,channels,offset)=>{
      assert.equal(start,next)
      assert.equal(channels[0][offset],a[start])
      streamed.set(data,start)
      next+=data.length
    }
  })
  assert.equal(next,a.length)
  assert.ok(Buffer.from(streamed.buffer).equals(Buffer.from(full.voice.buffer)))
})

test('D · 固定种子 20 条带扰动轨迹的移调变速变体与反向、倒序、微起伏对照',()=>{
  let state=317
  function random(){state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32}
  function fit(shape,step,shift,lead) {
   const freq=Array(lead).fill(0)
   for(const pitch of shape) for(let j=0;j<step;j++){
     const n=(random()-.5)*.16
     freq.push(220*2**((pitch+shift+n)/12))
   }
   return fitContour({freq,step:.03,duration:freq.length*.03})
  }
  for(let i=0;i<20;i++){
   const p=[0,2+random()*2,5+random()*3,random()*2,3+random()*2,-1-random()*2,0]
   const a=fit(p,18,0,33),b=fit(p,15+i%9,6,71)
   const h=matchContours(a,b)
   const neg=[p.toReversed(),p.map(x=>-x),p.map(x=>x*.19)].map(x=>matchContours(a,fit(x,18,0,33))?.score??0)
   assert.ok(h?.score>.85)
   assert.deepEqual(neg,[0,0,0])
  }
})

test('D · 全量配对不受盲听题数限制，包含每对录音的命中或排除原因，保持原盲听顺序',()=>{
  const rows=['甲','乙','丙','丁','戊','己','甲（现场版）','庚','辛'].map((title,i)=>({
    title,raw:source(i===7?[null,null,null,null,null]:i===8?[0,0,0,0,0]:[...arch,null,...arch],{shift:i})
  }))
  const input={rows,total:rows.length,skipped:[]}
  const {matches,excluded,groups,groupSettings,...blind}=experiment(input,321,{full:true})
  assert.deepEqual(blind,experiment(input,321))
  assert.ok(matches.length>settings.maxTrials)
  assert.equal(matches.length,blind.counts.searched-blind.counts.noMatch)
  assert.ok(matches.every((m,i)=>!i || m.rank<=matches[i-1].rank))
  for (const reason of ['sameWork','insufficient','noMatch']) {
    assert.ok(blind.counts[reason]>0)
    assert.equal(excluded.filter(x=>x.reason===reason).length,blind.counts[reason])
  }
  const pairs=[...matches.map(h=>h.clips.map(c=>c.track)),...excluded.map(x=>x.tracks)]
  assert.equal(pairs.length,rows.length*(rows.length-1)/2)
  assert.equal(new Set(pairs.map(p=>p.join(','))).size,pairs.length)
  assert.ok(pairs.every(([i,j])=>i<j))
})

test('D · 四曲共享一段起伏，六对均有匹配，子组不再重复展示',()=>{
  const rows=['甲','乙','丙','丁'].map((title,i)=>({
    title,raw:source(arch,{shift:3*i,lead:20+i*10})
  }))
  const {groups}=experiment({rows,total:4,skipped:[]},123,{full:true})
  assert.equal(groups.length,1)
  const [g]=groups
  assert.deepEqual(g.members.map(m=>m.track),[0,1,2,3])
  assert.equal(g.pairs.length,6)
  for (const [i,m] of g.members.entries()) {
    near(m.start,.6+i*.3)
    near(m.shift,3*i)
    for (const [j,[time,pitch]] of m.curve.entries()) {
      near(time,g.members[0].curve[j][0]+i*.3)
      near(pitch,g.members[0].curve[j][1])
    }
  }
})

test('D · 同曲不同位置不能拼成组，缺边、移调矛盾、时间路径冲突都不成组',()=>{
  const early=fitContour(source())
  const late=fitContour(source(arch,{lead:300}))
  const same=matchContours(early,early)
  const other=matchContours(late,early)
  const graph=[new Map([[1,[same]],[2,[same]]]),new Map(),new Map()]
  assert.deepEqual(commonContours(graph),[])
  graph[1].set(2,[other])
  assert.deepEqual(commonContours(graph),[])
  graph[1].set(2,[{...same,shift:4}])
  assert.deepEqual(commonContours(graph),[])
  const start=same.path[0][0],end=same.path.at(-1)[0]
  const warped=same.path.map(([a,b])=>[a,b+.4*Math.sin(Math.PI*(b-start)/(end-start))])
  graph[1].set(2,[{...same,path:warped}])
  assert.deepEqual(commonContours(graph),[])
  graph[1].set(2,[other,same])
  assert.equal(commonContours(graph).length,1)
})
