import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzePitch} from '../src/pitch.js'
import {transcribe} from '../src/score.js'
import {backingPulses, estimateRhythm} from '../src/rhythm.js'
import {evaluateScore} from '../src/evaluate.js'

const signal = (f, duration = 3) =>
  Float32Array.from({length:duration*12000}, (_,i) => f(i/12000))
const tone = t => .3*Math.sin(2*Math.PI*220*t)
const notesAt = starts => starts.map(start => ({start, end:start+.2, pitch:57}))
const near = (a,b,tolerance = .001) => assert.ok(Math.abs(a-b) <= tolerance, a+' ≠ '+b)

test('短停顿和未归零的再次起音分别切开，起音和收音跟随录音', () => {
  for (const floor of [0,.18]) {
    // Use integer sample positions so the last sample in each gap is exact.
    const pcm = Float32Array.from({length:36000}, (_,i) =>
      tone(i/12000) * (i%6000 < 5520 || i>=30000 ? 1 : floor))
    const notes = transcribe(analyzePitch(pcm))
    assert.equal(notes.length,6)
    notes.forEach((n,i) => {
      assert.equal(n.pitch,57)
      near(n.start,i*.5)
      near(n.end,i===5 ? 3 : i*.5+.46)
    })
  }
})

test('不把偏离局部拍点的浅音量回落切成短音，真实中断仍按实测时间保留',()=>{
  const timing = ()=>({segments:[{start:0,end:2,bpm:80}]})
  const notes = (attack,gain)=>{
    const samples = signal(t=>tone(t)*(t>=attack-.04 && t<attack ? gain:1),2)
    return transcribe(analyzePitch(samples),timing).filter(n=>n.pitch!==null)
  }
  assert.equal(notes(.32,.28).length,1)
  assert.equal(notes(.38,.28).length,2)
  near(notes(.32,0)[1].start,.32)
  assert.equal(notes(.19,.28).length,1)
})

test('颤音、渐强渐弱、单个弱块和短暂掉帧不切断长音', () => {
  for (const pcm of [
    signal(t => .3*Math.sin(2*Math.PI*220*t+Math.sin(2*Math.PI*5*t))),
    signal(t => tone(t)*(.55+.45*Math.cos(2*Math.PI*t))),
    signal(t => tone(t)*(t<1 || t>=1.01))
  ]) {
    const report = analyzePitch(pcm)
    report.freq[45] = 0
    assert.deepEqual(transcribe(report),[{start:0,end:3,pitch:57}])
  }
})

test('四个音区的 88 次同音起音和 16 个持续音通过端到端复测', () => {
  for (const [hz,pitch] of [[110,45],[220,57],[440,69],[880,81]]) {
    const sample = (i,gain) => .25*gain*Math.sin(2*Math.PI*hz*i/12000)
    for (const floor of [0,.15]) {
      const notes = [], data = new Float32Array(12000*6)
      for (let i = 0; i < 12; i++) {
        // Equal pitch, different valley lengths (25, 35, 45, 50 ms).
        const a = 6000*i, b = a+6000-[300,420,540,600][i%4]
        notes.push({start:a/12000,end:b/12000,pitch})
        for (let j = a; j < a+6000; j++) data[j] = sample(j,j<b ? 1 : floor)
      }
      const r = evaluateScore(transcribe(analyzePitch(data)),{notes},6)
      assert.equal(r.repeats,11)
      assert.equal(r.missed,0)
      assert.equal(r.f1,1)
    }
    for (const speed of [0,.5,2,5]) {
      const data = Float32Array.from({length:36000},(_,i) =>
        sample(i,.65+.35*Math.cos(2*Math.PI*i/12000*speed)))
      assert.deepEqual(transcribe(analyzePitch(data)),[{start:0,end:3,pitch}])
    }
  }
})

test('换气处保留短休止，非静音的未知段不标为休止', () => {
  let seed = 23
  const pcm = signal(t => {
    if (t >= 1.2 && t < 1.6) return (seed = seed*16807%2147483647)/2147483647-.5
    if (t < .16 || t >= .73 && t < .81 || t >= 2.82) return 0
    return tone(t)
  })
  const events = transcribe(analyzePitch(pcm))
  assert.deepEqual(events.map(n => n.pitch ?? (n.rest?'rest':'?')),
    ['rest',57,'rest',57,'?',57,'rest'])
  near(events[1].start,.16)
  near(events[2].start,.73)
  near(events[2].end,.81)
  near(events.at(-2).end,2.82)
})

test('弱起和切分不移动拍点，音符和休止换算拍数且回听时间不变', () => {
  const events = notesAt([.1,.35,.85,1.35,1.6,1.85,2.35,2.85,3.35,3.85])
  events[1].end = .725
  events.splice(2,0,{start:.725,end:.85,pitch:null,rest:true})
  const copy = structuredClone(events)
  const {segments,beats} = estimateRhythm(events,4.2)
  assert.ok(segments.length && segments.every(s=>s.bpm===120 && s.source==='音符'))
  assert.equal(beats.length,8)
  beats.forEach((b,i)=>near(b,.35+i*.5))
  near(events[1].beats,.75)
  near(events[2].beats,.25)
  assert.deepEqual(events.map(({beats,...e})=>e),copy)
})

test('局部估速跟随变速段，跨段时值分段累加', () => {
  const starts = Array.from({length:32}, (_,i) => .13+(i<16 ? i*.5 : 8+(i-16)*.4))
  const events = notesAt(starts)
  events[15].end = 8.1
  const {segments,beats} = estimateRhythm(events,14.6)
  assert.equal(segments[0].bpm,120)
  assert.equal(segments.at(-1).bpm,150)
  near(events[15].beats,.37*2+.1*2.5)
  assert.equal(beats.length,starts.length)
  beats.forEach((b,i)=>near(b,starts[i],.01))
})

test('有轻微时间抖动时，估速窗口交界处不会丢拍或重复', () => {
  let seed = 31
  const starts = Array.from({length:120}, (_,i) =>
    Math.max(0,i*.5+((seed=seed*16807%2147483647)/2147483647-.5)*.034))
  const {beats} = estimateRhythm(notesAt(starts),60)
  assert.ok(beats.length >= 119)
  for (let i = 1; i < beats.length; i++) near(beats[i]-beats[i-1],.5,.05)
})

test('歌曲模式优先依据伴奏脉冲，伴奏没有稳定拍点时回退到音符', () => {
  const band = Float32Array.from({length:44100*6}, (_,i) =>
    i%26460 < 1323 ? .4*Math.sin(2*Math.PI*100*i/44100) : 0)
  const pulses = backingPulses(band)
  assert.equal(pulses.length,10)
  const events = notesAt(Array.from({length:12}, (_,i) => .1+i*.5))
  const grid = estimateRhythm(events,6,pulses)
  assert.ok(grid.segments.length && grid.segments.every(s=>s.bpm===100 && s.source==='伴奏'))
  near(events[0].beats,1/3)
  const fallback = estimateRhythm(events,6,backingPulses(band.fill(0)))
  assert.ok(fallback.segments.length && fallback.segments.every(s=>s.bpm===120 && s.source==='音符'))
  near(events[0].beats,.4)
})

test('零散、不规则的起音及长静音没有虚构的速度或拍数', () => {
  for (const starts of [[],[0,.5,1,1.5],[.1,.28,1.04,1.47,1.68,2.1,2.97,3.71,3.90,4.82]]) {
    const events = notesAt(starts)
    assert.deepEqual(estimateRhythm(events,6),{segments:[],beats:[]})
    assert.ok(events.every(n=>n.beats===undefined))
  }
  const events = notesAt([0,.5,1,1.5,2,2.5,3])
  events.push({start:3.2,end:12,pitch:null,rest:true})
  const grid = estimateRhythm(events,12)
  assert.ok(grid.beats.length && grid.beats.at(-1)<4)
  assert.equal(events.at(-1).beats,undefined)
})
