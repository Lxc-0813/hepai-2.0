import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {localRecordings,distinctRecordings} from '../scripts/local-recordings.mjs'
import {workKey,groupWorks,uniqueWorks,playlistMetrics} from '../src/playlist.js'
import {playlistAnalysis} from '../scripts/playlist-analysis.mjs'
import {analysisRanges} from '../src/playlist-report.js'
import {listeningProfile,profileTrack} from '../src/profile.js'
import {preferenceSummary} from '../src/preferences.js'
import {discoverPatterns} from '../src/patterns.js'

const measurement={raw:{freq:[220,220,0],step:.03,offset:.02,duration:10},lines:[[0,4]]}
test('试听导出覆盖全部曲线和点云，合并同一录音内的重叠区间，保留原始位置',()=>{
  const part=(row,start,end)=>({row,start,end})
  const states={
    C:{result:{songs:[{row:4,sections:[{start:0,end:23}]}]}},
    D:{result:{examples:[{clips:[part(1,34,39)]}],groups:[{clips:[part(1,30,36),part(4,3,8)]}]}},
    F:{result:{views:{full:{points:[part(1,0,226)]},sections:{points:[part(1,45,73)]},
      phrases:{points:[part(1,56,58),part(4,23,27)]}},groups:[{examples:[part(7,1,5)]}]}}
  }
  const ranges=analysisRanges(states)
  assert.deepEqual(ranges.get(1),[[0,12],[30,39],[45,58]])
  assert.deepEqual(ranges.get(4),[[0,12],[23,27]])
  assert.deepEqual(ranges.get(7),[[1,5]])
  assert.equal(analysisRanges({C:{error:'failed'}}).size,0)
})
test('本地音频与命令行都按歌名合并不同歌手，清单指定顺序优先于文件名',async t=>{
  const names=['01 - 甲 - 归途.mp3','乙 - 归途（Live）.flac','归途 - Live.wav','归来.wav']
  assert.equal(groupWorks(names.map((name,index)=>({name,index}))).size,2)
  const tmp=await mkdtemp(join(tmpdir(),'hepai-work-'))
  t.after(()=>rm(tmp,{recursive:true,force:true}))
  const dir=join(tmp,'audio'),manifest=join(tmp,'list.json')
  await mkdir(dir)
  for(const name of [...names,'19.mp3','21.mp3'])await writeFile(join(dir,name),'')
  await writeFile(join(tmp,'titles.json'),JSON.stringify({19:'雨 · 甲',21:'雨（现场） · 乙'}))
  const preferred=async m=>distinctRecordings(await localRecordings(dir,m)).map(r=>r.file)
  const first=await preferred()
  assert.equal(first.length,3)
  assert.ok(first.includes('19.mp3'))
  await writeFile(manifest,JSON.stringify({rows:[{id:21,title:'雨（现场）'},{id:19,title:'雨'}]}))
  assert.deepEqual((await preferred(manifest)).slice(0,1),['21.mp3'])
  assert.equal((await preferred(manifest)).length,3)
})
test('同名翻唱、现场版共用作品标识，缺名按歌曲 ID 独立处理',()=>{
  const rows=Array.from({length:5},(_,index)=>({index,songId:String(index+1)}))
  const manifest={rows:[{title:'心 声',artist:'甲'},{title:'心声（Live）',artist:'乙'},
    {title:'心声 - Cover 甲',artist:'丙'},{title:''},{title:''}]}
  const groups=groupWorks(rows,manifest)
  assert.equal(groups.size,3)
  assert.equal(workKey('Ａ B【现场】'),workKey('ab'))
  assert.notEqual(workKey('第一首'),workKey('第二首'))
  assert.deepEqual(uniqueWorks(rows).map(r=>r.index),[0,3,4])
  rows[0].track={reason:''}
  rows[1].duplicate=rows[0]
  rows[1].folded=true
  rows[1].source='cache'
  const coverage=playlistMetrics(manifest,rows)
  assert.equal(coverage.readable,2)
  assert.equal(coverage.usable,1)
})
test('分句、相似组、偏好摘要共享去重结果，切换版本仍然一票',()=>{
  const events=Array.from({length:20},(_,i)=>({start:i*.3,end:i*.3+.28,pitch:60+i%4}))
  const rows=['春','春（翻唱）','秋'].map((name,index)=>({index,name,songId:String(index+1),
    track:profileTrack({events,duration:6,coverage:.9})}))
  groupWorks(rows,{rows:rows.map(r=>({title:r.name}))})
  const calc=()=>listeningProfile(rows,undefined,discoverPatterns)
  assert.equal(preferenceSummary(calc()).valid,2)
  assert.equal(preferenceSummary(calc()).selected,2)
  assert.equal(calc().patterns.groups.length,0)
  rows[0].omitted=true
  assert.deepEqual(calc().valid.map(x=>x.index),[1,2])
})
test('歌曲结构、旋律曲线和向量始终接收同一份完整去重清单，取消后旧结果不回写',async()=>{
  const rows=Array.from({length:13},(_,index)=>({title:'作品'+index}))
  rows[7].title='作品0（现场）'
  const jobs=[]
  const task=playlistAnalysis({rows},(tracks,signal,emit)=>jobs.push({tracks,signal,emit}))
  const all=rows.map((_,i)=>i)
  for(const i of all){
    task.remember(i,'fixture',Buffer.from(String(i===11?1:i)))
    task.measure(i,measurement)
  }
  assert.throws(()=>task.start([13]))
  assert.throws(()=>task.measure(1,{...measurement,lines:[[0,12]]}))
  const first=task.start(all)
  assert.deepEqual(jobs[0].tracks.map(t=>t.index),[0,1,2,3,4,5,6,8,9,10,12])
  jobs[0].emit('D',{result:{matched:4}})
  assert.deepEqual(Object.keys(task.poll(first.id,first.revision).states),['D'])
  const next=task.start([7,1])
  assert(jobs[0].signal.aborted)
  assert.throws(()=>task.poll(first.id,0))
  jobs[0].emit('C',{result:'stale'})
  for(const part of ['C','D','F'])jobs[1].emit(part,{result:part})
  const result=task.poll(next.id,0)
  assert(result.done)
  assert.equal(result.states.C.result,'C')
  await task.close()
  assert(jobs[1].signal.aborted)
  assert.throws(()=>task.start([1]))
})
