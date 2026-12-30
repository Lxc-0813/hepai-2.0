import test from 'node:test'
import assert from 'node:assert/strict'
import {parsePlaylist,fileCandidates,playlistMetrics} from '../src/playlist.js'
import {publicPlaylistId,fetchManifest} from '../scripts/playlist.mjs'

test('网易云两种 CSV 表头、BOM、引号、换行、重复和缺失位置',()=>{
  const a=parsePlaylist('\ufeff序号,歌名,歌手,专辑,歌曲ID,时长,热度,状态\r\n1,"A, B",甲,"live""2""",125,1:00,3,正常\r\n2,,,,124,,,失效\n3,"A, B",甲,,125,,,')
  assert.deepEqual(a.rows.map(r=>r.id),['125','124','125'])
  assert.equal(a.rows[0].album,'live"2"')
  assert.equal(a.rows[1].status,'失效')
  const b=parsePlaylist('index,playlist_name,netease_song_id,song_name,artist_names,album_name,duration_ms\n1,一,100,"甲\n乙",歌手,专辑,20000')
  assert.equal(b.name,'一')
  assert.equal(b.rows[0].title,'甲\n乙')
  assert.equal(b.rows[0].duration,'20000')
  assert.throws(()=>parsePlaylist('歌名,歌手\n"未完'))
  assert.throws(()=>parsePlaylist('???'))
})

test('JSON 依原始 ID 列表复位，保留版本，无详情的条目不丢失',()=>{
  const manifest=parsePlaylist({playlist:{trackCount:5,trackIds:[3,1,3,2],tracks:[
    {id:1,name:'甲',ar:[{name:'A'}],al:{name:'B'}},{id:3,name:'乙',version:'现场'}]}})
  assert.deepEqual(manifest.rows.map(r=>r.title),['乙','甲','乙',''])
  assert.equal(manifest.rows[0].version,'现场')
  assert.equal(manifest.rows[1].artist,'A')
  assert.deepEqual(parsePlaylist(JSON.stringify(manifest)),manifest)
  const first={track:{reason:''}}
  assert.deepEqual(playlistMetrics(manifest,[first,{track:{reason:'稀疏'}},{duplicate:first},{}]),
    {total:5,identified:3,readable:3,usable:2})
})

test('同名多文件不默认配对，保留版本括号，可按 ID 提示',()=>{
  const {rows}=parsePlaylist([{title:'甲'},{title:'甲（现场）'},{id:123}])
  const files=['甲.mp3','甲.flac','123.wav'].map(name=>({name}))
  assert.deepEqual(fileCandidates(rows,files).map(p=>p.file),[-1,-1,2])
  assert.equal(fileCandidates(rows,files)[0].ambiguous,true)
  const versions=parsePlaylist([{id:1,title:'甲'},{id:2,title:'甲',version:'现场版'}]).rows
  assert.ok(fileCandidates(versions,[files[0]]).every(x=>x.ambiguous && x.file===-1))
  assert.deepEqual(fileCandidates([versions[0],versions[0]],[files[0]]).map(x=>x.file),[0,0])
})

test('长链接和短链只获取公开清单，响应不保留个人信息或音频 URL',async()=>{
  assert.equal(await publicPlaylistId('分享 https://music.163.com/#/playlist?id=456'),'456')
  const request=async url=>{
    if(String(url)==='https://163cn.tv/abc') return Response.redirect('https://y.music.163.com/m/playlist?id=456')
    assert.equal(url,'https://music.163.com/api/playlist/detail?id=456')
    return Response.json({code:200,result:{creator:{id:200},trackCount:1,tracks:[{name:'甲',id:5,mp3Url:'unused'}]}})
  }
  const manifest=await fetchManifest('https://163cn.tv/abc',request)
  assert.equal(manifest.rows[0].title,'甲')
  assert.doesNotMatch(JSON.stringify(manifest),/creator|mp3Url/)
  await assert.rejects(()=>publicPlaylistId('https://example.org/playlist?id=1'))
  await assert.rejects(()=>publicPlaylistId('https://music.163.com/song?id=123'))
  await assert.rejects(()=>fetchManifest('123',async()=>Response.json({code:404})))
})
