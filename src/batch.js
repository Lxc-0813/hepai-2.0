'use strict'
let playlist
function batchStep(channels,mix,pulses,signal,update,band,contour=false) {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted()
    const job = audioWorker()
    const close = () => {
      signal.removeEventListener('abort',stop)
      job.terminate()
    }
    const stop = () => {close(); reject(signal.reason)}
    const fail = () => {close(); reject(Error(mix ? '人声分离失败' : '旋律分析失败'))}
    signal.addEventListener('abort',stop,{once:true})
    job.onerror = fail
    job.onmessage = ({data})=>{
      if (data.error) return fail()
      if (data.progress !== undefined) return update(data.progress)
      close()
      resolve(data)
    }
    try {
      job.postMessage({channels,assets:mix ? window.models : null,pulses,band,contour,summaryOnly:true},
        channels.map(c=>c.buffer))
    } catch {fail()}
  })
}

async function analyzeFile(row,list,update) {
  const {mix,controller:{signal}} = list
  if (list.cloud && !row.file) {
    const prior=list.rows.find(r=>r.track && r.songId===row.songId)
    if (prior) {
      row.skipped='与第 '+(prior.index+1)+' 首歌曲 ID 相同'
      row.duplicate=prior
      return
    }
    update(row.source==='cache'?'正在读取缓存':'正在获取授权音频',0)
    try {row.file=await cloudFile(list,row)}
    catch(e) {
      if (e.unavailable) {row.skipped=e.message;return}
      throw e
    }
    signal.throwIfAborted()
  }
  if (row.file.size > 80e6) throw Error('文件超过 80 MB')
  update('正在解码',0)
  const bytes = await row.file.arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
  signal.throwIfAborted()
  const key = Array.from(hash).join('.')
  const prior = list.rows.find(r=>r.track && (r.key===key || row.songId && r.songId===row.songId))
  if (prior) {
    row.skipped = '与第 '+(prior.index+1)+(prior.key===key?' 首文件内容相同':' 首歌曲 ID 相同')
    row.duplicate = prior
    return
  }
  row.key = key
  const tooShort=actual=>{
    if (!list.cloud || row.source==='local') return false
    const seconds=Number(list.manifest.rows[row.index].duration)/1000
    if (!(seconds>0 && actual+Math.max(3,seconds*.03)<seconds)) return false
    row.skipped='短于歌单标注时长，疑似片段，请补选完整录音'
    return true
  }
  row.measured=false
  if(list.cloud) {
    if(row.source==='local') {
      update('正在交给本机服务处理',.02)
      await submitSupplement(list,row)
    }
    if(mix) {
      const {features}=await analysisRequest(list,'cache',{index:row.index})
      if(features) {
        if(tooShort(features.duration))return
        row.track=profileTrack(features)
        row.measured=true
        return
      }
    }
  }
  let channels
  try { channels = await decodeChannels(bytes,mix) }
  catch (e) {throw Error(e instanceof RangeError ? e.message : '音频无法解码')}
  if(tooShort(channels[0].length/(mix?44100:12000)))return
  signal.throwIfAborted()
  let pulses,band
  if (mix) {
    update('正在分离人声',.05)
    const separated = await batchStep(channels,true,null,signal,v=>update('正在分离人声',.05+v*.75))
    signal.throwIfAborted()
    pulses = separated.pulses
    band = separated.band
    channels = await decodeChannels(separated.vocals,false)
  }
  const base = mix ? .8 : .05
  update('正在提取旋律',base)
  const result = await batchStep(channels,false,pulses,signal,v=>update('正在提取旋律',base+v*(1-base)),band,Boolean(list.cloud))
  if(list.cloud){
    const lines=result.track.lines.map(l=>[l.notes[0].start,l.notes.at(-1).end])
    await analysisRequest(list,'measure',{index:row.index,raw:result.raw,lines})
    row.measured=true
  }
  row.track = result.track
  row.voices = result.voices
}

async function processPlaylist(list) {
  clearPreferences()
  const {signal} = list.controller
  resetAnalysis(list)
  // Prefer cached or explicitly paired recordings. A failed version cannot
  // prevent the next available version from representing the work.
  const pending = []
  for(const group of list.works.values()){
    const rank=r=>r.index===list.preferred.get(r.work)?0:r.file||r.source==='cache'?1:2
    pending.push(...group.filter(r=>!r.track && !r.skipped).sort((a,b)=>rank(a)-rank(b)))
  }
  const progress = field('batchProgress')
  progress.value=0
  field('batchStatus').hidden = progress.hidden = false
  field('listOutcome').hidden = true
  field('saveActions').hidden = field('retryBatch').hidden = field('profileSheet').hidden = true
  field('leaveBatch').textContent = list.cloud?'取消任务':'取消分析'
  for (const [i,row] of pending.entries()) {
    row.error = ''
    try {
      const prior=list.works.get(row.work).find(other=>other.track)
      if(prior){
        row.duplicate=prior
        row.folded=true
        row.skipped='同名版本已合并，保留第 '+(prior.index+1)+' 首'
      } else await analyzeFile(row,list,(stage,fraction)=>{
        if (signal.aborted) return
        field('batchStatus').textContent = (i+1)+' / '+pending.length+'　'+stage+' · '+row.name
        progress.value = (i+fraction)/pending.length
      })
    } catch (e) {
      if (signal.aborted) return
      row.error = e.message
    }
    if (signal.aborted) return
    const li = field('queue').children[row.index]
    li.textContent = row.name+'　'+(row.error || row.skipped || row.track.reason || '已完成')
    if (i+1<pending.length) {
      const queue = field('queue')
      queue.scrollTop = queue.children[pending[i+1].index].offsetTop - queue.offsetTop
    }
  }
  const result = listeningProfile(list.rows,phraseContext,discoverPatterns)
  if (list.manifest) showListOutcome(list)
  field('queueBox').open = !result.valid.length
  field('batchStatus').hidden = progress.hidden = true
  field('leaveBatch').textContent = '重新选择'
  field('retryBatch').hidden = !list.rows.some(r=>r.error)
  field('saveActions').hidden = !result.valid.length && !(list.cloud && list.rows.some(r=>r.track))
  field('profileSheet').hidden = Boolean(list.cloud && !list.rows.some(r=>r.track))
  if (field('profileSheet').hidden) {
    field('profileSheet').replaceChildren()
    analysisEmpty(list)
    return
  }
  renderProfile(field('profileSheet'),result,list.mix)
  if (result.valid.length) showPreferences(list,result)
  beginAnalysis(list,result)
}

function loadPlaylist(files) {
  const rows = Array.from(files,(file,index)=>({index,name:file.name,file}))
  startPlaylist(rows)
}
function startPlaylist(rows,manifest,cloud=null) {
  if (!rows.length) return
  clearTrack()
  const mix = document.querySelector('[name=mode]:checked').value==='mix'
  if (mix && !window.models) return fail('请使用带人声分离模型的离线版。')
  playlist = {rows,mix,manifest,cloud,controller:new AbortController(),works:groupWorks(rows,manifest),preferred:new Map()}
  document.body.classList.add('busy')
  start.hidden = true
  field('batch').hidden = false
  field('queueBox').open = true
  field('queue').replaceChildren(...rows.map(row=>{
    const li = document.createElement('li')
    li.textContent = row.name+'　'+(row.skipped || '等待分析')
    return li
  }))
  processPlaylist(playlist)
}
field('leaveBatch').onclick = ()=>{
  playlist.controller.abort()
  resetAnalysis(playlist)
  if (playlist.cloud) releaseCloud(playlist.cloud.job)
  clearPreferences()
  stopPreview()
  stopPreview = ()=>{}
  playlist = null
  field('profileSheet').replaceChildren()
  field('queue').replaceChildren()
  field('batch').hidden = true
  clearTrack()
}
field('retryBatch').onclick = ()=>{stopPreview();processPlaylist(playlist)}
field('chooseMany').onclick = ()=>field('many').click()
field('many').onchange = ()=>{
  loadPlaylist(field('many').files)
  field('many').value = ''
}
for (const id of ['saveReport','saveClips']) {
  field(id).onclick = async ()=>{
    const current = playlist
    const actions = [field('saveClips'),field('saveReport'),field('retryBatch'),field('supplement'),field('recalculate'),
      ...field('versions').querySelectorAll('select')]
    for (const action of actions) action.disabled = true
    field('batchStatus').hidden = false
    try {
      await exportProfile(id==='saveClips',current)
    } catch (e) {
      if (playlist===current) field('batchStatus').textContent = '报告保存失败，请检查原文件是否仍可用，或选择不含试听的版本。'
    } finally {
      for (const action of actions) action.disabled = false
    }
  }
}
