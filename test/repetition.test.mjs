import test from 'node:test'
import assert from 'node:assert/strict'
import {repetitionPhrases, listeningContext, profileTrack, listeningProfile} from '../src/profile.js'
import {preferenceSummary} from '../src/preferences.js'

// Pure event fixtures, no recordings or user data.
const phrase=(p,start=0,duration=6)=>p.map((pitch,i)=>({
  start:start+duration*i/p.length, end:start+duration*(i+1)/p.length, pitch
}))
const arch=phrase([55,60,64,61,56])
const shift=(notes,dt,dp)=>notes.map(n=>({...n,pitch:n.pitch+dp,start:n.start+dt,end:n.end+dt}))
test('B · 同一拱形的五音和六音版本可整体移调，保留各自原始起止',()=>{
  const second=shift(arch,20,3)
  const n=second.splice(2,1)[0]
  second.splice(2,0,{...n,end:23},{...n,start:23})
  const [x]=repetitionPhrases([...arch,...second])
  assert.equal(x.repeats.length,1)
  assert.deepEqual([x,...x.repeats].sort((a,b)=>a.start-b.start).map(p=>[p.start,p.end,p.notes.length]),
    [[0,6,5],[20,26,6]])
  assert.equal(x.metered,false)
})
test('B · 短暂漏音不断句，长间隔不跨越，变速保留原秒数',()=>{
  const first=structuredClone(arch)
  first[2].end-=.21
  first.splice(3,0,{pitch:null,start:first[2].end,end:3.6})
  const [x]=repetitionPhrases([...first,...phrase([57,62,66,63,58],10,7.2)])
  assert.equal(x.repeats.length,1)
  const pair=[x,...x.repeats].sort((a,b)=>a.start-b.start)
  assert.equal(pair[0].start,0)
  assert.ok(pair[0].end<=6 && pair[1].start>=10 && Math.abs(pair[1].end-17.2)<.001)
})
test('B · 循环和声无法独自证明人声重复，单音与空录音弃权',()=>{
  const frames=Array.from({length:64},()=>Array(12).fill(1/12))
  assert.deepEqual(repetitionPhrases([],null,frames),[])
  assert.deepEqual(repetitionPhrases(phrase(Array(24).fill(59)),{},frames),[])
  const result=repetitionPhrases([...arch,...phrase([62,57,54,50,47],15)],{},frames)
  assert.ok(result.length>=1)
  assert.ok(result.every(x=>x.repeats.length===0))
})
test('B · 不重复计票、无重叠、可保留一次性桥段，色度帧不出现在摘要中',()=>{
  const events=[...arch,...shift(arch,10,2),...shift(arch,20,4),...phrase([63,62,61,60,58],30)]
  const rhythm={beats:Array.from({length:73},(_,i)=>i/2),segments:[]}
  const track=profileTrack({duration:36,coverage:.66,events,rhythm,band:{frames:[]}})
  assert.equal(track.passages[0].repeats.length,2)
  assert.equal(track.passages[0].metered,true)
  assert.ok(track.passages.some(x=>x.start===30 && !x.repeats.length))
  const all=track.passages.flatMap(x=>[x,...x.repeats]).sort((a,b)=>a.start-b.start)
  assert.ok(all.every((x,i)=>x.end>x.start && (!i || all[i-1].end<=x.start)))
  assert.ok(!('frames' in track.band))
  const p=listeningProfile([{track}])
  assert.equal(p.valid.length,1)
  assert.equal(p.motif,null)
  assert.doesNotMatch(JSON.stringify(preferenceSummary(p)),/frames|notes|passages|start|pitch/)
})
test('B · 上下文扩展只高亮匹配核心，不污染原始匹配结果',()=>{
  const track={passages:repetitionPhrases(arch)}
  const core={start:1.2,end:4.8,notes:arch.slice(1,4)}
  const context=listeningContext(track,core)
  assert.deepEqual([context.start,context.end,context.focus,context.focusLength],[0,6,1,3])
  assert.equal(context.matchStart,core.start)
  assert.equal(context.matchEnd,core.end)
  assert.equal(core.focus,undefined)
  assert.equal(listeningContext({passages:[]},core),core)
})

import {separate} from '../src/separate.js'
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

test('B · 未选中该位置时，旧短句仍可在同一连续演唱中放宽回听范围',()=>{
  const ns=phrase([56,58,61,60,62,61,58,55,56,59,57,55],0,7.2)
  const core={notes:ns.slice(4,8),start:ns[4].start,end:ns[7].end}
  const extended=listeningContext({contextNotes:[...ns,...shift(arch,11,0)],passages:[]},core)
  assert.ok(extended.start<core.start && extended.end>core.end && extended.end<=7.2)
  assert.deepEqual(extended.notes.slice(extended.focus,extended.focus+extended.focusLength),core.notes)
  assert.equal(listeningContext({contextNotes:[...core.notes,...shift(arch,11,0)]},core),core)
})

import {compareAnchors,skeletonGroups} from '../src/profile.js'
function decorated(pitches,extras,scale=1,shift=0) {
  const notes=[], anchors=[]
  pitches.forEach((pitch,i)=>{
    const start=i*1.28
    anchors.push(notes.length)
    notes.push({start,end:start+.84,pitch:pitch+shift})
    for(let k=0;k<(extras[i] || 0);k++) {
      const t=start+.86+k*.18
      notes.push({start:t,end:t+.15,pitch:74-k+shift})
    }
  })
  for(const n of notes){ n.start*=scale;n.end*=scale }
  return {anchors,clip:repetitionPhrases(notes)[0]}
}
const rowFor=(clip,title)=>({title,track:{passages:[clip]}})
test('骨架 · 1、3 音能检索，2、4 音可变，仅两个锚点是弱证据',()=>{
  const {clip:x}=decorated([57,63,65],[1,1],1.1)
  const y=structuredClone(x)
  y.notes[1].pitch-=6
  y.notes[3].pitch+=2
  assert.equal(compareAnchors(x,[0,2],y,[0,2]).weak,true)
  assert.equal(compareAnchors(x,[0,2,4],y,[0,2,4]).skipped,4)
  y.notes[2].end-=.61
  assert.equal(compareAnchors(x,[0,2],y,[0,2]),null)
})
test('骨架 · 五个锚点跨移调与变速，装饰音可增减，完整保留两套原始索引',()=>{
  const pitches=[55,60,64,59,57]
  const a=decorated(pitches,[1,0,2,0]), b=decorated(pitches,[0,1,0,1],1.13,4)
  const row=rowFor(a.clip,'甲'), peer=rowFor(b.clip,'乙')
  const [g]=skeletonGroups([row,peer,rowFor(b.clip,'乙 (Live)'),rowFor(b.clip,'丙')])
  assert.equal(g.size,3)
  assert.equal(g.skipped,5)
  assert.deepEqual(g.examples.map(x=>x.clip.anchors),[a.anchors,b.anchors])
  assert.deepEqual(skeletonGroups([row,rowFor(b.clip,'甲（另版）')]),[])
  assert.deepEqual(skeletonGroups([row,{...peer,omitted:true}]),[])
})
test('骨架 · 不允许通配强音、无限跳音、错间隔或仅同和声',()=>{
  const {clip:x,anchors:a}=decorated([55,62,64,59],[1,0,1])
  const y=structuredClone(x)
  y.salience[1]=.9
  assert.equal(compareAnchors(x,a,y,a),null)
  assert.equal(compareAnchors(x,[0,5],x,[0,5]),null)
  y.salience[1]=.1
  y.notes[2].pitch++
  assert.equal(compareAnchors(x,a,y,a),null)
  y.notes[2].pitch--
  y.notes[2].start+=.48
  y.notes[2].end+=.48
  assert.equal(compareAnchors(x,a,y,a),null)
})
