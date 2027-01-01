'use strict'
function downloadJson(name,data) {
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  link.download=name+'.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
function songLabel(song) {
  return [song.title || '未知曲目',song.artist,song.version].filter(Boolean).join(' · ')
}
let mapping
function closeMapping() {
  const back=mapping?.back
  mapping=null
  field('mapping').hidden=true
  field('mappingRows').replaceChildren()
  field('listAudio').value=''
  if (back) {
    field('batch').hidden=false
    return
  }
  start.hidden=false
  document.body.classList.remove('busy')
}
field('chooseList').onclick=()=>field('listFile').click()
field('closeList').onclick=closeMapping
field('listFile').onchange=async ()=>{
  const input=field('listFile').files[0]
  if (!input) return
  field('listFile').value=''
  const current=token
  try {
    if (input.size>10e6) throw Error('请导入 10 MB 内的歌单清单。')
    const text=await input.text()
    if (current!==token || start.hidden) return
    const manifest=parsePlaylist(text)
    mapping={manifest,files:[],pairs:fileCandidates(manifest.rows,[]),page:0}
    field('confirmed').checked=field('unbound').checked=false
    start.hidden=true
    document.body.classList.add('busy')
    field('mapping').hidden=false
    field('status').textContent=''
    renderMapping()
  } catch(e) {field('status').textContent=e.message}
}
field('bindFiles').onclick=()=>field('listAudio').click()
field('listAudio').onchange=()=>{
  const files=Array.from(field('listAudio').files)
  if (!files.length) return
  mapping.files=files
  mapping.pairs=fileCandidates(mapping.manifest.rows,files)
  mapping.page=0
  field('confirmed').checked=field('unbound').checked=false
  renderMapping()
}
function renderMapping() {
  const {manifest,files,pairs}=mapping
  const selected=pairs.filter(p=>p.file>=0).length
  const mismatch=manifest.expected && manifest.expected!==pairs.length
  field('mappingStats').textContent=(manifest.name || '歌单')+' · '+pairs.length+' 项 · 已选 '+selected+
    ' 项 · 待配对 '+(pairs.length-selected)+' 项'+(mismatch?'。来源标注 '+manifest.expected+' 项，请检查缺页或重复。':
    manifest.expected?'':'。来源未标注总数。')
  field('analyzeList').disabled=!selected || !field('confirmed').checked
  const visible=manifest.rows.map((s,i)=>i).filter(i=>!field('unbound').checked || pairs[i].file===-1)
  const pages=Math.max(1,Math.ceil(visible.length/20))
  mapping.page=Math.min(mapping.page,pages-1)
  const page=mapping.page
  field('listPrev').disabled=page===0
  field('listNext').disabled=page===pages-1
  field('listPage').textContent=(page+1)+' / '+pages
  const part=document.createDocumentFragment()
  for (const i of visible.slice(page*20,page*20+20)) {
    const song=manifest.rows[i], pair=pairs[i]
    const line=document.createElement('label')
    const text=document.createElement('span'), meta=document.createElement('small')
    const position=(mapping.indices?.[i] ?? i)+1
    text.textContent=position+'. '+songLabel(song)
    meta.textContent=[song.album,song.id && 'ID '+song.id,song.status].filter(Boolean).join(' · ')
    text.append(meta)
    const box=document.createElement('select')
    box.setAttribute('aria-label','第 '+position+' 项音频')
    box.add(new Option(pair.ambiguous?'多个候选，请指定版本':'缺少音频 / 暂不配对',-1))
    for (const [k,file] of files.entries()) box.add(new Option(file.name,k))
    box.value=String(pair.file)
    box.onchange=()=>{
      pair.file=Number(box.value)
      field('confirmed').checked=false
      renderMapping()
    }
    line.append(text,box)
    part.append(line)
  }
  field('mappingRows').replaceChildren(part)
}
field('listPrev').onclick=()=>{mapping.page--;renderMapping()}
field('listNext').onclick=()=>{mapping.page++;renderMapping()}
field('unbound').onchange=()=>{mapping.page=0;renderMapping()}
field('confirmed').onchange=renderMapping
field('saveList').onclick=()=>downloadJson('合拍-曲目清单',mapping.manifest)
field('analyzeList').onclick=()=>{
  if (!field('confirmed').checked) return
  if (mapping.back) {
    const {back,indices,files,pairs}=mapping
    for (const [i,pair] of pairs.entries()) {
      if (pair.file<0) continue
      Object.assign(back.rows[indices[i]],{file:files[pair.file],skipped:'',error:'',source:'local',saved:null})
    }
    closeMapping()
    processPlaylist(back)
    return
  }
  const {files,pairs,manifest}=mapping
  const rows=manifest.rows.map((song,index)=>{
    const file=files[pairs[index].file]
    return {index,name:songLabel(song),file,songId:song.id,
      skipped:file?'':pairs[index].ambiguous?'版本待确认':'缺少音频'}
  })
  closeMapping()
  startPlaylist(rows,manifest)
}
function showListOutcome(list) {
  showCloudOutcome(list)
  const m=playlistMetrics(list.manifest,list.rows)
  const fraction=n=>n+'/'+m.total+'（'+(100*n/m.total).toFixed(1)+'%）'
  field('listMetrics').textContent='歌名与 ID 齐全 '+fraction(m.identified)+'　音频可用 '+fraction(m.readable)+
    '　旋律分析覆盖 '+fraction(m.usable)+'。'+(list.manifest.expected?'':'总数未知，按导入项数计算。')+'同名版本合并，所有算法共用 '+list.rows.filter(r=>r.track&&!r.omitted).length+' 首作品。'
  field('listOutcome').hidden=false
}
field('saveOutcome').onclick=()=>{
  const {rows,manifest}=playlist
  const results=manifest.rows.map((song,i)=>{
    const row=rows[i]
    return {...song,...(playlist.cloud?{audioSource:row.duplicate?'duplicate':row.saved || (row.source==='local' && row.file?'local':'missing')}:{}),
      analysis:row.error || row.skipped || row.track.reason || '已完成'}
  })
  downloadJson('合拍-分析覆盖',{...manifest,metrics:playlistMetrics(manifest,rows),rows:results})
}
