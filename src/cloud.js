'use strict'
// This entry point is enabled by the loopback server only. The standalone
// file retains its original network policy and never probes local ports.
async function cloudRequest(action,payload,signal) {
  let res
  try {
    res=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload),signal,credentials:'omit'})
  } catch(e) {
    if (signal?.aborted) throw e
    throw Error('无法连接本机服务，请检查启动窗口是否仍在运行。')
  }
  if (!res.ok) {
    const data=await res.json().catch(()=>({}))
    throw Object.assign(Error(data.error || '本机服务请求失败。'),{unavailable:res.status===422})
  }
  return res
}
function releaseCloud(job) {
  cloudRequest('release',{job}).catch(()=>{})
}
async function cloudFile(list,row) {
  const read=cacheOnly=>cloudRequest('audio',{job:list.cloud.job,index:row.index,cacheOnly},list.controller.signal)
  const res=await read(false)
  row.saved=res.headers.get('X-Hepai-Source')
  // Drop the full recording after analysis. Previews read it back from disk.
  let first=res
  return {name:row.songId,size:Number(res.headers.get('Content-Length')),async arrayBuffer(){
    const current=first || await read(true)
    first=null
    return current.arrayBuffer()
  }}
}
function showCloudOutcome(list) {
  const summary=field('cloudSummary'), supplement=field('supplement')
  summary.hidden=supplement.hidden=!list.cloud
  if (!list.cloud) return
  const count=fn=>list.rows.filter(fn).length
  const missing=count(r=>!r.track && !r.duplicate)
  const total=list.manifest.expected
  summary.textContent=(list.manifest.name || '网易云歌单')+' · '+list.rows.length+' 项'+
    (total && total!==list.rows.length?'（平台标注 '+total+' 项，清单可能不完整）':'')+
    '。新下载 '+count(r=>r.saved==='download')+' 项，读取缓存 '+count(r=>r.saved==='cache')+
    ' 项，合并 '+count(r=>r.folded)+' 项，待补充或重试 '+missing+' 项。'+
    (list.rows.some(r=>r.saved)?'音频保存在 private/netease/audio。':'')+
    (!list.rows.some(r=>r.track)?'暂无可分析的完整音频。请补选本地文件，确认配对后会自动生成报告。':
      missing?'展开「曲目处理记录」可查看原因。':'')
  supplement.hidden=!missing
}
field('supplement').onclick=()=>{
  if (!playlist?.cloud) return
  const indices=playlist.rows.filter(r=>!r.track && !r.duplicate).map(r=>r.index)
  const rows=indices.map(i=>playlist.manifest.rows[i])
  const manifest={name:'补充本地音频 · '+playlist.manifest.name,expected:rows.length,rows}
  stopPreview()
  mapping={back:playlist,indices,manifest,files:[],pairs:fileCandidates(rows,[]),page:0}
  field('confirmed').checked=field('unbound').checked=false
  field('batch').hidden=true
  field('mapping').hidden=false
  renderMapping()
}

function setupStorage() {
  const dialog=field('cleanDialog'),state=field('storageState'),confirm=field('confirmClean')
  const cancel=field('cancelClean'),warning=field('cleanWarning')
  const size=n=>n<1024? n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(1)+' MiB'
  let plan=null,reading
  field('storage').hidden=false
  dialog.oncancel=e=>{if (cancel.disabled) e.preventDefault()}
  cancel.onclick=()=>dialog.close()
  dialog.onclose=()=>{
    reading?.abort()
    plan=null
    field('cleanFiles').replaceChildren()
  }
  async function inspect(kind) {
    const music=kind==='audio'
    field('cleanTitle').textContent=music?'删除所有下载过的音乐':'删除所有生成的报告'
    field('cleanScope').textContent=music?
      '只删除 private/netease/audio 内有合拍下载记录的音频。手动放入的文件会保留。':
      '只检查项目 private 和用户 Downloads 目录下的合拍 HTML 听歌报告，包括带试听版。其他目录、改名的文件和 JSON 清单会保留。'
    field('cleanTotal').textContent='正在核对文件…'
    warning.textContent=''
    cancel.disabled=false
    cancel.textContent='取消'
    confirm.hidden=true
    reading=new AbortController()
    const {signal}=reading
    dialog.showModal()
    try {
      const res=await cloudRequest('storage/preview',{kind},signal)
      const {files,token,unreadable}=await res.json()
      if (signal.aborted) return
      field('cleanTotal').textContent=files.length?
        '共 '+files.length+' 个文件 · '+size(files.reduce((n,f)=>n+f.size,0)):'没有找到可删除的文件。'
      const rows=document.createDocumentFragment()
      for (const file of files) {
        const line=document.createElement('li'),meta=document.createElement('small')
        line.textContent=file.name
        meta.textContent=file.label+' · '+size(file.size)
        line.append(meta)
        rows.append(line)
      }
      field('cleanFiles').replaceChildren(rows)
      warning.textContent=(unreadable.length?'无法读取 '+unreadable.join('、')+'。':'')+
        (files.length?'将永久删除上面列出的文件，不经过回收站。':'')
      if (!files.length) {cancel.textContent='关闭';return}
      plan={kind,token}
      confirm.hidden=false
      confirm.disabled=false
      confirm.textContent='确认删除 '+files.length+' 个文件'
    } catch(e) {
      if (!signal.aborted) field('cleanTotal').textContent=e.message
    }
  }
  field('clearMusic').onclick=()=>inspect('audio')
  field('clearReports').onclick=()=>inspect('reports')
  confirm.onclick=async()=>{
    if (!plan || confirm.disabled) return
    confirm.disabled=cancel.disabled=true
    confirm.textContent='正在删除…'
    try {
      const res=await cloudRequest('storage/remove',plan)
      const {deleted,skipped}=await res.json()
      state.textContent='已删除 '+deleted+' 个'+(plan.kind==='audio'?'音乐文件':'报告文件')+'。'+
        (skipped.length?'以下文件已变化或无法删除，已跳过 '+skipped.join('、'):'')
      dialog.close()
    } catch(e) {
      warning.textContent=e.message
      confirm.hidden=true
      cancel.textContent='关闭'
    } finally {cancel.disabled=false}
  }
}

if (location.hostname==='127.0.0.1' && document.querySelector('meta[name="hepai-local"]')) {
  setupStorage()
  window.addEventListener('pagehide',event=>{
    if(!event.persisted && playlist?.cloud)fetch('/api/release',{method:'POST',keepalive:true,
      headers:{'Content-Type':'application/json'},credentials:'omit',
      body:JSON.stringify({job:playlist.cloud.job})}).catch(()=>{})
  })
  start.before(field('cloud'))
  field('cloudMode').textContent='本机服务已连接'
  field('cloudHelp').hidden=true
  field('cloudControls').hidden=false
  let pending
  const state=field('cloudState'), run=field('cloudRun'), cancel=field('cloudCancel')
  const input=field('cloudInput'), allow=field('cloudAllow')
  const toggle=busy=>{
    for (const id of ['cloudInput','cloudRun','cloudAllow','choose','chooseMany','chooseList','openQuick','modes','clearMusic','clearReports'])
      field(id).disabled=busy
    cancel.hidden=!busy
    start.inert=busy
    run.textContent=busy?'正在解析…':allow.checked?'下载并分析':'导入并分析'
  }
  allow.onchange=()=>toggle(false)
  cancel.onclick=()=>pending?.abort()
  field('cloudForm').onsubmit=async event=>{
    event.preventDefault()
    if (pending || start.hidden) return
    pending=new AbortController()
    const {signal}=pending
    toggle(true)
    state.textContent='正在读取公开曲目清单…'
    try {
      const response=await cloudRequest('playlist',{input:input.value.trim(),originals:allow.checked},signal)
      const cloud=await response.json()
      const {manifest,sources}=cloud
      if (signal.aborted || start.hidden) {releaseCloud(cloud.job);return}
      const skipped={missing:'缺少有效歌曲 ID',local:'本地暂无音频，可补选文件',
        restricted:'平台限制或授权信息不足，可补选本地文件'}
      const rows=manifest.rows.map((song,index)=>({index,songId:song.id,name:songLabel(song),
        source:sources[index],skipped:skipped[sources[index]] || ''}))
      state.textContent=''
      allow.checked=false
      startPlaylist(rows,manifest,{job:cloud.job})
    } catch(e) {
      state.textContent=signal.aborted?'已取消读取歌单。':e.message
    } finally {
      pending=null
      toggle(false)
    }
  }
}
