import test from 'node:test'
import assert from 'node:assert/strict'
import {buildFingerprints,commonCore,searchPair} from '../src/fingerprint.mjs'
import {workKey} from '../scripts/fingerprint/library.mjs'
import {search,shufflePitch} from '../scripts/fingerprint/search.mjs'

// Artificial geometry fixtures. No recordings, private caches or network.
const fixture = [0,4,-1,6,3,0,5,-2,1].map((p,i) => {
  const start = .16+i*.46+(i%3)*.023
  return {start,end:start+.16+i*.01,pitch:60+p,accent:1+i}
})
function move(events,scale=1.25,shift=-4,offset=6) {
  return events.map(n => ({...n,start:n.start*scale+offset,end:n.end*scale+offset,pitch:n.pitch+shift}))
}
const build = (events,pulses) => buildFingerprints({duration:24,events,pulses})
const pair = (x,y) => searchPair(build(x),build(y)).matches[0]
const close = (x,y) => assert.ok(Math.abs(x-y)<1e-8)

test('整体移调、时移与等比例缩放保留三点特征及原秒映射', () => {
  for (const scale of [.625,.72,1,1.46,1.60]) {
    const changed = move(fixture,scale,7)
    const m = pair(fixture,changed)
    assert.equal(m.path.length,fixture.length)
    assert.equal(m.shift,7)
    close(m.scale,scale)
    close(m.offset,6)
    close(m.maxError,0)
    close(m.score,1)
    const reverse = pair(changed,fixture)
    close(reverse.scale,1/scale)
    assert.equal(reverse.shift,-7)
    close(reverse.score,m.score)
  }
})

test('插入装饰音、遗漏音、前后无关上下文，保留严格递增的一对一路径', () => {
  const changed = move(fixture)
  // The detector merged a note into its predecessor, without a breath.
  changed[3].end = changed[4].end
  changed.splice(4,1)
  changed.splice(2,0,{start:7.05,end:7.17,pitch:76})
  changed.unshift({start:.2,end:.6,pitch:82})
  changed.push({start:14,end:15,pitch:44})
  const m = pair(fixture,changed)
  assert.equal(m.path.length,8)
  for (const [index,[i,j]] of m.path.entries()) {
    if (index) assert.ok(i>m.path[index-1][0] && j>m.path[index-1][1])
    assert.equal(changed[j].pitch-fixture[i].pitch,-4)
    close(changed[j].start,fixture[i].start*1.25+6)
  }
  assert.equal(m.path[0][1],1)
  assert.equal(m.path.at(-1)[1],9)
  assert.ok(m.coverage<1)
})

test('相邻比例桶仍能召回有小幅起音误差的五音片段', () => {
  const five = fixture.slice(0,5).map((n,i)=>({...n,start:i*.5,end:i*.5+.28}))
  const moved = move(five).map((n,i)=>({...n,start:n.start+(i%2 ? -.018 : .008)}))
  assert.notEqual(build(five).triples[0].bin, build(moved).triples[0].bin)
  const m = pair(five,moved)
  assert.equal(m.path.length,5)
  assert.ok(m.meanError>0 && m.maxError<.04)
  const reverse = pair(moved,five)
  close(reverse.score,m.score)
  close(reverse.scale,1/m.scale)
})

test('相同节奏下拒绝反向、同向跨度加倍、无变化及只对上三个音的情况', () => {
  for (const pitch of [p=>120-p,p=>60+2*(p-60),()=>60])
    assert.equal(pair(fixture,fixture.map(n=>({...n,pitch:pitch(n.pitch)}))),undefined)
  assert.equal(pair(fixture,fixture.slice(0,3)),undefined)
  const flat = fixture.map(n=>({...n,pitch:63}))
  assert.equal(build(flat).triples.length,0)
  assert.equal(pair(flat,flat),undefined)
})

test('不能跨长休止拼接，两个移调量或不同时间映射的票不能凑成五音', () => {
  const eight = fixture.slice(0,8)
  for (const [scale,shift,offset] of [[1,0,3],[1,3,0],[1,0,.49]]) {
    const y = [...eight.slice(0,4),...move(eight.slice(4),scale,shift,offset)]
    assert.equal(pair(eight,y),undefined)
  }
})

test('时长和重音只参与精排，缺失重音保持未知', () => {
  const noAccent = fixture.map(({accent,...n})=>n)
  const reversed = fixture.map(n=>({...n,accent:10-n.accent}))
  const short = fixture.map(n=>({...n,end:n.start+.12}))
  const m = pair(fixture,noAccent)
  assert.equal(m.accent,null)
  assert.equal(m.score,m.geometry)
  assert.equal(pair(fixture,reversed).accent,0)
  assert.ok(pair(fixture,reversed).score < m.score)
  assert.ok(pair(fixture,short).duration<1)
  const peaks = fixture.map(n=>({time:n.start+.02,strength:n.accent}))
  assert.equal(searchPair(build(fixture),build(noAccent,peaks)).matches[0].accent,1)
})

test('三曲要求闭合到同一批对应音，扩展回放不参与计分', () => {
  const tracks = [fixture,move(fixture),move(fixture,.9,5,1)].map((events,i)=>({fp:build(events),work:String(i),duration:24}))
  const result = search(tracks)
  assert.equal(result.groups.length,1)
  const group = result.groups[0]
  assert.equal(group.path.length,9)
  assert.equal(group.clips[0].from,0)
  close(group.clips[0].end,fixture.at(-1).end)
  close(group.score,1)
  const [a,b,c] = tracks.map(t=>t.fp)
  const ab = searchPair(a,b).matches[0], ac = searchPair(a,c).matches[0], bc = searchPair(b,c).matches[0]
  assert.equal(commonCore(a,b,c,ab,ac,{...bc,path:bc.path.map(([u,v])=>[u,v+1])}),undefined)
  tracks[1].work = tracks[0].work
  const merged = search(tracks)
  assert.equal(merged.stats.compared,2)
  assert.equal(merged.stats.workPairs,1)
  assert.equal(merged.groups.length,0)
})

test('同名版本排除和随机对照不改变输入起音、时长、音高分布', () => {
  assert.equal(workKey({title:'样例（现场）'}),workKey({title:' 样例 '}))
  assert.notEqual(workKey({title:'样例',workId:'1'}),workKey({title:'样例',workId:'2'}))
  const track = {fp:build(fixture),duration:24}
  const shuffled = shufflePitch(track,3,()=>.1)
  const times = ns => ns.map(n=>[n.start,n.end,n.accent])
  const pitches = ns => ns.map(n=>n.pitch).sort()
  assert.deepEqual(times(shuffled.fp.notes),times(fixture))
  assert.deepEqual(pitches(shuffled.fp.notes),pitches(fixture))
  assert.notDeepEqual(shuffled.fp.notes,track.fp.notes)
})

test('无音高、缺失和异常时轴', () => {
  assert.equal(build([{start:0,end:1,pitch:null}]).notes.length,0)
  assert.equal(searchPair(build([]),build(fixture)).matches.length,0)
  assert.throws(()=>build([{start:1,end:25,pitch:50}]),/录音/)
  assert.throws(()=>build([...fixture,...fixture]),/重叠/)
})
