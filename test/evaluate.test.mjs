import test from 'node:test'
import assert from 'node:assert/strict'
import {evaluateScore} from '../src/evaluate.js'

const note = (start,end,pitch = 60) => ({start,end,pitch})

test('复测按录音时间排除前奏与尾奏，漏分与长音误切分别归类', () => {
  const notes = [note(0,.4),note(1,1.5),note(1.5,2),note(2,3,62),note(3.1,3.6)]
  const events = [note(0,.3),note(.3,.9,null),note(1,2),note(2,2.6,62),note(2.6,3,62),note(3.1,3.6)]
  const r = evaluateScore(events,{from:1,to:3,notes},4)
  assert.equal(r.predicted,3)
  assert.equal(r.expected,3)
  assert.equal(r.repeats,1)
  assert.equal(r.missed,1)
  assert.equal(r.extra,1)
  assert.equal(r.precision,2/3)
  assert.equal(r.recall,2/3)
  assert.equal(r.f1,2/3)
  assert.equal(r.offsetF1,0)
  assert.deepEqual(r.issues,[{time:1.5,label:'漏分候选'},{time:2.6,label:'误切候选'}])
})

test('起音容差 100 ms，收音容差取 50 ms 与时长 20% 的较大者，八度须一致', () => {
  const notes = [note(.1,.3),note(1,2),note(2.5,2.7),note(3,4),note(4.5,5)]
  const events = [note(.2,.35),note(.9,2.2),note(2.5,2.751),note(3.101,4),note(4.5,5,72)]
  const r = evaluateScore(events,{notes},5)
  assert.equal(r.count,3)
  assert.equal(r.f1,.6)
  assert.equal(r.offsetF1,.4)
  assert.equal(r.repeats,0)
})

test('多个相近起音一对一匹配，必要时重新分配有歧义的候选', () => {
  const notes = [note(.1,.22),note(.22,.5)]
  const events = [note(0,.15),note(.15,.5)]
  assert.equal(evaluateScore(events,{notes},1).count,2)
  assert.equal(evaluateScore(events.slice(1),{notes},1).count,1)
  assert.equal(evaluateScore([note(.19,.5)],{notes},1).missed,0)
  const empty = evaluateScore([],{notes},1)
  assert.equal(empty.precision,null)
  assert.equal(empty.f1,0)
  assert.equal(empty.missed,1)
})

test('无效区间、音高、重叠及缺失参考谱会给出提示', () => {
  for (const input of [null, {}, {notes:[]}, {notes:[null]}, {notes:[note(0,.5,60.5)]},
    {notes:[note(0,.5),note(.4,.8)]}, {notes:[note(.1,.5)],from:.9}, {to:2}])
    assert.throws(()=>evaluateScore([],input,1),/复测|参考谱/)
})
