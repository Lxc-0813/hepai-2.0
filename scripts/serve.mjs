import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {readFile,readdir,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {resolvePlaylist,Unavailable} from './netease/source.mjs'
import {createLibrary,validId} from './netease/library.mjs'
import {PlaylistError} from './playlist.mjs'
import {playlistAnalysis} from './playlist-analysis.mjs'
import {createStorage} from './storage.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const packed=join(root,'dist','合拍2.0.html')
const host='127.0.0.1'
const json=(res,status,data)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(data))
}
async function bodyOf(req,limit=8192) {
  const parts=[]
  let size=0
  for await (const part of req) {
    size+=part.length
    if (size>limit) throw Error()
    parts.push(part)
  }
  const body=JSON.parse(Buffer.concat(parts).toString())
  if (!body || typeof body!=='object') throw Error()
  return body
}
async function within(signal,fn) {
  signal.throwIfAborted()
  let stop
  const cancelled=new Promise((_,reject)=>{
    stop=()=>reject(signal.reason)
    signal.addEventListener('abort',stop,{once:true})
  })
  try {return await Promise.race([fn(),cancelled])}
  finally {signal.removeEventListener('abort',stop)}
}

// Compress only the merged preview samples supplied by this loopback job.
// No path, format or codec options come from the request. No temporary audio files.
async function compressPreviews(req,signal) {
  const size=Number(req.headers['content-length'])
  if(!Number.isSafeInteger(size)||size<=0||size%2||size>22050*2*601)throw new RangeError()
  const chunks=[]
  for await(const part of req)chunks.push(part)
  const child=spawn('ffmpeg',['-v','error','-nostdin','-f','s16le','-ar','22050','-ac','1',
    '-i','pipe:0','-c:a','libopus','-b:a','48k','-application','audio','-f','ogg','pipe:1'],
    {windowsHide:true,stdio:['pipe','pipe','ignore'],signal})
  const output=[]
  child.stdout.on('data',chunk=>output.push(chunk))
  child.stdin.on('error',()=>{})
  const closed=once(child,'close')
  child.stdin.end(Buffer.concat(chunks))
  const [code]=await closed
  if(code!==0 || !output.length)throw Error('Preview compression unavailable')
  return Buffer.concat(output)
}

export async function serve({port=0,folder=join(root,'private','netease','audio'),
  reportDirs=[{dir:join(root,'private'),label:'private'},{dir:join(homedir(),'Downloads'),label:'Downloads'}],
  resolve=resolvePlaylist,download,html,launch}={}) {
  const template=html ?? await readFile(packed,'utf8')
  const page=Buffer.from(template.replace('connect-src blob:',"connect-src 'self' blob:")
    .replace('<head>','<head><meta name="hepai-local" content="1">'))
  const obtain=createLibrary(folder,download)
  const storage=createStorage(folder,reportDirs)
  const jobs=new Map()
  function release(id) {
    jobs.get(id)?.analysis.close()
    jobs.delete(id)
  }
  let origin
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    if ('http://'+req.headers.host!==origin) return json(res,403,{error:'仅限本机访问'})
    if (req.method==='GET' && req.url==='/') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':page.length})
      return res.end(page)
    }
    const supplement=req.url==='/api/analysis/supplement'
    const preview=req.url==='/api/analysis/preview'
    if (req.method!=='POST' || req.headers.origin!==origin ||
        req.headers['content-type']!==((supplement||preview)?'application/octet-stream':'application/json'))
      return json(res,403,{error:'请使用本机启动页'})
    const payload=supplement||preview?{job:req.headers['x-hepai-job'],index:Number(req.headers['x-hepai-index'])}:
      await bodyOf(req,req.url==='/api/analysis/measure'?1024*1024:
        req.url==='/api/analysis/start'?128*1024:8192).catch(()=>null)
    if (!payload) return json(res,400,{error:'请求格式有误'})
    const controller=new AbortController()
    res.on('close',()=>{if (!res.writableEnded) controller.abort()})
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(90000)])
    try {
      if (req.url==='/api/storage/preview' || req.url==='/api/storage/remove') {
        const {kind,token}=payload
        if (kind!=='audio' && kind!=='reports') return json(res,400,{error:'请选择要清理的文件类型。'})
        if (req.url==='/api/storage/preview') return json(res,200,await storage.preview(kind))
        const result=await storage.remove(kind,token)
        if (!result) return json(res,409,{error:'确认已过期，请重新核对文件。'})
        return json(res,200,result)
      }
      if (req.url==='/api/playlist') {
        if (typeof payload.input!=='string' || !payload.input.trim() || payload.input.length>2048)
          return json(res,400,{error:'请填写有效的网易云歌单链接或数字 ID。'})
        const {manifest,permitted}=await within(signal,()=>resolve(payload.input.trim(),signal))
        const names=await readdir(folder,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT') return [];throw e})
        const saved=new Set(names.filter(f=>f.isFile() && /^\d+\.(mp3|flac|m4a|wav|ogg)$/.test(f.name))
          .map(f=>f.name.split('.')[0]))
        const allow=payload.originals===true
        const sources=manifest.rows.map(({id})=>!validId(id)?'missing':
          saved.has(id)?'cache':allow && permitted.has(id)?'download':allow?'restricted':'local')
        const job=randomUUID()
        signal.throwIfAborted()
        if (jobs.size>=32) release(jobs.keys().next().value)
        jobs.set(job,{manifest,permitted,allow,analysis:playlistAnalysis(manifest,launch)})
        return json(res,200,{job,manifest,sources})
      }
      const job=jobs.get(payload.job)
      if (!job) return json(res,404,{error:'歌单已过期，请重新导入。'})
      if (req.url==='/api/release') {
        release(payload.job)
        return json(res,200,{ok:true})
      }
      const {analysis}=job
      if(preview){
        const data=await compressPreviews(req,signal)
        res.writeHead(200,{'Content-Type':'audio/ogg','Content-Length':data.length})
        return res.end(data)
      }
      if(supplement) {
        await analysis.supplement(payload.index,req)
        return json(res,200,{ok:true})
      }
      if(req.url==='/api/analysis/cache')return json(res,200,await analysis.cached(payload.index))
      if(req.url==='/api/analysis/measure')return json(res,200,analysis.measure(payload.index,payload))
      if(req.url==='/api/analysis/start')return json(res,200,analysis.start(payload.indices))
      if(req.url==='/api/analysis/poll')return json(res,200,analysis.poll(payload.id,payload.since))
      if(req.url==='/api/analysis/cancel'){analysis.cancel(payload.id);return json(res,200,{ok:true})}
      if (req.url!=='/api/audio' || !Number.isSafeInteger(payload.index) || payload.index<0 ||
          payload.index>=job.manifest.rows.length) return json(res,400,{error:'曲目位置无效'})
      const {bytes,source,ext}=await within(signal,()=>obtain(job,payload.index,signal,payload.cacheOnly===true))
      if(payload.cacheOnly!==true)analysis.remember(payload.index,join(folder,job.manifest.rows[payload.index].id+'.'+ext),bytes)
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'X-Hepai-Source':source})
      res.end(bytes)
    } catch(e) {
      if (res.destroyed || res.writableEnded) return
      if (req.url.startsWith('/api/analysis/'))return json(res,400,{error:'本机分析任务已失效或音频数据不完整，请重试。'})
      if (req.url.startsWith('/api/storage/')) return json(res,500,{error:'无法清理文件，请检查目录权限后重试。'})
      if (e instanceof PlaylistError) return json(res,422,{error:e.message})
      if (e instanceof Unavailable) return json(res,422,{error:e.message})
      const message=signal.aborted || e.name==='TimeoutError'?'请求超时，请重试。':req.url==='/api/playlist'?
        '歌单读取失败，暂时无法取得网易云清单，请检查网络后重试。':'音频获取或保存失败，请重试或补选本地文件。'
      json(res,502,{error:message})
    }
  })
  server.on('close',()=>{for(const id of jobs.keys())release(id)})
  server.listen(port,host)
  await once(server,'listening')
  origin='http://'+host+':'+server.address().port
  return {server,origin}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const built=await stat(packed).catch(()=>null)
  const sources=['index.html','scripts/pack.mjs',...(await readdir(join(root,'src'))).map(f=>'src/'+f)]
  const timestamps=await Promise.all(sources.map(f=>stat(join(root,f))))
  if (!built || timestamps.some(s=>s.mtimeMs>built.mtimeMs)) await import('./pack.mjs')
  const {origin}=await serve({port:Number(process.env.HEPAI_PORT||0)})
  console.log('合拍已启动，请保留此窗口。按 Ctrl+C 关闭服务。')
  console.log(origin)
  if (process.platform==='win32' && process.argv.includes('--open')) {
    spawn('rundll32.exe',['url.dll,FileProtocolHandler',origin],{windowsHide:true,stdio:'ignore'})
      .on('error',()=>console.log('请复制上方链接，用浏览器打开。')).unref()
  }
}
