// Local B evaluation. No network calls. Cache feature data only under private/.
// Run after pack.mjs, e.g. node scripts/repetition.mjs /path/to/case
// Input: case/audio/*.mp3, optional case/titles.json mapping stems to names.
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {join,resolve,parse} from 'node:path'
import {fileURLToPath} from 'node:url'
import {separate} from '../src/separate.js'
import {analyzePitch} from '../src/pitch.js'
import {transcribe} from '../src/score.js'
import {arrangement,beatAccents} from '../src/arrangement.js'
import {estimateRhythm,backingPulses} from '../src/rhythm.js'
import {profileTrack,listeningProfile} from '../src/profile.js'

const script=fileURLToPath(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const peak=()=>Math.round(process.resourceUsage().maxRSS/1024)
const ffmpeg=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-threads','1','-y',...args])

async function split(file,dir) {
  const {default:ort}=await import('../local/package/dist/ort.wasm.min.mjs')
  const local=key=>join(dir,key)
  ffmpeg('-i',file,'-ar','44100','-ac','2','-f','f32le',local('mix'))
  ort.env.wasm.numThreads=1
  const open=name=>ort.InferenceSession.create(fs.readFileSync(join(root,'local',
    'sherpa-onnx-spleeter-2stems-fp16',name+'.fp16.onnx')),
    {executionProviders:['wasm'],enableCpuMemArena:false,enableMemPattern:false})
  const vocals=await open('vocals'), accompaniment=await open('accompaniment')
  async function predict(mag) {
    const input=new ort.Tensor('float32',mag,[2,1,512,1024])
    const run=async m=>(await m.run({[m.inputNames[0]]:input}))[m.outputNames[0]].data
    const v=await run(vocals), b=await run(accompaniment)
    for (let i=0;i<v.length;i++) v[i]=v[i]**2/(v[i]**2+b[i]**2+1e-10)
    return v
  }
  const input=fs.openSync(local('mix'),'r'), length=fs.fstatSync(input).size/8
  if (!length || length>44100*600) throw Error('录音为空或超过十分钟')
  const voice=fs.openSync(local('voc'),'w'), backing=fs.openSync(local('back'),'w')
  try {
    await separate(null,predict,undefined,{
      length,
      read(start,n) {
        const a=new Float32Array(n*2)
        if (fs.readSync(input,a,0,n*8,start*8)!==n*8) throw Error('音频分块读取不完整')
        const l=new Float32Array(n), r=new Float32Array(n)
        for (let i=0;i<n;i++) {l[i]=a[2*i];r[i]=a[2*i+1]}
        return [l,r]
      },
      write(start,v,[l,r],offset) {
        const b=new Float32Array(v.length)
        for (let j=0;j<v.length;j++) b[j]=.5*(l[j+offset]+r[j+offset])-v[j]
        fs.writeSync(voice,v)
        fs.writeSync(backing,b)
        if (peak()>540) throw Error('分离进程峰值超过 540 MiB，停止测试')
        global.gc?.()
      }
    })
  } finally {
    for (const fd of [voice,backing,input]) fs.closeSync(fd)
  }
  ffmpeg('-f','f32le','-ar','44100','-ac','1','-i',local('voc'),'-ar','12000','-f','f32le',local('mono'))
  console.log('分离峰值',peak(),'MiB')
}

function features(dir,hash) {
  const pcm=name=>{
    const data=fs.readFileSync(join(dir,name))
    return new Float32Array(data.buffer,data.byteOffset,data.length/4)
  }
  const backing=pcm('back'), vocal=pcm('mono')
  const pulses=backingPulses(backing), band=arrangement(backing,pulses)
  const result=analyzePitch(vocal,undefined,true)
  const {duration,coverage}=result
  const events=transcribe(result,ns=>estimateRhythm(ns,duration,pulses))
  const rhythm=estimateRhythm(events,duration,pulses)
  band.accents=beatAccents(pulses,rhythm)
  fs.writeFileSync(join(dir,'result.json'),JSON.stringify({hash,events,duration,coverage,rhythm,band}))
}

async function digest(file) {
  const hash=createHash('sha256')
  for await (const data of fs.createReadStream(file)) hash.update(data)
  return hash.digest('hex')
}

function prepare(file,cache,hash) {
  const folder=fs.mkdtempSync(join(cache,'work-'))
  const run=(...args)=>execFileSync(process.execPath,
    ['--expose-gc','--max-old-space-size=96',script,...args],{stdio:'inherit'})
  try {
    // Separate processes, never concurrent. Release the model before reading
    // the backing, and release both waveforms before the next song.
    run('--split',file,folder)
    run('--features',folder,hash)
    fs.renameSync(join(folder,'result.json'),join(cache,hash+'.json'))
  } finally {
    fs.rmSync(folder,{recursive:true,force:true})
  }
}

async function review(folder,cacheOnly) {
  const dir=join(folder,'audio'), cache=join(root,'private','repetition-v1')
  fs.mkdirSync(cache,{recursive:true})
  const names=join(folder,'titles.json')
  const titles=fs.existsSync(names)? JSON.parse(fs.readFileSync(names,'utf8')):{}
  const files=fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile() && /\.mp3$/i.test(x.name))
    .map(x=>x.name).sort()
  if (!files.length) throw Error('audio 目录中没有 MP3')
  const rows=[], seen=new Set(), skipped=[]
  for (const [index,file] of files.entries()) {
    const input=join(dir,file), hash=await digest(input)
    const key=parse(file).name, cached=join(cache,hash+'.json')
    if (seen.has(hash)) {skipped.push({file,reason:'文件内容重复'});continue}
    if (!fs.existsSync(cached)) {
      if (cacheOnly) {skipped.push({file,reason:'尚未分析'});continue}
      console.log(index+1,'/',files.length,file)
      prepare(input,cache,hash)
    }
    const raw=JSON.parse(fs.readFileSync(cached,'utf8'))
    if (raw.hash!==hash) throw Error('特征与录音不匹配')
    seen.add(hash)
    const track=profileTrack(raw)
    if (track.reason) {skipped.push({file,reason:track.reason});continue}
    rows.push({index,file,title:Object.hasOwn(titles,key) ? String(titles[key]) : key,track})
  }
  const profile=listeningProfile(rows)
  const slim=x=>({start:x.start,end:x.end,notes:x.notes.map(n=>[n.start,n.end,n.pitch]),
    metered:x.metered,similarity:x.similarity})
  const songs=rows.map(r=>{
    const t=r.track
    const prior=profile.motif?.group.get(r)?.[0] || t.holds[0] || t.phrases[0] || t.example
    return {file:r.file,title:r.title,duration:t.duration,prior:prior&&slim(prior),
      passages:t.passages.map(x=>({...slim(x),repeats:x.repeats.map(slim)}))}
  })
  const skeletons=profile.skeletons.map(({size,similarity,skipped,examples})=>({
    size,similarity,skipped,examples:examples.map(({row,clip})=>({
      ...slim(clip),anchors:clip.anchors,file:row.file,title:row.title
    }))
  }))
  const data={version:2,total:files.length,songs,skipped,skeletons}
  const json=JSON.stringify(data)
  const html=fs.readFileSync(new URL('repetition-review.html',import.meta.url),'utf8')
    .replace('/*RESULTS*/null',()=>json.replaceAll('<','\\u003c'))
  fs.writeFileSync(join(folder,'branch-b.html'),html)
  fs.writeFileSync(join(folder,'branch-b.json'),json)
  console.log(songs.length,'首有效，',songs.filter(s=>s.passages.some(x=>x.repeats.length)).length,
    '首找到同曲重复。报告目录',folder)
}

const [task,a,b]=process.argv.slice(2)
if (task==='--split') await split(a,b)
else if (task==='--features') features(a,b)
else if (task) await review(resolve(task),a==='--cache-only')
else throw Error('请传入包含 audio 目录的测试用例路径')
