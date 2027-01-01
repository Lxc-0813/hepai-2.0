'use strict'

// The same presentation runs on the local service and in a saved HTML report.
function renderAnalysisPart(root,part,state,names,mode='live',selection={}) {
  const el=(tag,cls,text)=>{
    const node=document.createElement(tag)
    if(cls)node.className=cls
    if(text!==undefined)node.textContent=text
    return node
  }
  const button=(label,fn)=>{
    const b=el('button','',label)
    b.type='button'
    b.onclick=fn
    return b
  }
  const stop=()=>document.dispatchEvent(new Event('hepai-stop'))
  const time=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0')+'.'+Math.floor(t*10%10)
  const palette=['#147255','#ce532f','#6456a9','#2675ab','#a66b0e','#902a61']
  const data=state.result
  const titles={C:'All-In-One · 高潮筛选与歌曲结构',D:'动态时间规整 · 连续旋律匹配',F:'MERT · 音乐向量匹配'}
  const heading=el('h2')
  heading.append(el('em','',part),titles[part])
  root.replaceChildren(heading)
  const note=t=>el('p','',t)
  const audible=mode!=='plain'
  if(state.error||state.warning)root.append(el('p','partWarning',state.error||state.warning))
  if(!data){
    if(state.progress)root.append(note(state.progress))
    return
  }
  const clip=(c,label)=>{
    const from=c.start,to=Math.min(c.end,from+12)
    const key='clip-'+c.row+'-'+Math.round(from*1000)+'-'+Math.round(to*1000)
    const play=audible
    const box=el('div','excerpt')
    const b=el(play?'button':'span','hear')
    if(play){
      b.type='button'
      Object.assign(b.dataset,{row:c.row,from,to,preview:key})
      b.setAttribute('aria-pressed','false')
      b.setAttribute('aria-label','试听 '+(label||names[c.row])+' '+time(from)+' 至 '+time(to))
    }
    b.append(el('span','',label||names[c.row]),el('time','',time(from)+'–'+time(to)))
    box.append(b)
    return box
  }
  const set=(clips,title,sequenceLabel='连续试听')=>{
    const block=el('div','matchSet')
    const top=el('div','matchLine')
    top.append(el('strong','',title))
    const list=clips.map(c=>clip(c))
    if(list.length>1 && list.every(item=>item.querySelector('button'))){
      const play=button(sequenceLabel)
      play.dataset.sequence=''
      play.className='hear'
      play.setAttribute('aria-pressed','false')
      top.append(play)
    }
    block.append(top,...list)
    return block
  }
  const svg=(w,h,description)=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg','svg')
    node.setAttribute('viewBox','0 0 '+w+' '+h)
    node.setAttribute('aria-label',description)
    node.setAttribute('role','img')
    return node
  }
  const draw=(parent,tag,props)=>{
    const node=document.createElementNS(parent.namespaceURI,tag)
    for(const [k,v] of Object.entries(props))node.setAttribute(k,v)
    parent.append(node)
    return node
  }
  const tabs=(labels,action)=>{
    const buttons=el('div','algoTabs')
    for(const [id,label] of Object.entries(labels)){
      const b=button(label,()=>{
        stop()
        for(const peer of buttons.children)peer.setAttribute('aria-pressed',String(peer===b))
        action(id)
      })
      b.dataset.view=id
      buttons.append(b)
    }
    return buttons
  }
  if(part==='C'){
    const songs=data.songs
    if(!songs.length)return
    const count=field=>songs.reduce((n,s)=>n+s[field].length,0)
    root.append(note(songs.length+' 首 · '+count('sections')+' 个乐段 · '+count('picks')+' 个高潮候选。结合音区、重复和配器排序。'+
      (audible?'点击色条或下方片段，试听起点后的最多 12 秒。':'选择歌曲查看各乐段的位置和入选理由。')))
    const select=el('select','trackSelect')
    select.setAttribute('aria-label','选择歌曲查看高潮筛选结果')
    for(const s of songs)select.add(new Option(names[s.row],s.row))
    if(selection.song)select.value=selection.song
    const detail=el('div','structureDetail')
    function choose(){
      const s=songs[select.selectedIndex], strip=el('div','structureStrip')
      const summary=el('div','structureList')
      const more=el('details','moreParts')
      more.append(el('summary','','全部 '+s.sections.length+' 个乐段'))
      s.sections.forEach((seg,i)=>{
        const span=seg.end-seg.start, name=seg.label+' · '+span.toFixed(1)+' 秒'
        const hit=s.picks.indexOf(i)
        const sample=clip({...seg,row:s.row},name)
        const tag=button(span>=12?seg.label:'',()=>sample.querySelector('button')?.click())
        tag.title=name+' · '+time(seg.start)
        tag.setAttribute('aria-label',tag.title)
        tag.style.flex=String(span)
        tag.className=hit===0?'firstPick':hit>0?'otherPick':''
        tag.disabled=!sample.querySelector('button')
        strip.append(tag)
        sample.append(el('small','',seg.reject||seg.reasons.join('，')))
        more.append(sample)
      })
      s.picks.forEach((idx,i)=>{
        const seg=s.sections[idx]
        const item=clip({...seg,row:s.row},(i?'高潮候选 '+(i+1):'首选高潮')+' · '+seg.label)
        item.append(el('small','',seg.reasons.join('，')))
        summary.append(item)
      })
      if(!s.picks.length)summary.append(note('这首歌没有可靠的高潮候选，可按乐段回听。'))
      detail.replaceChildren(strip,summary,more)
    }
    select.onchange=()=>{stop();choose()}
    root.append(select,detail)
    choose()
  }
  if(part==='D'){
    const coverage=data.coverage
    const hits=coverage.filter(s=>s.matched).length
    root.append(note(coverage.length+' 首作品，实际比较 '+data.searched.toLocaleString()+' 对。'+hits+' 首有匹配，找到 '+data.matched.toLocaleString()+' 对相似片段和 '+data.groupCount.toLocaleString()+' 组共同起伏。'))
    if(data.matched)root.append(note('曲线按相对音高和片段进度叠放，原曲保持原调。可按歌曲查看比较数和匹配数。'))
    const panel=el('div','curvePanel')
    const title={examples:'两曲匹配',groups:'多曲共同起伏'}
    const menu=tabs(title,kind=>{
      let page=kind===selection.kind?selection.page-1:0
      const size=5
      const pick=el('select','trackSelect')
      pick.setAttribute('aria-label','筛选参与曲线匹配的歌曲')
      pick.add(new Option('全部作品',''))
      for(const s of coverage)pick.add(new Option(names[s.row]+' · 比较 '+s.compared+' 对，匹配 '+s.matched+' 对',s.row))
      if(kind===selection.kind && selection.filter)pick.value=selection.filter
      const body=el('div'), pager=el('div','algoPager')
      const update=()=>{
        const all=pick.value===''?data[kind]:data[kind].filter(h=>h.clips.some(c=>c.row===Number(pick.value)))
        const pages=Math.ceil(all.length/size)
        body.replaceChildren()
        if(!pages){
          const track=coverage.find(s=>String(s.row)===pick.value)
          let reason='本次没有符合条件的'+title[kind]+'。'
          if(coverage.length<2)reason='需要至少两首不同作品才能比较。'
          else if((track && !track.compared) || !data.searched)reason='连续音高轨迹不足，无法组成可比较的歌曲对。'
          else if(track && kind==='examples')reason='已与另外 '+track.compared+' 首逐一比较，没有片段达到匹配条件。'
          body.append(note(reason))
        }
        for(const [j,h] of all.slice(page*size,page*size+size).entries()){
          const graph=svg(260,74,'旋律起伏叠图')
          const low=Math.min(...h.curves.flat()),high=Math.max(...h.curves.flat())
          const group=kind==='groups'
          const block=set(h.clips,'#'+(page*size+j+1)+'　'+(group?'组内最低分 ':'相似分 ')+h.score.toFixed(3),
            group?'整组连听 · '+h.clips.length+' 首':'两首连听')
          h.curves.forEach((curve,k)=>{
            const color=palette[k%palette.length]
            const points=curve.map((y,i)=>(5+250*i/(curve.length-1)).toFixed(1)+','+(68-62*(y-low)/(high-low||1)).toFixed(1)).join(' ')
            draw(graph,'polyline',{points,stroke:color,fill:'none','stroke-width':2})
            block.querySelectorAll('.excerpt')[k].style.borderLeft='3px solid '+color
          })
          block.prepend(graph)
          body.append(block)
        }
        const back=button('上一页',()=>{page--;change()})
        const next=button('下一页',()=>{page++;change()})
        function change(){stop();update();menu.scrollIntoView({block:'start'})}
        back.disabled=page===0
        next.disabled=page+1>=pages
        pager.hidden=pages<=1
        const jump=el('input')
        Object.assign(jump,{type:'number',min:1,max:pages,value:page+1})
        jump.setAttribute('aria-label','跳至指定页')
        jump.onchange=()=>{page=Math.min(pages,Math.max(1,Math.round(Number(jump.value)||1)))-1;change()}
        pager.replaceChildren(back,jump,el('small','','/ '+pages+' 页 · '+all.length+' 项'),next)
      }
      pick.onchange=()=>{stop();page=0;update()}
      panel.replaceChildren(pick,body,pager)
      update()
    })
    root.append(menu,panel)
    const initial=Array.from(menu.children).find(b=>b.dataset.view===selection.kind)
    ;(initial||menu.firstChild).click()
  }
  if(part==='F'){
    const {views,groups}=data
    root.append(el('h3','','看看你的哪两首歌最像'),note('比较这份歌单里的不同作品。点云使用 PCA 投影，排名按原始 MERT 向量的余弦相似度计算，每对作品只保留最像的一处。'))
    const panel=el('div','vectorView')
    const menu=tabs({full:'全曲',sections:'乐段',phrases:'乐句'},kind=>{
      const {points,pairs,count,compared}=views[kind]
      panel.replaceChildren(note(count.toLocaleString()+' 个点 · 比较 '+compared.toLocaleString()+' 对作品 · 展示前 '+pairs.length+' 对。'+
        (audible?'点击圆点直接试听，再点停止。匹配列表可单独试听或两首连听。每段最多 12 秒。':'点击圆点查看曲名与位置。')))
      if(!count){panel.append(note('当前没有这个粒度的向量。'));return}
      const plot=svg(720,270,'音乐向量点云')
      plot.classList.add('pointCloud')
      plot.setAttribute('role','group')
      const bounds=axis=>points.reduce(([a,b],p)=>[Math.min(a,p[axis]),Math.max(b,p[axis])],[Infinity,-Infinity])
      const [x0,x1]=bounds('x'),[y0,y1]=bounds('y')
      const xy=points.map(p=>[x0===x1?360:18+684*(p.x-x0)/(x1-x0),y0===y1?135:252-234*(p.y-y0)/(y1-y0)])
      const mark=draw(plot,'line',{stroke:'#e56b31','stroke-width':3})
      const caption=el('div','pointDetail')
      caption.setAttribute('aria-live','polite')
      let selected=-1
      function choosePoint(i){
        const previous=caption.querySelector('button')
        if(i===selected && previous){
          previous.click()
          return
        }
        stop()
        selected=i
        highlight(i,i)
        caption.replaceChildren(clip(points[i]))
        caption.querySelector('button')?.click()
      }
      const circles=points.map((p,i)=>{
        const [cx,cy]=xy[i]
        const label=names[p.row]+' '+time(p.start)
        const circle=draw(plot,'circle',{cx,cy,r:count>150?3:5,fill:'#19765d',opacity:.68,
          role:'button',tabindex:i===0?0:-1,'aria-label':(audible?'试听 ':'查看 ')+label})
        draw(circle,'title',{}).textContent=label
        circle.onclick=()=>choosePoint(i)
        circle.onkeydown=e=>{
          const step={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[e.key]
          if(step){
            e.preventDefault()
            const next=circles[(i+step+count)%count]
            circle.setAttribute('tabindex','-1')
            next.setAttribute('tabindex','0')
            next.focus()
          }else if(e.key==='Enter'||e.key===' '){
            e.preventDefault()
            choosePoint(i)
          }
        }
        return circle
      })
      // Small dots can be narrower than a fingertip, especially in the phrase view.
      plot.onclick=e=>{
        if(e.target.closest('circle'))return
        const matrix=plot.getScreenCTM()
        if(!matrix)return
        let nearest=-1, distance=16
        xy.forEach(([x,y],i)=>{
          const pt=new DOMPoint(x,y).matrixTransform(matrix)
          const d=Math.hypot(pt.x-e.clientX,pt.y-e.clientY)
          if(d<distance){nearest=i;distance=d}
        })
        if(nearest>=0)choosePoint(nearest)
      }
      function highlight(a,b){
        for(const i of [a,b])plot.append(circles[i])
        circles.forEach((c,i)=>{
          const on=i===a||i===b
          c.setAttribute('fill',on?'#d95621':'#19765d')
          c.setAttribute('r',on?8:count>150?3:5)
          c.setAttribute('opacity',on?1:.68)
        })
        for(const [attr,val] of Object.entries({x1:xy[a][0],y1:xy[a][1],x2:xy[b][0],y2:xy[b][1]}))mark.setAttribute(attr,val)
      }
      panel.append(plot,caption)
      if(!pairs.length)panel.append(note('至少需要两首不同作品才能比较。'))
      const more=el('details','moreParts')
      if(pairs.length>3)more.append(el('summary','','查看其余 '+(pairs.length-3)+' 对'))
      pairs.forEach(({a,b,similarity},i)=>{
        const first=points[a],second=points[b]
        const moments=pairs[i].moments
        const samples=moments?moments.map(idx=>views.phrases.points[idx]):[first,second]
        const block=set(samples,'#'+(i+1)+'　余弦相似度 '+similarity.toFixed(4),'两首连听')
        if(moments)block.append(el('small','','按全曲排名，时间对应两首歌中最相似的乐句。'))
        function select(){
          selected=-1
          highlight(a,b)
          caption.textContent=names[first.row]+'　↔　'+names[second.row]
        }
        block.addEventListener('click',select)
        block.firstChild.append(button('在图中查看',()=>{select();plot.scrollIntoView({block:'center'})}))
        if(i===0)select()
        ;(i<3?panel:more).append(block)
      })
      if(pairs.length>3)panel.append(more)
    })
    root.append(menu,panel)
    const initial=Array.from(menu.children).find(b=>b.dataset.view===selection.vector)
    ;(initial||menu.firstChild).click()
    if(groups.length){
      const collection=el('details','moreParts')
      collection.append(el('summary','','K-Means · 查看 '+groups.length+' 类乐句及代表片段'))
      groups.forEach((g,i)=>collection.append(set(g.examples,'第 '+(i+1)+' 类 · '+g.count+' 个乐句')))
      root.append(collection)
    }
    if(mode==='live'&&!document.getElementById('preferenceTools').hidden){
      const pair=button('双人匹配 · 导入朋友的摘要',()=>{
        const target=document.getElementById('matchPanel')
        stop()
        target.open=true
        target.scrollIntoView({block:'start'})
      })
      pair.className='friendEntry'
      root.querySelector('h3').after(pair)
    }
  }
}
const analysisLabels={A:'规则分句',C:'高潮筛选',D:'连续旋律匹配',F:'音乐向量匹配'}

async function analysisRequest(list,action,data,signal=list.controller.signal) {
  const res=await cloudRequest('analysis/'+action,{job:list.cloud.job,...data},signal)
  return res.json()
}
async function submitSupplement(list,row) {
  const res=await fetch('/api/analysis/supplement',{method:'POST',credentials:'omit',
    headers:{'Content-Type':'application/octet-stream','X-Hepai-Job':list.cloud.job,'X-Hepai-Index':String(row.index)},
    body:row.file,signal:list.controller.signal})
  if(!res.ok)throw Error('无法读取补选音频，请使用 MP3、WAV、M4A、FLAC 或 OGG。')
}
function resetAnalysis(list) {
  if(list.analysis&&!list.analysis.done&&!list.controller.signal.aborted){
    if(list.analysis.id)analysisRequest(list,'cancel',{id:list.analysis.id}).catch(()=>{})
  }
  list.analysis?.controller.abort()
  list.analysis=null
  field('versions').hidden=true
  const bar=field('analysisBar')
  bar.hidden=!list.cloud || list.controller.signal.aborted
  bar.replaceChildren()
  if(!bar.hidden){
    for(const [key,label] of Object.entries(analysisLabels)){
      const item=document.createElement('div')
      item.textContent=key+' · '+label
      const state=document.createElement('small')
      state.textContent=key==='A'?'正在处理歌曲':'等待音频'
      item.append(state)
      bar.append(item)
    }
  }
}
function analysisEmpty(list){
  if(list.cloud)for(const s of field('analysisBar').querySelectorAll('small'))s.textContent='待补充音频'
}
function showVersions(list){
  const rows=[...list.works.values()].filter(g=>g.some(r=>r.folded) && g.some(r=>r.track))
  const panel=field('versions'),body=panel.querySelector('div')
  panel.hidden=!rows.length
  body.replaceChildren()
  panel.querySelector('summary').textContent='已合并 '+rows.length+' 组同名歌曲 · 查看或更换保留版本'
  for(const group of rows){
    const chosen=group.find(r=>r.track)
    const label=document.createElement('label')
    label.textContent=group.length+' 个版本'
    const select=document.createElement('select')
    for(const r of group){
      const option=new Option(r.name,r.index,false,r===chosen)
      option.disabled=Boolean(!r.track && !r.file && !['cache','download'].includes(r.source))
      if(option.disabled)option.textContent+='（无可用音频）'
      select.add(option)
    }
    select.onchange=()=>{
      stopPreview()
      list.preferred.set(chosen.work,Number(select.value))
      for(const r of group) {
        r.omitted=chosen.omitted
        if(r.folded||r.track||r.duplicate) {
          r.skipped=''
          delete r.duplicate
          delete r.folded
          delete r.track
          delete r.voices
          delete r.choice
          delete r.saved
          if(list.cloud && r.source!=='local')delete r.file
          r.error=''
        }
      }
      processPlaylist(list)
    }
    label.append(select)
    body.append(label)
  }
}

function mountAnalysis(list,profile) {
  const run=list.analysis
  if(!run)return
  const sheet=field('profileSheet')
  sheet.querySelector('.analysisNav')?.remove()
  sheet.querySelector('.analysisParts')?.remove()
  const a=sheet.querySelector('.patterns')||sheet.querySelector('section')
  if(!a)return
  a.id='algorithm-A'
  a.querySelector('h2').textContent='A　规则分句与跨曲乐句聚类'
  const nav=document.createElement('nav')
  nav.className='analysisNav'
  nav.setAttribute('aria-label','歌单分析结果')
  const detail=document.createElement('div')
  detail.className='analysisParts'
  for(const [k,label] of Object.entries(analysisLabels)){
    const link=document.createElement('a')
    link.href='#algorithm-'+k
    const name=document.createElement('b')
    name.textContent=k+' · '+label
    link.append(name,document.createElement('small'))
    nav.append(link)
    if(k==='A'){
      link.lastChild.textContent=profile.valid.length+' 首 · '+profile.patterns.groups.length+' 组相似走向'
      continue
    }
    const card=document.createElement('section')
    card.className='piece algorithm'
    card.id='algorithm-'+k
    detail.append(card)
  }
  const cover=sheet.querySelector('.cover')
  if(cover){
    cover.querySelector('h1').textContent=list.manifest.name||'我的歌单'
    cover.querySelector('p').textContent='已按歌名合并不同版本。点击下方算法，查看匹配位置并回听原曲。'
    const cells=cover.querySelectorAll('.stats > div')
    for(const [i,[label,value]] of [['分析作品',list.rows.filter(r=>r.track&&!r.omitted).length+' 首'],
      ['完整乐句',profile.valid.reduce((n,r)=>n+r.track.lines.length,0)+' 句'],
      ['相似走向',profile.patterns.groups.length+' 组']].entries()){
      const number=document.createElement('strong')
      number.textContent=value
      cells[i].replaceChildren(label,number)
    }
    cover.after(nav)
  }else sheet.prepend(nav)
  a.after(detail)
  run.nav=nav
  if(run.done)nav.dataset.complete='true'
  run.draw=k=>{
    const state=run.states[k]
    if(!state)return
    const data=state.result
    const link=nav.querySelector('[href="#algorithm-'+k+'"]')
    const counts=data && (k==='C'?data.songs.length+' 首 · '+data.songs.reduce((s,t)=>s+t.picks.length,0)+' 个高潮候选':
      k==='D'?data.searched+' 对 · '+data.matched+' 对匹配':
      data.tracks+' 首 · '+data.groups.length+' 类乐句')
    link.lastChild.textContent=state.error?'未完成':state.warning?'部分完成':counts||state.progress||'无可用结果'
    link.className=state.error||state.warning?'partWarning':data?'':'running'
    const root=detail.querySelector('#algorithm-'+k)
    renderAnalysisPart(root,k,state,run.names)
    if(state.error||state.warning){
      const retry=document.createElement('button')
      retry.textContent='重新分析歌单'
      retry.onclick=()=>beginAnalysis(list,profile)
      root.append(retry)
    }
  }
  for(const k of ['C','D','F'])run.draw(k)
}

async function beginAnalysis(list,profile){
  showVersions(list)
  if(!list.cloud)return
  list.analysis?.controller.abort()
  const run=list.analysis={controller:new AbortController(),states:{},names:list.rows.map(r=>r.track&&!r.omitted?r.name:null)}
  const {signal}=run.controller
  const indices=profile.selected.filter(r=>r.measured).map(r=>r.index)
  for(const k of ['C','D','F'])run.states[k]={progress:'正在准备 '+indices.length+' 首作品'}
  field('analysisBar').hidden=true
  field('leaveBatch').textContent='取消并返回'
  field('saveActions').hidden=true
  mountAnalysis(list,profile)
  try{
    let res=await analysisRequest(list,'start',{indices},signal)
    run.id=res.id
    while(!signal.aborted){
      for(const [key,value] of Object.entries(res.states)){
        run.states[key]=value
        run.draw(key)
      }
      if(res.done)break
      await new Promise(ok=>setTimeout(ok,650))
      if(signal.aborted)return
      res=await analysisRequest(list,'poll',{id:res.id,since:res.revision},signal)
    }
  }catch(e){
    if(signal.aborted)return
    for(const key of ['C','D','F']){
      if(run.states[key].result)continue
      run.states[key]={error:e.message}
      run.draw(key)
    }
  }finally{
    if(!signal.aborted){
      run.done=true
      run.nav.dataset.complete='true'
      field('leaveBatch').textContent='重新选择'
      field('saveActions').hidden=false
    }
  }
}

// The saved report restores the current view. Audio is collected from all results.
function prepareAnalysisExport(sheet,audio){
  for(const node of sheet.querySelectorAll('.friendEntry'))node.remove()
  if(!audio && sheet.querySelector('.cover p'))sheet.querySelector('.cover p').textContent='已按歌名合并不同版本。选择下方算法查看匹配片段与时间位置。此报告不含音频。'
  // cloneNode copies option attributes, but a live selection can differ from them.
  const live=field('profileSheet')
  const chosen=part=>live.querySelector('#algorithm-'+part+' [data-view][aria-pressed=true]')?.dataset.view
  const selection={
    song:live.querySelector('#algorithm-C select')?.value,
    kind:chosen('D'),filter:live.querySelector('#algorithm-D select')?.value,
    page:Number(live.querySelector('#algorithm-D input')?.value)||1,vector:chosen('F')
  }
  if(audio){
    const text=document.createElement('p')
    text.className='note'
    text.textContent='本报告含本机音频片段。所有匹配页均可试听，点选 MERT 图中的圆点可播放对应片段。请留作个人使用。'
    sheet.querySelector('.analysisNav')?.after(text)
  }
  return selection
}
function exportAnalysisScript(list,withAudio,selection) {
  const run=list.analysis
  if(!run?.done)return ''
  const payload=JSON.stringify({states:run.states,names:run.names,mode:withAudio?'audio':'plain',selection}).replaceAll('<','\\u003c')
  return ';(function({states,names,mode,selection}){const render='+renderAnalysisPart.toString()+
    '; for(const k of ["C","D","F"])render(document.getElementById("algorithm-"+k),k,states[k],names,mode,selection)})('+payload+');'
}

// Use the same twelve-second preview bounds as the UI, even on tabs and
// pages that have never been mounted. Merge overlaps before encoding.
function analysisRanges(states) {
  const byRow=new Map()
  function add({row,start,end}) {
    if(!byRow.has(row))byRow.set(row,[])
    byRow.get(row).push([start,Math.min(start+12,end)])
  }
  for(const song of states.C?.result?.songs||[]){
    for(const s of song.sections)add({...s,row:song.row})
  }
  for(const kind of ['examples','groups']){
    for(const match of states.D?.result?.[kind]||[])match.clips.forEach(add)
  }
  for(const view of Object.values(states.F?.result?.views||{}))view.points.forEach(add)
  for(const group of states.F?.result?.groups||[])group.examples.forEach(add)
  for(const [row,spans] of byRow){
    const merged=[]
    for(const [start,end] of spans.sort((a,b)=>a[0]-b[0])){
      const last=merged.at(-1)
      if(last && last[1]>=start)last[1]=Math.max(last[1],end)
      else merged.push([start,end])
    }
    byRow.set(row,merged)
  }
  return byRow
}

// Store one compressed stream per recording and a map back to original time.
// Keep audio separate from the UI markup to avoid materializing a huge HTML string.
async function archivePreviews(list,index,decoded,spans) {
  const rate=decoded.sampleRate
  const ranges=[]
  const samples=[]
  let offset=0
  for(const [from,to] of spans){
    const part=excerptWav(decoded,{from,to}).slice(44)
    ranges.push([from,to,offset])
    offset+=part.size/(rate*2)
    samples.push(part)
  }
  const body=new Blob(samples,{type:'application/octet-stream'})
  const {signal}=list.controller
  const res=await fetch('/api/analysis/preview',{method:'POST',credentials:'omit',signal,body,
    headers:{'X-Hepai-Job':list.cloud.job,'Content-Type':'application/octet-stream'}})
  let audio
  if(res.ok)audio=await res.blob()
  else {
    // FFmpeg is optional. A PCM WAV stream uses more space but the same index.
    const header=pcmWav(new Float32Array(0),rate)
    const view=new DataView(header)
    view.setUint32(4,36+body.size,true)
    view.setUint32(40,body.size,true)
    audio=new Blob([header,body],{type:'audio/wav'})
  }
  const src=await previewDataURL(audio)
  return new Blob(['<span hidden id="recording-',index,'" data-ranges="',JSON.stringify(ranges),
    '" data-src="',src,'"></span>'])
}

// Included verbatim in the offline report. Only the most recent recording is decoded.
function archivedPreviewReader(){
  let last,decoded
  return async ({row,from,to})=>{
    const item=document.getElementById('recording-'+row)
    const [start,,offset]=JSON.parse(item.dataset.ranges).find(([a,b])=>a<=Number(from)+.0001 && b>=Number(to)-.0001)
    if(last!==item){
      last=item
      const data=item.dataset.src
      const bytes=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),x=>x.charCodeAt(0))
      decoded=new OfflineAudioContext(1,1,22050).decodeAudioData(bytes.buffer)
    }
    const base=offset-start
    return excerptWav(await decoded,{from:base+Number(from),to:base+Number(to)})
  }
}
if(typeof module!=='undefined')module.exports={analysisRanges}
