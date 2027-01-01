import {spawn} from 'node:child_process'
import {Worker} from 'node:worker_threads'
import {createInterface} from 'node:readline'
import {createHash,randomUUID} from 'node:crypto'
import {readFile,mkdir,writeFile,unlink} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {workKey} from '../src/playlist.js'
import {profileTrack} from '../src/profile.js'
import {audioType,maxAudio} from './netease/source.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'private')
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const readJSON=file=>readFile(file,'utf8').then(JSON.parse).catch(()=>null)
const parts=['C','D','F']
const final=state=>state && ('result' in state || state.error)
const invalid=()=>{throw new RangeError('无效的分析参数')}

function runModels(tracks,signal,emit) {
  const venv=join(root,'local','c-venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
  const python=process.env.HEPAI_PYTHON || (existsSync(venv)?venv:'python')
  const child=spawn(python,['-B','-u','scripts/playlist_models.py'],{
    cwd:root,windowsHide:true,env:{...process.env,PYTHONUTF8:'1',HF_HUB_OFFLINE:'1',USE_TF:'0',
      OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2'}})
  const stop=()=>child.kill()
  signal.addEventListener('abort',stop,{once:true})
  child.stderr.pipe(process.stderr,{end:false})
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    try {
      const {part,...value}=JSON.parse(line)
      if(part==='C'||part==='F') emit(part,value)
    } catch { /* Ignore dependency notices on stdout. */ }
  })
  child.once('error',()=>{})
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(tracks.map(({raw,...item})=>item)))
  child.once('close',()=>{
    signal.removeEventListener('abort',stop)
    for(const part of ['C','F'])emit(part,{error:'未完成，请检查本机 Python、模型和依赖。详见 docs/USAGE.md。'})
  })
}

export function launchAnalysis(tracks,signal,emit) {
  const worker=new Worker(new URL('./playlist-contours.mjs',import.meta.url),{
    workerData:tracks.map(({index,title,raw})=>({index,title,raw}))})
  const stop=()=>worker.terminate()
  signal.addEventListener('abort',stop,{once:true})
  worker.on('message',msg=>emit('D',msg))
  worker.once('error',e=>console.error('D',e.message))
  worker.once('exit',()=>{
    signal.removeEventListener('abort',stop)
    emit('D',{error:'曲线分析中断，请重试。'})
  })
  runModels(tracks,signal,emit)
}

// A job only knows recordings served by /api/audio or paired by the listener.
// Neither paths nor cache keys are accepted from the browser.
export function playlistAnalysis(manifest,launch=launchAnalysis) {
  const files=new Map(),temps=new Set()
  let run,closed=false
  function remember(index,path,bytes) {
    const key=digest(bytes)
    if(files.get(index)?.key!==key)files.set(index,{index,key,path,title:String(manifest.rows[index].title||('曲目 '+(index+1)))})
  }
  async function supplement(index,req) {
    if(!Number.isSafeInteger(index)||index<0||index>=manifest.rows.length||closed)invalid()
    const chunks=[]
    let size=0
    for await(const b of req) {
      if((size+=b.length)>maxAudio)invalid()
      chunks.push(b)
    }
    const buffer=Buffer.concat(chunks)
    const dir=join(local,'acdf','temporary')
    const path=join(dir,randomUUID()+'.'+audioType(buffer))
    await mkdir(dir,{recursive:true})
    await writeFile(path,buffer,{flag:'wx'})
    if(closed){await unlink(path);invalid()}
    temps.add(path)
    remember(index,path,buffer)
  }
  async function cached(index) {
    const item=files.get(index)
    if(!item)invalid()
    const m=await readJSON(join(local,'phrase-features',item.key+'.json'))
    if(m?.version!==1 || !Array.isArray(m.freq))return {}
    const d=await readJSON(join(local,'contour-f0-v1',item.key+'.json'))
    const raw=d?.hash===item.key ? d : m
    measure(index,{raw,lines:profileTrack(m).lines.map(l=>[l.notes[0].start,l.notes.at(-1).end])})
    return {features:m}
  }
  function measure(index,{raw,lines}) {
    const item=files.get(index)
    if(!item||!raw||!Array.isArray(lines)||lines.length>2000)invalid()
    const {duration,step,offset,freq,confidence}=raw
    if(!Number.isFinite(duration)||duration<.15||duration>600.1||step!==.03||
       !Number.isFinite(offset)||offset<0||offset>1||!Array.isArray(freq)||freq.length>20001||
       !freq.every(n=>Number.isFinite(n)&&n>=0&&n<=2000)||
       (confidence && (!Array.isArray(confidence)||confidence.length!==freq.length||
         !confidence.every(x=>Number.isFinite(x)&&x>=0&&x<=1)))||
       !lines.every((x,i)=>Array.isArray(x)&&x.length===2&&x.every(Number.isFinite)&&
         x[0]>=0&&x[0]<x[1]&&x[1]<=duration+.05&&(!i||x[0]>=lines[i-1][1]-.001)))invalid()
    Object.assign(item,{duration,lines,raw:{duration,step,offset,freq,confidence}})
    return {}
  }
  function cancel(id){
    if(!run || id && run.id!==id)return
    clearTimeout(run.timer)
    run.controller.abort()
    run=null
  }
  function start(indices) {
    if(closed||!Array.isArray(indices)||!indices.length||indices.length>manifest.rows.length||
      new Set(indices).size!==indices.length)invalid()
    const tracks=[],seen=new Set()
    for(const i of indices) {
      const item=files.get(i)
      if(!item?.raw)invalid()
      const title=workKey(item.title)
      if(seen.has(item.key)||seen.has('title:'+title))continue
      seen.add(item.key)
      seen.add('title:'+title)
      tracks.push(item)
    }
    cancel()
    const current=run={id:randomUUID(),controller:new AbortController(),states:{},revision:0}
    const emit=(part,state)=>{
      if(current!==run||final(current.states[part]))return
      current.states[part]={...state,revision:++current.revision}
    }
    for(const key of parts)emit(key,{progress:'等待计算'})
    launch(tracks,current.controller.signal,emit)
    return poll(current.id,0)
  }
  function poll(id,since) {
    if(!run||run.id!==id||!Number.isSafeInteger(since))invalid()
    const done=parts.every(k=>final(run.states[k]))
    clearTimeout(run.timer)
    if(!done)run.timer=setTimeout(cancel,300000).unref()
    const changes=Object.entries(run.states).filter(([,v])=>v.revision>since)
    return {id,revision:run.revision,done,states:Object.fromEntries(changes)}
  }
  async function close() {
    closed=true
    cancel()
    files.clear()
    await Promise.all([...temps].map(f=>unlink(f).catch(()=>{})))
    temps.clear()
  }
  return {remember,supplement,cached,measure,start,poll,cancel,close}
}
