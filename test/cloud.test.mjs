import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,readFile,readdir,unlink,rmdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createLibrary} from '../scripts/netease/library.mjs'
import {resolvePlaylist,checkDownload,readAudio,Unavailable,maxAudio} from '../scripts/netease/source.mjs'
import {serve} from '../scripts/serve.mjs'
import {createStorage} from '../scripts/storage.mjs'
import {pcmWav} from '../src/separate.js'

const bytes=Buffer.from(pcmWav(new Float32Array(44100)))
const fixture=()=>Response.json({code:200,playlist:{trackIds:[2,1,3,4,5,6,7,2],trackCount:9,tracks:[
  {id:1,name:'主唱',fee:1,status:0},{id:2,name:'录音',fee:0,status:0,mp3Url:'private'},
  {id:3,name:'限制',fee:8,status:0},{id:4,name:'试听',fee:0,status:0,freeTrialInfo:{}},
  {id:5,name:'不可下载',fee:0,status:0,privilege:{dl:0}},{id:6,name:'未知',status:0}]}})
const resolve=(id,signal)=>resolvePlaylist(id,signal,async()=>fixture(),async()=>null)
async function temporary(t) {
  // macOS exposes /var via a symlink. Storage requires a direct directory.
  const dir=await mkdtemp(join(await realpath(tmpdir()),'hepai-local-test-'))
  t.after(async()=>{
    for (const f of await readdir(dir)) await unlink(join(dir,f))
    await rmdir(dir)
  })
  return dir
}

test('公开歌单保持顺序，匿名过滤收费、试听、不可下载和信息缺失的歌曲',async()=>{
  const {manifest,permitted}=await resolve('312',new AbortController().signal)
  assert.deepEqual(manifest.rows.map(r=>r.id),['2','1','3','4','5','6','7','2'])
  assert.deepEqual([...permitted],['2'])
  assert.doesNotMatch(JSON.stringify(manifest),/mp3Url|private|privilege/)
})
test('拒绝试听、缺失许可、错误 ID、未知来源、超限和残缺响应',async()=>{
  const grant={id:12,code:200,url:'https://example.music.126.net/test.mp3'}
  assert.equal(checkDownload(grant,'12').href,grant.url)
  for (const change of [{id:13},{fee:1},{freeTrialInfo:{}},{code:403},{size:maxAudio+1},
    {url:null},{url:'ftp://example.music.126.net/test'},{url:'https://example.invalid/foo'}])
    assert.throws(()=>checkDownload({...grant,...change},'12'),Unavailable)
  await assert.rejects(readAudio(new Response('unrecognized'),12))
  await assert.rejects(readAudio(new Response(bytes),bytes.length+1))
  await assert.rejects(readAudio(new Response(bytes,{status:206})))
  await assert.rejects(readAudio(new Response(bytes,{headers:{'content-length':String(maxAudio+1)}})))
  const result=await readAudio(new Response(bytes),bytes.length)
  assert.equal(result.ext,'wav')
  assert.deepEqual(result.bytes,bytes)
})
test('分批补全曲目只接受与公开清单同序的详情，按 ID 还原重复位置',async()=>{
  const extra={trackIds:[2,1,3,4,5,6,7,2,9],tracks:[{id:9,name:'九'},{id:7,name:'七'}]}
  const run=trackIds=>resolvePlaylist('312',new AbortController().signal,async()=>fixture(),async()=>({...extra,trackIds}))
  const full=await run(extra.trackIds)
  assert.deepEqual(full.manifest.rows.slice(-3).map(r=>r.title),['七','录音','九'])
  assert.equal((await run([...extra.trackIds].reverse())).manifest.rows.length,8)
})
test('仅保存获准录音，缓存按 ID 复用，拒绝无效名称和已取消的任务',async t=>{
  const folder=await temporary(t)
  let calls=0
  const get=createLibrary(folder,async()=>{calls++;return {bytes,ext:'wav'}})
  const controller=new AbortController(),{signal}=controller
  const job=await resolve('123',signal)
  await assert.rejects(get(job,0,signal),Unavailable)
  job.allow=true
  await assert.rejects(get(job,1,signal),Unavailable)
  await assert.rejects(get(job,0,signal,true),Unavailable)
  assert.equal(calls,0)
  assert.equal((await get(job,0,signal)).source,'download')
  assert.deepEqual(await readFile(join(folder,'2.wav')),bytes)
  assert.equal((await get(job,7,signal,true)).source,'cache')
  job.manifest.rows[1].id='../2'
  await assert.rejects(get(job,1,signal),Unavailable)
  controller.abort()
  await assert.rejects(get({...job,permitted:new Set(['3'])},2,signal),{name:'AbortError'})
  assert.equal(calls,1)
  assert.deepEqual((await readdir(folder)).sort(),['2.wav','2.wav.hepai'])
})
test('本机入口只处理同源清单的有效位置，可补充已有本地录音并释放任务',async t=>{
  const folder=await temporary(t)
  await writeFile(join(folder,'1.wav'),bytes)
  const {server,origin}=await serve({folder,resolve,html:'<head>connect-src blob:</head>',
    download:async()=>{throw Error('never download')}})
  t.after(()=>{server.close();server.closeAllConnections()})
  const post=(route,obj,from=origin)=>fetch(origin+'/api/'+route,{method:'POST',
    headers:{'Content-Type':'application/json',Origin:from},body:JSON.stringify(obj)})
  assert.match(await (await fetch(origin)).text(),/hepai-local/)
  assert.equal((await post('playlist',{input:'312'},'https://example.org')).status,403)
  const {job,sources}=await (await post('playlist',{input:'312'})).json()
  assert.deepEqual(sources.slice(0,3),['local','cache','local'])
  assert.equal((await post('audio',{job,index:-1})).status,400)
  assert.equal((await post('audio',{job,index:0,originals:true})).status,422)
  assert.deepEqual(Buffer.from(await (await post('audio',{job,index:1})).arrayBuffer()),bytes)
  assert.equal((await post('release',{job})).status,200)
  assert.equal((await post('audio',{job,index:1})).status,404)
})

test('文件清理只接受同源确认，预览一次有效，不删除手动加入、替换或后来新增的文件',async t=>{
  const folder=await temporary(t)
  const {server,origin}=await serve({folder,reportDirs:[],html:'<head>connect-src blob:</head>'})
  t.after(()=>{server.close();server.closeAllConnections()})
  const post=(route,body,from=origin)=>fetch(origin+'/api/storage/'+route,{method:'POST',
    headers:{'Content-Type':'application/json',Origin:from},body:JSON.stringify(body)})
  const signal=new AbortController().signal
  const job={...await resolve('312',signal),allow:true}
  const get=createLibrary(folder,async()=>({bytes,ext:'wav'}))
  await get(job,0,signal)
  await writeFile(join(folder,'3.wav'),bytes)
  assert.equal((await post('preview',{kind:'audio'},'https://example.org')).status,403)
  assert.equal((await post('preview',{kind:'unknown'})).status,400)
  const {token,files}=await (await post('preview',{kind:'audio'})).json()
  assert.deepEqual(files.map(f=>f.name),['2.wav'])
  assert.equal((await post('remove',{kind:'audio'})).status,409)
  assert.equal((await post('remove',{kind:'reports',token})).status,409)
  await writeFile(join(folder,'2.wav'),'new recording')
  const result=await (await post('remove',{kind:'audio',token})).json()
  assert.equal(result.deleted,0)
  assert.equal(result.skipped.length,1)
  assert.equal((await post('remove',{kind:'audio',token})).status,409)
  assert.equal(await readFile(join(folder,'2.wav'),'utf8'),'new recording')
  assert.deepEqual(await readFile(join(folder,'3.wav')),bytes)
  assert.equal((await (await post('preview',{kind:'audio'})).json()).files.length,0)
})

test('只列入有合拍标记的报告，预览后生成的报告不进入当前删除计划',async t=>{
  const folder=await temporary(t)
  const store=createStorage(folder,[{dir:folder,label:'测试文件'}])
  const doc='<!doctype html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy">'+
    '<title>合拍 · 我的听歌偏好</title></head><body><main><article id="profileSheet"></article></main></body></html>'
  await writeFile(join(folder,'合拍-乐句对照.html'),doc)
  await writeFile(join(folder,'合拍-我的听歌偏好.html'),'not a report')
  await writeFile(join(folder,'其他网页.html'),doc)
  await writeFile(join(folder,'合拍-偏好摘要.json'),'{}')
  const {token,files}=await store.preview('reports')
  assert.deepEqual(files.map(f=>f.name),['合拍-乐句对照.html'])
  await writeFile(join(folder,'合拍-我的听歌偏好（含试听） (1).html'),doc)
  assert.deepEqual(await store.remove('reports',token),{deleted:1,skipped:[]})
  assert.equal((await readdir(folder)).length,4)
  assert.equal((await store.preview('reports')).files.length,1)
})
