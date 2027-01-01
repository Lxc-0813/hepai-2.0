// Developer benchmark. Use the same packed offline workers as the playlist UI.
// Only cache local measurements, never audio. The content key deduplicates copies.
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises'
import {localRecordings,distinctRecordings} from './local-recordings.mjs'
import {join,resolve} from 'node:path'

const {chromium}=createRequire(import.meta.url)('playwright')
const source=resolve(process.argv[2] || 'private/netease/audio')
const jobs=Number(process.argv[3] || 1)
if (!Number.isInteger(jobs)||jobs<1||jobs>8) throw Error('并行数应为 1 到 8')
const dest=resolve('private/phrase-features')
await mkdir(dest,{recursive:true})
const files=distinctRecordings(await localRecordings(source,process.argv[5])).map(r=>r.file)
if (!files.length) throw Error('没有可用的本机音频')
const browser=await chromium.launch({channel:process.argv[4]||'chrome',headless:true})
const started=Date.now(), seen=new Set()
let next=0, done=0, failed=0
async function run(){
  const page=await browser.newPage()
  await page.route(/^https?:/,route=>route.abort())
  await page.goto(new URL('../dist/合拍2.0.html',import.meta.url).href)
  await page.evaluate(()=>{
    const el=document.createElement('input')
    el.type='file'
    el.id='benchmark'
    document.body.append(el)
  })
  while(next<files.length){
    const i=next++, path=join(source,files[i])
    try {
      const key=createHash('sha256').update(await readFile(path)).digest('hex')
      if(seen.has(key)) continue
      seen.add(key)
      const out=join(dest,key+'.json')
      const cached=await readFile(out,'utf8').catch(()=>null)
      if(cached && JSON.parse(cached).version===1){done++;continue}
      await page.setInputFiles('#benchmark',path)
      const features=await page.evaluate(async()=>{
        const file=document.querySelector('#benchmark').files[0]
        const input=await decodeChannels(await file.arrayBuffer(),true)
        const controller=new AbortController()
        const data=await batchStep(input,true,null,controller.signal,()=>{})
        const channels=await decodeChannels(data.vocals,false)
        const {result,events}=await new Promise((resolve,reject)=>{
          const job=audioWorker()
          job.onmessage=({data})=>{
            if(data.progress!==undefined)return
            job.terminate()
            if(data.error)reject(Error(data.error))
            else resolve(data)
          }
          job.onerror=e=>{job.terminate();reject(Error(e.message))}
          job.postMessage({channels,pulses:data.pulses,band:data.band},channels.map(c=>c.buffer))
        })
        const {duration,coverage,rhythm,band,step,offset,freq}=result
        return JSON.stringify({version:1,duration,coverage,rhythm,band,events,step,offset,
          freq:Array.from(freq),pulses:data.pulses})
      })
      await writeFile(out+'.tmp',features)
      await rename(out+'.tmp',out)
      console.log(++done+'/'+files.length,Math.round((Date.now()-started)/1000)+'s')
    } catch(e) {
      console.error('第 '+(i+1)+' 个文件失败',e.message.slice(0,150))
      failed++
    }
  }
}
try{await Promise.all(Array.from({length:jobs},run))}
finally{await browser.close()}
console.log({total:files.length,unique:seen.size,done,failed})
if(failed)process.exitCode=1
