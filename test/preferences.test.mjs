import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangement,beatAccents} from '../src/arrangement.js'
import {listeningProfile,profileTrack} from '../src/profile.js'
import {preferenceSummary,parseSummary,comparePreferences,recommendTracks,preferenceExample} from '../src/preferences.js'
import {samplePhrasePairs} from '../src/profile.js'

function chords(shift) {
  const shapes=[[60,64,67],[57,60,64],[53,57,60],[55,59,62]]
  return Float32Array.from({length:44100*16},(_,i)=>
    shapes[Math.floor(i/44100)%4].reduce((sum,k)=>
      sum+.2*Math.sin(2*Math.PI*440*2**((k+shift-69)/12)*i/44100),0))
}
const band=arrangement(chords(0),[])
test('移调后和弦名称变化、根音运动和相对级数保持一致',()=>{
  const other=arrangement(chords(2),[])
  assert.equal(band.key.name,'C 大调')
  assert.equal(other.key.name,'D 大调')
  assert.deepEqual(band.clip.map(x=>x.degree),['I','vi','IV','V'])
  assert.deepEqual(band.functions,other.functions)
  assert.deepEqual(band.motion,other.motion)
  assert.equal(band.changeCount,15)
  assert.equal(band.clip.at(-1).end,4)
})

test('静音与单音不猜测和弦，重音估算需要有足够的可用拍点',()=>{
  for(const input of [new Float32Array(441000),Float32Array.from({length:441000},(_,i)=>.4*Math.sin(2*Math.PI*220*i/44100))]) {
    const b=arrangement(input,[])
    assert.equal(b.motion,null)
    assert.equal(b.functions,null)
    assert.equal(b.key,null)
    assert.deepEqual(b.clip,[])
  }
  const pulses=Array.from({length:24},(_,i)=>({time:i*.25,strength:i%2?1:3}))
  const rhythm={segments:[{start:0,end:6,bpm:120}],beats:Array.from({length:12},(_,i)=>i*.5)}
  assert.deepEqual(beatAccents(pulses,rhythm),[.75,.25,0])
  assert.equal(beatAccents(pulses.slice(0,10),rhythm),null)
})

function sample(i,spacing=.25,step=2,withBand=true) {
  const events=Array.from({length:20},(_,k)=>({pitch:60+step*(k%3),start:k*spacing,end:(k+1)*spacing}))
  return {name:'private-path-'+i+'.mp3',file:{path:'do-not-share'},index:i,
    track:profileTrack({duration:10,coverage:.7,events,band:withBand?band:null})}
}
test('只交换白名单分布，不包含路径、时间、原曲名、逐曲数据和音符',()=>{
  const p=listeningProfile([sample(0),sample(1),sample(2)])
  const summary=preferenceSummary(p)
  const raw=JSON.stringify(summary)
  assert.doesNotMatch(raw,/private-path|do-not-share|start|pitch|\.mp3|notes|sampleRate/)
  assert.deepEqual(parseSummary(raw),summary)
  assert.equal(summary.axes.motion.count,3)
  assert.equal(summary.axes.accents.distribution,null)
  assert.equal(summary.axes.rhythm.distribution[1],1)
})
test('损坏、版本不同、额外字段和无效分布不允许导入',()=>{
  const source=preferenceSummary(listeningProfile([sample(0),sample(1),sample(2)]))
  for (const change of [d=>d.version=2,d=>d.valid=4,d=>d.file='private',d=>d.axes.motion.count=-1,
    d=>d.axes.melody.distribution[0]=1.2,d=>d.axes.rhythm.distribution=[0,.7,0,0],
    d=>d.axes.energy.distribution=null,d=>d.axes.motion.name='bad']) {
    const bad=structuredClone(source)
    change(bad)
    assert.throws(()=>parseSummary(JSON.stringify(bad)))
  }
  for(const text of ['null','{}','invalid']) assert.throws(()=>parseSummary(text))
})
test('两份零同名歌单按特征给出本地推荐，小样本或没有伴奏时标明未知',()=>{
  const local=listeningProfile([sample(0,.16,3),sample(1,.25,1),sample(2,.50,3)])
  const friend=preferenceSummary(listeningProfile([3,4,5].map(i=>sample(i,.25,1,false))))
  const own=preferenceSummary(local)
  const comparison=comparePreferences(own,friend)
  assert.equal(comparison.find(c=>c.id==='motion').unknown,true)
  assert.equal(comparison.find(c=>c.id==='melody').shared.label,'1–2 半音')
  const example=preferenceExample(local,comparison.find(c=>c.id==='melody'))
  assert.equal(example.row.index,1)
  assert.equal(example.clip.focusLength,2)
  assert.equal(recommendTracks(local,friend)[0].row.index,1)
  const sparse=preferenceSummary(listeningProfile([sample(3),sample(4)]))
  assert.ok(comparePreferences(own,sparse).every(c=>c.unknown))
  assert.deepEqual(recommendTracks(local,sparse),[])
})

test('手动排除的版本不参与匹配，核听不重复同一歌曲对且优先展示新片段',()=>{
  const rows=Array.from({length:8},(_,i)=>sample(i))
  rows[0].omitted=true
  const profile=listeningProfile(rows)
  assert.equal(profile.valid.length,7)
  assert.equal(profile.motif.size,7)
  assert.equal(preferenceSummary(profile).valid,7)
  const pairs=samplePhrasePairs(profile.valid,()=>0)
  assert.equal(pairs.length,10)
  assert.equal(new Set(pairs.map(p=>p.examples.map(x=>x.row.index).join('-'))).size,10)
  assert.equal(new Set(pairs.slice(0,3).flatMap(p=>p.examples.map(x=>x.row.index))).size,6)
  assert.ok(pairs.every(p=>p.examples.every(x=>x.row.index!==0)))
  assert.equal(samplePhrasePairs(rows.slice(1,3)).length,1)
})
