import test from 'node:test'
import assert from 'node:assert/strict'
import {parsePlaylist,fileCandidates,playlistMetrics} from '../src/playlist.js'
import {publicPlaylistId,fetchManifest} from '../scripts/playlist.mjs'

test('整段手机分享文本支持转义冒号、不换行空格和 creatorId，仍只识别网易云链接',async()=>{
  const text='分享歌单: 我喜欢的音乐 某用户 https\\://music.163.com/m/playlist?id=45123&creatorId=777\u00a0  '
  assert.equal(await publicPlaylistId(text),'45123')
  assert.equal(await publicPlaylistId('链接 https\\:\\/\\/music.163.com/m/playlist?creatorId=777&amp;id=45123。'),'45123')
  assert.equal(await publicPlaylistId('\u200b 45123\u00a0'),'45123')
  await assert.rejects(publicPlaylistId('https\\://example.org/m/playlist?id=444'))
  await assert.rejects(publicPlaylistId('没有有效链接 123'),/没有识别/)
})

test('旧接口 20001 时读取公开 v6 清单，每 100 项补全详情，按照原始 ID 排序',async()=>{
  const ids=Array.from({length:277},(_,i)=>({id:i+1}))
  const row=({id})=>({name:'曲目'+id,id,artists:[{name:'歌手'}],mp3Url:'ignored'})
  const batches=[]
  const manifest=await fetchManifest('https\\://music.163.com/m/playlist?id=45123&creatorId=777',async url=>{
    const {pathname,searchParams}=new URL(url)
    assert.equal(searchParams.has('creatorId'),false)
    if (pathname==='/api/playlist/detail') return Response.json({code:20001})
    if (pathname==='/api/v6/playlist/detail') return Response.json({code:200,playlist:{
      id:45123,privacy:0,trackCount:277,trackIds:ids,tracks:ids.slice(0,6).map(row)}})
    assert.equal(pathname,'/api/song/detail')
    const group=JSON.parse(searchParams.get('ids'))
    batches.push(group.length)
    return Response.json({code:200,songs:[row({id:999}),...group.reverse().map(id=>row({id}))]})
  })
  assert.deepEqual(batches,[100,100,71])
  assert.deepEqual(manifest.rows.map(t=>t.id),ids.map(t=>String(t.id)))
  assert.equal(manifest.rows.filter(t=>t.title && t.artist).length,277)
  assert.doesNotMatch(JSON.stringify(manifest),/creatorId|mp3Url|ignored/)
})

test('缺少曲目详情时保留缺口和重复位置，不继续读取非公开歌单',async()=>{
  const playlist={trackIds:[1,1,2,3],tracks:[{id:2,name:'二'}],trackCount:4,privacy:0}
  const request=async url=>url.includes('/song/detail')?Response.json({code:503}):Response.json({code:200,playlist})
  const partial=await fetchManifest('400',request)
  assert.deepEqual(partial.rows.map(r=>r.title),['','','二',''])
  assert.deepEqual(partial.rows.map(r=>r.id),['1','1','2','3'])
  let calls=0
  await assert.rejects(fetchManifest('400',async()=>{
    calls++
    return Response.json({code:200,playlist:{...playlist,privacy:10}})
  }),/公开/)
  assert.equal(calls,1)
})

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

test('按首位歌手配对带序号文件，忽略试听和过滤后的顺序，多个版本留空',()=>{
  const {rows}=parsePlaylist([{id:123,title:'甲',artist:'林 / 叶'},{id:124,title:'乙',artist:'柳'}])
  const files=['001 - 柳 - 乙.mp3','043 - 林 - 甲.flac','林 - 甲 [试听].mp3'].map(name=>({name}))
  assert.deepEqual(fileCandidates(rows,files).map(c=>c.file),[1,0])
  assert.equal(fileCandidates([rows[0]],[files[2]])[0].file,-1)
  const editions=[rows[0],{...rows[0],id:'128',artist:'林 / 青'}]
  assert.ok(fileCandidates(editions,files).every(c=>c.ambiguous && c.file===-1))
  const more=[...files,{name:'128.mp3'}]
  assert.ok(fileCandidates(editions,more).every(c=>c.ambiguous && c.file===-1))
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
