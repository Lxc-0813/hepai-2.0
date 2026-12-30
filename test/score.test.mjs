import test from 'node:test'
import assert from 'node:assert/strict'
import {transcribe,numberLabel,scorePages} from '../src/score.js'
import {analyzePitch} from '../src/pitch.js'
import {separate,pcmWav} from '../src/separate.js'

test('简谱按选定的调标注数字、升号与八度',()=>{
  assert.deepEqual(numberLabel(60),{symbol:'1',octave:0})
  assert.deepEqual(numberLabel(49),{symbol:'♯1',octave:-1})
  assert.deepEqual(numberLabel(74,2),{symbol:'1',octave:1})
  assert.deepEqual(numberLabel(59),{symbol:'7',octave:-1})
})
test('清晰单频和短掉帧归并，长静音和不确定声音分开',()=>{
  const freq = Array(30).fill(440)
  freq[14]=0
  freq.fill(0, 0, 8)
  freq.fill(0, 22)
  const events=transcribe({freq,quiet:freq.map((_,i)=>i<8),step:.03,offset:.02,duration:.92})
  assert.deepEqual(events.map(e=>e.pitch ?? (e.rest?'rest':'unknown')),['rest',69,'unknown'])
  assert.ok(Math.abs(events[1].start-.24)<.03)
  assert.ok(Math.abs(events[1].end-.66)<.03)
})
test('静音不生成音符，稳定音高可渲染为简谱',()=>{
  const f = new Float32Array(12000)
  assert.equal(transcribe(analyzePitch(f))[0].rest,true)
  for(let i=0;i<f.length;i++) f[i]=.5*Math.sin(2*Math.PI*440*i/12000)
  const notes=transcribe(analyzePitch(f))
  assert.equal(notes.length,1)
  assert.equal(notes[0].pitch,69)
})
test('长文件分页没有空洞或重叠，支持长延音',()=>{
  const notes=[{start:0,end:12,pitch:69},{start:12,end:12.2,pitch:65}]
  for (const width of [250,850,1200]) {
    const pages=scorePages(notes,12.2,width)
    assert.equal(pages[0].start,0)
    assert.equal(pages.at(-1).end,12.2)
    for (let i=1;i<pages.length;i++) assert.equal(pages[i-1].end,pages[i].start)
    for (const page of pages) assert.ok(page.items.length)
  }
})
test('频谱掩码重建保持幅度与时间，单声道与双声道均支持',async()=>{
  const signal = Float32Array.from({length:44100},(_,i)=>.3*Math.sin(2*Math.PI*220*i/44100))
  for (const channels of [[signal.slice()],[signal.slice(),signal.slice()]]) {
    const {voice,backing}=await separate(channels,async x=>x.fill(.7))
    for(let i=0;i<signal.length;i++){
      assert.ok(Math.abs(voice[i]-.7*signal[i])<.002)
      assert.ok(Math.abs(voice[i]+backing[i]-signal[i])<1e-6)
    }
    const wav = new DataView(pcmWav(voice))
    assert.equal(wav.getUint32(24,true),44100)
    assert.equal(wav.getUint32(40,true),88200)
  }
})
