// Serial local vocal extraction, adapted from branch B. No downloads.
import fs from 'node:fs'
import {localRecordings} from './local-recordings.mjs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {separate} from '../src/separate.js'
import {analyzePitch} from '../src/pitch.js'
const script=fileURLToPath(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const peak=()=>Math.round(process.resourceUsage().maxRSS/1024)
const ffmpeg=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-threads','1','-y',...args],{maxBuffer:32*1024*1024})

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
  const voice=fs.openSync(local('voc'),'w')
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
      write(start,v) {
        fs.writeSync(voice,v)
        if (peak()>540) throw Error('分离进程峰值超过 540 MiB，停止测试')
        global.gc?.()
      }
    })
  } finally {
    for (const fd of [voice,input]) fs.closeSync(fd)
  }
  ffmpeg('-f','f32le','-ar','44100','-ac','1','-i',local('voc'),'-ar','12000','-f','f32le',local('mono'))
  console.log('分离峰值',peak(),'MiB')
}

function features(dir,hash) {
  const data=fs.readFileSync(join(dir,'mono'))
  const vocal=new Float32Array(data.buffer,data.byteOffset,data.length/4)
  const quality=[]
  const {duration,step,offset,freq}=analyzePitch(vocal,undefined,true,quality)
  const confidence=Array.from(freq,(f,i)=>f ? Math.round(quality[i]*100)/100 : 0)
  fs.writeFileSync(join(dir,'result.json'),JSON.stringify({
    hash,duration,step,offset,confidence,freq:Array.from(freq,f=>Math.round(f*100)/100)
  }))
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
    // Release the model before reading the vocal waveform.
    run('--split',file,folder)
    run('--features',folder,hash)
    fs.renameSync(join(folder,'result.json'),join(cache,hash+'.json'))
  } finally {
    fs.rmSync(folder,{recursive:true,force:true})
  }
}

export async function loadTracks(folder,limit,cacheOnly,manifest) {
  const dir=join(folder,'audio'), cache=join(root,'private','contour-f0-v1')
  fs.mkdirSync(cache,{recursive:true})
  const files=(await localRecordings(dir,manifest)).slice(0,limit)
  if (!files.length) throw Error('audio 目录中没有可用录音')
  const rows=[], skipped=[], seen=new Set(),works=new Set()
  for (const [i,{file,title,work}] of files.entries()) {
    if(works.has(work)){skipped.push({file,reason:'同名版本已合并'});continue}
    const input=join(dir,file), hash=await digest(input)
    const cached=join(cache,hash+'.json')
    if (seen.has(hash)) {skipped.push({file,reason:'文件内容重复'});continue}
    seen.add(hash)
    try {
      if (!fs.existsSync(cached)) {
        if (cacheOnly) {skipped.push({file,reason:'尚未分析'});continue}
        console.log('提取人声基频',i+1,'/',files.length)
        prepare(input,cache,hash)
      }
      const raw=JSON.parse(fs.readFileSync(cached,'utf8'))
      if (raw.hash!==hash || !raw.freq?.length || raw.freq.length!==raw.confidence?.length)
        throw Error('基频缓存不匹配')
      works.add(work)
      rows.push({file,title,work,raw})
    } catch (e) {
      console.warn(i+1,'提取失败',e.message)
      skipped.push({file,reason:'提取失败或缓存错误'})
    }
  }
  return {rows,skipped,total:files.length}
}

if (process.argv[1] && resolve(process.argv[1])===script) {
  const [task,a,b]=process.argv.slice(2)
  if (task==='--split') await split(a,b)
  else if (task==='--features') features(a,b)
}
