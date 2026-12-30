import test from 'node:test'
import assert from 'node:assert/strict'
import {profileTrack, listeningProfile, segmentPhrases} from '../src/profile.js'
import {pcmWav} from '../src/separate.js'

function sequence(pitches,spacing=.25,start=0) {
  return pitches.map((pitch,i)=>({pitch,start:start+i*spacing,end:start+(i+1)*spacing}))
}
function track(events,overrides={}) {
  return profileTrack({events,duration:30,coverage:.6,...overrides})
}
const ascending = sequence(Array.from({length:17},(_,i)=>50+i*2))

test('歌单中的每首歌等权，重复的短句仅算一首，识别缺失和失败记录不计入均值',()=>{
  const a = track(ascending)
  const b = track(sequence(Array(61).fill(58)))
  const sparse = track(ascending,{coverage:.03})
  const rows = [{track:a},{track:b},{track:sparse},{error:'损坏'},{skipped:'重复'}]
  const p = listeningProfile(rows)
  assert.deepEqual(p.meanBins,[.5,.5,0,0])
  assert.equal(p.valid.length,2)
  assert.equal(p.pairs,76)
  assert.equal(p.duration,60)
  assert.equal(p.motif,null)
  assert.equal(p.length,.25)
  assert.equal(p.smallCount,2)
})

test('相同音程的短句允许整体移调和变速，保留每首的实际回听位置',()=>{
  const a = track(ascending), b = track(sequence(ascending.map(n=>n.pitch-5),.5,2))
  const p = listeningProfile([{track:a},{track:b}])
  assert.equal(p.motif.size,2)
  assert.deepEqual(p.motif.steps,Array(16).fill(2))
  assert.deepEqual(p.motif.examples.map(x=>x.clip.end),[4.25,10.5])
  assert.equal(p.motif.error,0)
  assert.deepEqual(p.motif.examples.map(x=>x.clip.start),[0,2])
  assert.equal(p.spacing,.375)
  assert.equal(p.motif.group.size,2)
})

test('整句中四音相同，但前后不同或最后一音长短不符时不计为相似乐句',()=>{
  const a=sequence([60,62,64,65,67,69])
  const b=sequence([61,62,64,65,67,68])
  const c=structuredClone(a)
  c.at(-1).end+=1.5
  const repeat = notes=>track([0,5,10].flatMap(t=>notes.map(n=>({...n,start:n.start+t,end:n.end+t}))))
  const rows=[a,b,c].map(notes=>({track:repeat(notes)}))
  assert.equal(listeningProfile(rows).motif,null)
})

test('延长收音后立即起下一句，两句各自保留首尾和短接长位置',()=>{
  const notes=sequence([60,62,64,65],.2)
  notes[3].end=1.35
  notes[3].beats=1.5
  notes.push(...sequence([62,64,65,67],.2,1.35))
  const split=segmentPhrases(notes)
  assert.deepEqual(split.map(run=>run.length),[4,4])
  const t=track(notes)
  assert.equal(t.holds.length,1)
  assert.equal(t.holds[0].end,1.35)
  assert.equal(t.holds[0].focus,0)
  assert.equal(t.pairs,6)
  assert.equal(t.phrases[1].start,1.35)
})

test('空隙、未识别段和可能的八度跳变会切断例句',()=>{
  const first = sequence([60,62,63])
  const end = {pitch:65,start:.75,end:1.35}
  const full = track([...first,end])
  assert.equal(full.holds.length,1)
  assert.deepEqual(full.phrases[0].steps,[2,1,2])
  for(const events of [
    [...first,{pitch:null,start:.75,end:.95},{...end,start:.95,end:1.65}],
    [...first,{...end,start:1,end:1.7}],
    [...first,{...end,pitch:75}]
  ]) {
    const t = track(events)
    assert.equal(t.holds.length,0)
    assert.equal(t.phrases.length,0)
  }
  assert.equal(track([...first,{...end,pitch:75}]).bins[3],1/3)
})

test('速度要同时满足覆盖和集中度限制，缺失结果不置零',()=>{
  const withTempo = bpms=>track(ascending,{rhythm:{segments:bpms.map((bpm,i)=>({bpm,start:i*2,end:i*2+2}))}})
  assert.equal(withTempo([100,100,100,100]).bpm,null)
  assert.equal(withTempo([70,80,95,105,120,150]).bpm,null)
  const stable = withTempo([125,122,125,124,123,85])
  assert.equal(stable.bpm,125)
  assert.equal(stable.covered,12)
  assert.equal(listeningProfile([{track:stable}]).tempoCoverage,.4)
})

test('无有效歌曲时不推断偏好，短录音不计入报告',()=>{
  const p=listeningProfile([{track:track(sequence([60,62,64]))},{track:track([])}])
  assert.equal(p.valid.length,0)
  assert.equal(p.motif,null)
  assert.equal(p.spacing,null)
  assert.equal(p.tempoCoverage,0)
})

test('试听片段 WAV 的播放速度与导出采样率一致',()=>{
  const wav = new DataView(pcmWav(new Float32Array(22050*7),22050))
  assert.equal(wav.getUint32(24,true),22050)
  assert.equal(wav.getUint32(28,true),44100)
  assert.equal(wav.getUint32(40,true),22050*7*2)
})
