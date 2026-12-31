import test from 'node:test'
import assert from 'node:assert/strict'
import {segmentByRules,phraseContext} from '../src/phrase-rules.js'
import {profileTrack,listeningProfile} from '../src/profile.js'
import {preferenceSummary} from '../src/preferences.js'
import {boundaryCounts,syntheticBenchmark} from '../scripts/evaluate-phrases.mjs'

// Non-song event fixtures. The clock is intentionally independent of any meter.
const run=(start,count=16,step=.4)=>Array.from({length:count},(_,i)=>({
  start:start+i*step,end:start+(i+1)*step,pitch:55+(i*7%5)
}))
const gap=(start,end,rest=false)=>({start,end,pitch:null,rest})
const input=events=>({events,coverage:.7,duration:events.at(-1).end+.3})
const split=events=>segmentByRules(input(events))

test('边界计分一对一，多切不能重复得分，合成对照可复现',()=>{
  assert.deepEqual(boundaryCounts([2,5],[1.6,2,5.5],.5),{reference:2,predicted:3,hits:2})
  const results=syntheticBenchmark()
  assert.deepEqual(results,syntheticBenchmark())
  assert.ok(results.dropout.rules.f1>results.dropout.old.f1)
  assert.equal(results.held.rules.reference,24*5)
  assert.ok(results.ambiguous.rules.f1<results.breath.rules.f1)
})

test('短暂丢音、弱起、短促音与一次真实大跳保留，音符时轴不改写',()=>{
  const events=run(.8)
  events[0].start=1.1
  events[5].end-=.18
  events.splice(6,0,gap(events[5].end,events[6].start))
  for(const n of events.slice(11))n.pitch+=9
  const copy=structuredClone(events)
  const lines=split(events)
  assert.deepEqual(events,copy)
  assert.equal(lines.length,1)
  assert.equal(lines[0].reject,'')
  assert.equal(lines[0].notes.length,16)
  assert.ok(lines[0].start<events[0].start)
  assert.ok(lines[0].end>events.at(-1).end)
})

test('已确认休止和长缺失均阻止跨段拼句，短尾句只记入原始分区',()=>{
  const events=[...run(0),gap(6.4,7.6,true),...run(7.6),gap(14,17),...run(17,3)]
  const lines=split(events)
  assert.equal(lines.length,3)
  assert.deepEqual(lines.map(l=>l.left.reason),['开头','长休止','长空隙'])
  assert.equal(lines.at(-1).reject,'有效跨度不足')
  assert.equal(profileTrack(input(events)).lines.length,2)
  assert.deepEqual(split([gap(0,4)]),[])
})

test('全局分句优先选择邻近的收束位置，短缺失不单独决定边界',()=>{
  const events=run(0,32)
  events[8].end-=.16
  events[14].end+=.3
  events[15].start+=.3
  events[15].end=6.9
  for(const n of events.slice(16)){n.start+=.9;n.end+=.9}
  const lines=split(events)
  assert.equal(lines.length,2)
  assert.equal(lines[0].notes.length,16)
  assert.ok(lines[0].end>=6.9)
  assert.ok(lines[1].start<=7.3)
  assert.ok(lines[1].start>=lines[0].end)
})

test('拍点缺失可用秒数，可选歌词与小节提示只选择真实起音',()=>{
  const events=run(.2,36)
  const t=events[17].start
  const lines=segmentByRules({...input(events),barStarts:[t+.04],lineStarts:[t-.1]})
  assert.equal(lines.length,2)
  assert.equal(lines[1].notes[0].start,t)
  assert.equal(lines[1].left.reason,'歌词行首')
  const one=split([{start:0,end:41,pitch:64}])
  assert.equal(one.length,1)
  assert.equal(one[0].notes[0].end,41)
  assert.ok(one[0].reject)
})

test('局部动机用完整上下文，只有对应的音符高亮，不延伸跨句匹配',()=>{
  const notes=run(0)
  const track=profileTrack(input([...notes,...run(9)]))
  const motif={notes:notes.slice(3,7),start:notes[3].start,end:notes[6].end}
  const full=phraseContext(track,motif)
  assert.equal(full.notes.length,16)
  assert.equal(full.matchStart,motif.start)
  assert.equal(full.matchEnd,motif.end)
  assert.equal(full.focus,3)
  assert.equal(full.focusLength,4)
  assert.equal(phraseContext(track,{...motif,end:11}),null)
  assert.equal(phraseContext(track,full),full)
  assert.deepEqual(motif.notes,notes.slice(3,7))
})

test('高密度八度跳变和音高不变的片段可弃权，局部匹配不能借用别句回放',()=>{
  const notes=run(0)
  for(const [i,n] of notes.entries())n.pitch=i%2?72:60
  const lines=split(notes)
  assert.equal(lines[0].reject,'疑似八度跳变')
  const track=profileTrack(input(notes))
  assert.equal(track.primary,null)
  assert.equal(phraseContext(track,{notes,start:0,end:6.4}),null)
  assert.equal(split(notes.map(n=>({...n,pitch:60})))[0].reject,'音高不变')
})

test('保留严格匹配基线和隐私摘要，重复上下文不增加匹配分数',()=>{
  const events=run(0)
  events[7].end-=.16
  events.splice(8,0,gap(events[7].end,events[8].start))
  const rows=Array.from({length:3},(_,index)=>({index,track:profileTrack(input(events))}))
  const baseline=listeningProfile(rows)
  const current=listeningProfile(rows,phraseContext)
  assert.equal(current.motif.size,3)
  assert.equal(current.motif.error,baseline.motif.error)
  assert.equal(current.motif.examples[0].clip.notes.length,8)
  assert.equal(current.valid[0].track.lines[0].notes.length,16)
  assert.deepEqual(preferenceSummary(current),preferenceSummary(baseline))
  assert.doesNotMatch(JSON.stringify(preferenceSummary(current)),/notes|pitch|start|lines|boundary|matchEnd/)
})

test('随机长序列中每个音符只出现一次，所有回放均有界、互不交叠',()=>{
  let seed=51
  const random=()=>((seed=seed*16807%2147483647)/2147483647)
  for(let trial=0;trial<40;trial++) {
    const notes=[]
    let at=0
    while(at<180) {
      const end=at+.06+random()**3*1.5
      notes.push({start:at,end,pitch:55+Math.floor(random()*9)})
      at=end+random()**4*1.8
    }
    const lines=split(notes)
    assert.deepEqual(lines.flatMap(x=>x.notes),notes)
    for(const [i,l] of lines.entries()) {
      assert.ok(l.start>=(lines[i-1]?.end??0)-1e-9)
      assert.ok(l.end<=input(notes).duration && l.start<=l.notes[0].start && l.end>=l.notes.at(-1).end)
      assert.ok(Number.isFinite(l.quality))
    }
  }
})
