'use strict'
function comparisonTable(body,lines,left,right) {
  const pct=v=>(v*100).toFixed(1)+'%'
  body.replaceChildren()
  for(const axis of lines) {
    const tr=document.createElement('tr')
    const header=document.createElement('th')
    header.textContent=axis.title+' ('+axis.counts.join('/')+')'
    tr.append(header)
    const cells=axis.unknown?['证据不足','—']:[
      axis.shared.common ? axis.shared.label+' · '+left+' '+pct(axis.shared.left)+'，'+right+' '+pct(axis.shared.right) : '没有共同分布区间',
      Math.abs(axis.difference.delta)<.005?'各项占比接近':axis.difference.label+' · '+left+'比'+right+
        (axis.difference.delta>0?'高 ':'低 ')+(100*Math.abs(axis.difference.delta)).toFixed(1)+' 个百分点']
    for(const text of cells) {
      const cell=document.createElement('td')
      cell.textContent=text
      tr.append(cell)
    }
    body.append(tr)
  }
}

// A pair of saved summaries is enough for comparison. Raw files are
// requested only when the listener wants playback or local recommendations.
let quickVersion=0
field('openQuick').onclick=()=>{
  start.hidden=true
  field('status').textContent=''
  document.body.classList.add('busy')
  field('quick').hidden=false
}
field('closeQuick').onclick=()=>{
  quickVersion++
  field('leftSummary').value=field('rightSummary').value=''
  field('quickRows').replaceChildren()
  field('quickStatus').textContent=''
  field('quickTable').hidden=field('quick').hidden=true
  clearTrack()
}
async function loadSummaries() {
  const id=++quickVersion
  field('quickTable').hidden=true
  field('quickStatus').textContent=''
  const files=[field('leftSummary').files[0],field('rightSummary').files[0]]
  if (files.some(x=>!x)) return
  try {
    if (files.some(x=>x.size>64000)) throw Error('请选择合拍偏好摘要 JSON。')
    const [a,b]=await Promise.all(files.map(async file=>parseSummary(await file.text())))
    if (id!==quickVersion) return
    comparisonTable(field('quickRows'),comparePreferences(a,b),'A','B')
    field('quickTable').hidden=false
    field('quickStatus').textContent='A 组 '+a.valid+' 首 × B 组 '+b.valid+' 首。括号内为各维度的可用曲数。'+
      (JSON.stringify(a)===JSON.stringify(b)?'两份统计完全一致，请确认文件选择。':'')
  } catch (e) {
    if (id===quickVersion) field('quickStatus').textContent=e.message
  }
}
field('leftSummary').onchange=field('rightSummary').onchange=loadSummaries

let clearPreferences=()=>{}
function showPreferences(list,profile) {
  const root=field('preferenceTools')
  root.hidden=false
  const handlers=new AbortController()
  const bind=(id,type,fn)=>field(id).addEventListener(type,fn,{signal:handlers.signal})
  const stop=()=>document.dispatchEvent(new Event('hepai-stop'))
  const dispose=profilePlayback(root,list.rows,async(file,clip)=>excerptWav(await decodePreview(file),clip))
  const summary=preferenceSummary(profile)
  const votes=[]
  let pair=[],candidates=[],reading=0
  const current=()=>profile.valid[Number(field('chooseSong').value)]
  const chosen=()=>candidates[Number(field('choosePhrase').value)]
  const label=row=>row.songId?row.name:row.name.replace(/\.[^.]+$/,'')
  const put=(id,text)=>{field(id).textContent=text}
  const pct=v=>(100*v).toFixed(1)+'%'
  const sample=row=>row.choice || row.track.passages[0] || row.track.holds[0] || row.track.phrases[0] || row.track.example
  const hideComparison=()=>{
    stop()
    pair=[]
    reading++
    field('matchResult').hidden=field('blind').hidden=true
    field('pick').open=false
    for (const id of ['matchTitle','comparisonRows','matchInterpretation','matchEvidence','recommendation','blindPool',
      'blindAudio','blindResult','summaryWarning']) field(id).replaceChildren()
  }
  clearPreferences=()=>{
    handlers.abort()
    hideComparison()
    dispose()
    root.hidden=true
    field('matchPanel').open=field('editExamples').open=field('inclusion').open=field('auditPanel').open=false
    field('blindWhy').value=''
    field('collect').checked=false
    field('saveVotes').hidden=field('auditVote').hidden=field('saveAudit').hidden=true
    field('drawExamples').disabled=false
    for(const id of ['summaryPreview','summaryText','chooseSong','choosePhrase','candidate','choiceState',
        'includedSongs','includeState','auditStats','auditAudio'])
      field(id).replaceChildren()
    clearPreferences=()=>{}
  }
  bind('matchPanel','toggle',stop)
  bind('editExamples','toggle',stop)
  bind('pick','toggle',stop)
  bind('auditPanel','toggle',stop)

  const eligible=list.rows.filter(r=>r.track && !r.track.reason)
  for(const row of eligible) {
    const line=document.createElement('label'), tick=document.createElement('input')
    tick.type='checkbox'
    tick.value=row.index
    tick.checked=!row.omitted
    line.append(tick,document.createTextNode(label(row)))
    field('includedSongs').append(line)
  }
  bind('recalculate','click',()=>{
    const kept=new Set(Array.from(field('includedSongs').querySelectorAll(':checked'),x=>Number(x.value)))
    if (!kept.size) return put('includeState','请至少保留一首。')
    for (const row of eligible) row.omitted=!kept.has(row.index)
    clearPreferences()
    const next=listeningProfile(list.rows)
    renderProfile(field('profileSheet'),next,list.mix)
    showPreferences(list,next)
  })

  let audit=[],records=[]
  function reviewNext() {
    stop()
    const done=records.length, hit=records.filter(r=>r.result==='相似').length
    const bad=records.filter(r=>r.result==='句界错误').length
    const next=audit[done]
    field('auditVote').hidden=!next
    field('drawExamples').disabled=Boolean(next)
    field('saveAudit').hidden=!done
    put('auditStats',audit.length ? (next?'第 '+(done+1)+' / '+audit.length+' 对':'核听完成')+
      ' · 已核听 '+done+' 对，听出共同点 '+hit+' 对，句界错误 '+bad+' 对。' : '没有满足整句匹配条件的歌曲对。')
    field('auditAudio').innerHTML=next ? next.examples.map((x,i)=>
      phraseExample(x.row,listeningContext(x.row.track,x.clip),i?'B':'A',true)).join('') : ''
  }
  bind('drawExamples','click',()=>{
    audit=profile.skeletons?.length ? profile.skeletons.slice() : samplePhrasePairs(profile.valid)
    for (let i=audit.length-1;i>0;i--) {
      const j=Math.floor(Math.random()*(i+1))
      ;[audit[i],audit[j]]=[audit[j],audit[i]]
    }
    records=[]
    reviewNext()
  })
  bind('auditVote','click',e=>{
    const result=e.target.dataset.result, entry=audit[records.length]
    if (!result || !entry) return
    records.push({result,mode:entry.examples[0].clip.anchors?'skeleton':'exact',phrases:entry.examples.map(({row,clip})=>({name:row.name,start:clip.start,end:clip.end,anchors:clip.anchors}))})
    reviewNext()
  })
  bind('saveAudit','click',()=>downloadJson('合拍-乐句核听',records))

  const preview=()=>{
    stop()
    const clip=chosen()
    field('candidate').innerHTML=clip ? phraseExample(current(),clip,'试听乐句') : '未找到适合回听的完整乐句。'
    field('pinPhrase').disabled=!clip
    field('anotherPhrase').disabled=candidates.length<2
    put('choiceState',current().choice?'已选 '+stamp(current().choice.start)+' 开始的乐句。':'')
  }
  const chooseSong=()=>{
    const t=current().track
    const map=new Map()
    const passages=t.passages.flatMap(x=>[x,...x.repeats])
    for(const clip of (passages.length ? passages : [t.example,...t.phrases,...t.holds]))
      if(clip && clip.notes.length>=2) map.set(clip.start,clip)
    candidates=Array.from(map.values()).sort((a,b)=>a.start-b.start)
    field('choosePhrase').replaceChildren()
    for(const [i,c] of candidates.entries())
      field('choosePhrase').add(new Option(stamp(c.start)+'–'+stamp(c.end)+' · '+c.notes.length+' 音'+(c.repeats?.length?' · 有重复':c.similarity?' · 另一次出现':''),i))
    const selected=candidates.indexOf(current().choice)
    if(selected>=0) field('choosePhrase').selectedIndex=selected
    preview()
  }
  for(const [i,row] of profile.valid.entries()) field('chooseSong').add(new Option(label(row),i))
  chooseSong()
  bind('chooseSong','change',chooseSong)
  bind('choosePhrase','change',preview)
  bind('anotherPhrase','click',()=>{
    field('choosePhrase').selectedIndex=(field('choosePhrase').selectedIndex+1)%candidates.length
    preview()
  })
  function pin(clip) {
    current().choice=clip
    renderProfile(field('profileSheet'),profile,list.mix)
    preview()
    put('choiceState',clip?'逐首示例已更新，保存报告时将使用这句。':'已恢复自动选择。')
  }
  bind('pinPhrase','click',()=>pin(chosen()))
  bind('autoPhrase','click',()=>pin(null))

  field('summaryPreview').textContent=JSON.stringify(summary,null,2)
  field('saveSummary').disabled=summary.valid<3
  put('summaryText','选入 '+summary.selected+' 首，计入 '+summary.valid+' 首，和声可用 '+summary.axes.motion.count+
    ' 首。摘要只有版本、数量和统计分布，不含名字、路径、音频、时间点或乐谱。'+
    (summary.valid<3?'样本不足 3 首，请补充歌曲。':''))
  bind('saveSummary','click',()=>downloadJson('合拍-偏好摘要',summary))
  bind('comparisonMode','change',hideComparison)
  bind('readSummary','click',()=>field('summaryFile').click())
  bind('summaryFile','change',async()=>{
    const input=field('summaryFile').files[0]
    field('summaryFile').value=''
    if(!input) return
    hideComparison()
    const id=reading
    try {
      if(input.size>64000) throw Error('文件过大，请选择偏好摘要 JSON。')
      const text=await input.text()
      if (id!==reading) return
      compare(parseSummary(text))
    } catch(e) {if(id===reading) put('summaryWarning',e.message)}
  })
  let ranked=[]
  function compare(other) {
    const friend=field('comparisonMode').value==='friend'
    const right=friend?'朋友':'对照'
    const lines=comparePreferences(summary,other)
    field('matchResult').hidden=false
    put('matchTitle','我的 '+summary.valid+' 首 × '+right+'的 '+other.valid+' 首')
    comparisonTable(field('comparisonRows'),lines,'我',right)
    for(const axis of lines) {
      if (['melody','rhythm','motion'].includes(axis.id) && axis.shared?.common>0) {
        const example=preferenceExample(profile,axis)
        if (example) {
          const panel=document.createElement('details'), title=document.createElement('summary')
          title.textContent='本机例句 · '+axis.shared.label+' · '+label(example.row)
          panel.append(title)
          panel.insertAdjacentHTML('beforeend',phraseExample(example.row,example.clip,'试听'))
          field('matchEvidence').append(panel)
        }
      }
    }
    put('matchInterpretation',friend?'两列分别展示两边共同占比最高、差距最大的项目。相似度只反映这些可测特征。':
      '请用风格相近、听过但感觉一般的歌曲作对照。若常听组在某项占比更高，可以优先核听这个差异。')
    ranked=friend ? recommendTracks(profile,other) : []
    field('recommendations').hidden=!ranked.length
    if(!ranked.length) return
    const top=ranked[0]
    const title=document.createElement('p')
    const axis=top.parts.slice().sort((a,b)=>a.error-b.error)[0]
    const feature=preferenceAxes[axis.id]
    const values=feature.get(top.row.track)
    const target=other.axes[axis.id].distribution
    const common=values.map((x,i)=>Math.min(x,target[i]))
    const i=common.indexOf(Math.max(...common))
    title.textContent=label(top.row)+' · '+feature.title+'分布最接近。'+feature.labels[i]+
      '在这首中占 '+pct(values[i])+'，朋友歌单平均为 '+pct(target[i])+'。'
    field('recommendation').append(title)
    field('recommendation').insertAdjacentHTML('beforeend',phraseExample(top.row,sample(top.row),'试听本机例句'))
    for(const row of profile.valid) {
      if(!ranked.some(x=>x.row===row)) continue
      const labelEl=document.createElement('label'),check=document.createElement('input')
      check.type='checkbox'
      check.value=row.index
      labelEl.append(check,document.createTextNode(label(row)))
      field('blindPool').append(labelEl)
    }
  }
  bind('drawPair','click',()=>{
    const checked=Array.from(field('blindPool').querySelectorAll(':checked'),c=>Number(c.value))
    const pool=ranked.filter(x=>checked.includes(x.row.index))
    if (pool.length<2) {
      put('blindResult','请至少勾选两首同风格候选歌。')
      return
    }
    stop()
    field('pick').open=false
    const control=pool[1+Math.floor(Math.random()*(pool.length-1))]
    pair=[{row:pool[0].row,recommended:true},{row:control.row,recommended:false}]
    if (Math.random()<.5) pair.reverse()
    field('blind').hidden=false
    field('collect').checked=false
    field('blindWhy').value=''
    put('blindResult','')
    field('blindAudio').innerHTML=pair.map((x,i)=>phraseExample(x.row,sample(x.row),i?'B':'A')).join('')
  })
  bind('votes','click',e=>{
    const choice=e.target.dataset.vote
    if(choice===undefined || pair.length!==2) return
    stop()
    const selected=pair[Number(choice)]
    votes.push({a:pair[0].row.name,b:pair[1].row.name,recommended:pair.findIndex(x=>x.recommended)===0?'A':'B',
      choice:['A','B','无明显偏好'][Number(choice)],reason:field('blindWhy').value,
      collect:Boolean(selected && field('collect').checked)})
    put('blindResult',pair.map((x,i)=>(i?'B':'A')+' · '+label(x.row)+(x.recommended?'（匹配推荐）':'（随机对照）')).join('　')+
      '。本次'+(!selected?'无明显偏好。':selected.recommended?'选择了匹配推荐。':'选择了随机对照。'))
    field('blind').hidden=true
    field('saveVotes').hidden=false
    pair=[]
  })
  bind('saveVotes','click',()=>downloadJson('合拍-盲听记录',votes))
}
