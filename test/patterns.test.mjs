import test from 'node:test'
import assert from 'node:assert/strict'
import {describeLine,alignLines,patternPair,discoverPatterns,samplePatternPairs,shuffleCheck} from '../src/patterns.js'
import {listeningProfile,profileTrack} from '../src/profile.js'
import {preferenceSummary} from '../src/preferences.js'

// Geometric test contours, never rendered to audio.
function arch({direction=1,duration=6,base=54,count=16,start=0,height=8}={}){
  const notes=Array.from({length:count},(_,i)=>({pitch:base+direction*Math.round(height*(1-Math.abs(2*i/(count-1)-1))),
    start:start+duration*i/count,end:start+duration*(i+1)/count}))
  return {start,end:start+duration,notes,voiced:1,quality:1,left:{},right:{}}
}
const row=(index,...lines)=>({index,track:{lines}})
const fixtures=()=>[0,1,2,3].map(i=>row(i,arch({duration:5+i*.3,base:55+i}),
  arch({direction:-1,base:54+i,start:13}),arch({base:55+i,start:29})))

test('整句移调、变速、增减音符仍能对齐，方向相反或跨度差异大时不匹配',()=>{
  const a=describeLine(arch()),b=describeLine(arch({base:65,duration:7,count:18}))
  assert.ok(patternPair(a,b))
  assert.ok(alignLines(a,b,true).path.every(([i,j])=>Math.abs(i-j)<=3))
  assert.equal(patternPair(a,describeLine(arch({direction:-1}))),null)
  assert.equal(patternPair(a,describeLine(arch({height:3}))),null)
  assert.equal(describeLine(arch({count:4})),null)
  assert.equal(describeLine(arch({duration:2})),null)
  assert.equal(describeLine(arch({height:0})),null)
  assert.equal(describeLine({...arch(),voiced:.4}),null)
})

test('两种反向轮廓各成一组，同歌重复只增加位置，不增加歌曲票数',()=>{
  const rows=fixtures()
  const p=discoverPatterns(rows)
  assert.equal(p.groups.length,2)
  assert.deepEqual(p.groups.map(g=>g.cue.one.sign).sort(),[-1,1])
  const up=p.groups.find(g=>g.cue.one.sign===1)
  assert.equal(up.members.length,4)
  assert.equal(up.extras.length,4)
  assert.equal(up.pairs,6)
  for(const g of p.groups)for(const a of g.members){
    assert.ok(a.clip.focusLength>0 && a.clip.focusLength<a.clip.notes.length)
    assert.ok(a.clip.slots.some(x=>x!==null))
    for(const b of g.members)if(a!==b)assert.ok(patternPair(a.d,b.d))
  }
  const sample=samplePatternPairs(p,()=>0)
  assert.equal(sample.length,6)
  assert.ok(sample.every(x=>x.examples[0].row!==x.examples[1].row))
})

test('重复录音、手动排除、证据不足时不凑组，不回退到四个音',()=>{
  const rows=fixtures()
  rows[0].omitted=true
  rows[1].key=rows[2].key='same'
  assert.equal(discoverPatterns(rows).groups.length,0)
  assert.equal(discoverPatterns([row(0,arch(),arch(),arch())]).groups.length,0)
  const events=arch().notes
  const data=[1,2,3].map(i=>({index:i,track:profileTrack({events,duration:6,coverage:.9})}))
  const legacy=listeningProfile(data)
  const next=listeningProfile(data,undefined,discoverPatterns)
  assert.equal(next.motif,null)
  assert.equal(next.patterns.groups.length,1)
  assert.deepEqual(preferenceSummary(next),preferenceSummary(legacy))
})

test('打乱音高对照可复现，不改动原始时间、音高和分组',()=>{
  const rows=fixtures(),before=structuredClone(rows)
  const a=shuffleCheck(rows,5)
  assert.deepEqual(rows,before)
  assert.deepEqual(a,shuffleCheck(rows,5))
  assert.equal(a.considered,12)
  assert.ok(a.groups.every(g=>g.atLeast>=0&&g.atLeast<=5))
})
