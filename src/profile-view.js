'use strict'
// The same player runs on the analysis page and in self-contained audio reports.
function profilePlayback(root, rows, prepare) {
  const player = new Audio()
  let active, url, frame, request = 0, sequence, queue=[]
  const resetNotes = ()=>root.querySelectorAll('.sounding,.aligned').forEach(n=>n.classList.remove('sounding','aligned'))
  function stop(advance=false) {
    if(advance!==true){
      sequence?.setAttribute('aria-pressed','false')
      sequence=null
      queue=[]
    }
    request++
    cancelAnimationFrame(frame)
    resetNotes()
    player.pause()
    player.removeAttribute('src')
    if (url) URL.revokeObjectURL(url)
    url = null
    active?.setAttribute('aria-pressed','false')
    active = null
  }
  player.onended = ()=>{
    if(queue.length){
      stop(true)
      play(queue.shift())
    } else stop()
  }
  document.addEventListener('hepai-stop',stop)
  root.onclick = async event=>{
    const fold=event.target.closest('.family>summary')
    if(fold && fold.parentElement.contains(active))stop()
    const jump=event.target.closest('a[data-group]')
    if(jump){
      const group=document.getElementById(jump.dataset.group)
      if(group) group.open=true
      return
    }
    const all=event.target.closest('button[data-sequence]')
    if(all){
      const cancel=sequence===all
      document.dispatchEvent(new Event('hepai-stop'))
      if(cancel)return
      sequence=all
      sequence.setAttribute('aria-pressed','true')
      const set=all.closest('.matchSet')
      queue=Array.from(set?set.querySelectorAll('button[data-preview]'):
        all.closest('.family').querySelectorAll('.representatives .hear[data-preview]:not([data-voice])'))
      if(queue.length)play(queue.shift())
      return
    }
    const button = event.target.closest('button[data-preview]')
    if (!button) return
    const pause = button===active
    document.dispatchEvent(new Event('hepai-stop'))
    if (pause) return
    play(button)
  }
  async function play(button) {
    const current = request
    active = button
    button.setAttribute('aria-pressed','true')
    const box = button.closest('.excerpt')
    const notes = Array.from(box.querySelectorAll('.tone'))
    const peer = box.closest('.comparison')?.querySelectorAll('.excerpt')
    const others=Array.from(peer || []).filter(x=>x!==box && x.getClientRects().length)
      .map(x=>Array.from(x.querySelectorAll('.tone[data-slot]')))
    let last = -1
    function follow() {
      if (current!==request) return
      const t = player.currentTime
      const i = notes.findIndex(n=>t>=Number(n.dataset.start) && t<Number(n.dataset.end))
      if (last!==i) {
        resetNotes()
        if (i>=0) {
          notes[i].classList.add('sounding')
          const slot=Number(notes[i].dataset.slot)
          const scroller = notes[i].parentElement
          const x = notes[i].getBoundingClientRect().left-scroller.getBoundingClientRect().left
          if (x<0 || x+notes[i].offsetWidth>scroller.clientWidth)
            scroller.scrollLeft += x-scroller.clientWidth/2
          if(Number.isFinite(slot))for(const candidates of others){
            const diff=el=>Math.abs(Number(el.dataset.slot)-slot)
            const linked=candidates.reduce((best,n)=>!best||diff(n)<diff(best)?n:best,null)
            if(!linked || diff(linked)>2)continue
            linked.classList.add('aligned')
            const strip=linked.parentElement
            const dx=linked.getBoundingClientRect().left-strip.getBoundingClientRect().left
            if (dx<0 || dx+linked.offsetWidth>strip.clientWidth)
              strip.scrollLeft+=dx-strip.clientWidth/2
          }
        }
        last = i
      }
      frame = requestAnimationFrame(follow)
    }
    try {
      if (rows || (prepare && button.closest('.algorithm'))) {
        const row = rows?.[button.dataset.row]
        const wav = !rows ? await prepare(button.dataset) : button.dataset.voice ?
          new Blob([row.voices.get(Number(button.dataset.from))],{type:'audio/wav'}) :
          await prepare(row.file,button.dataset)
        if (current!==request) return
        url = URL.createObjectURL(wav)
        player.src = url
      } else {
        player.src = document.getElementById(button.dataset.preview).dataset.src
      }
      player.playbackRate=Number(document.getElementById('replayRate')?.value || 1)
      await player.play()
      follow()
    } catch (e) {
      if (current===request && e.name!=='AbortError') {
        stop()
        button.textContent = '无法播放，请核对原文件'
      }
    }
  }
  return ()=>{
    stop()
    document.removeEventListener('hepai-stop',stop)
    root.onclick = null
  }
}

function decodePreview(file) {
  return file.arrayBuffer().then(bytes=>new OfflineAudioContext(1,1,22050).decodeAudioData(bytes))
}

// Use the exact same sample boundaries for live playback and portable HTML.
function excerptWav(decoded,clip) {
  const rate = decoded.sampleRate
  const first = Math.max(0,Math.round(Number(clip.from)*rate))
  const last = Math.min(decoded.length,Math.round(Number(clip.to)*rate))
  if (last<=first) throw Error('乐句超出音频范围')
  const samples = new Float32Array(last-first)
  for (let c=0;c<decoded.numberOfChannels;c++) {
    const channel = decoded.getChannelData(c)
    for (let i=0;i<samples.length;i++) samples[i]+=channel[first+i]/decoded.numberOfChannels
  }
  return new Blob([pcmWav(samples,rate)],{type:'audio/wav'})
}

function phraseNotation(clip,relative) {
  const base = relative ? clip.notes[clip.slots?0:clip.focus??0].pitch : 60
  const key = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][base%12]+(Math.floor(base/12)-1)
  const longest = Math.max(...clip.notes.map(n=>n.end-n.start))
  const cells = clip.notes.map((n,i)=>{
    const {symbol,octave} = numberLabel(n.pitch,base-60)
    const dots = '•'.repeat(Math.abs(octave))
    const value = n.end-n.start
    const featured = i>=clip.focus && i<clip.focus+(clip.focusLength ?? 4)
    const title = '第 '+(i+1)+' 音 · '+symbol+(octave?' '+(octave>0?'高':'低')+Math.abs(octave)+' 个八度':'')+
      ' · '+value.toFixed(2)+' 秒'+(n.beats!==undefined?' · 约 '+n.beats.toFixed(2)+' 拍':'')
    const slot=clip.slots?.[i]
    return '<span class="tone'+(featured?' featured':'')+'" '+(slot!=null?'data-slot="'+slot+'" ':'')+'data-start="'+(n.start-clip.start)+
      '" data-end="'+(n.end-clip.start)+'" title="'+title+'" aria-label="'+title+'">'+
      '<b><i class="above">'+(octave>0?dots:'')+'</i>'+symbol+'<i class="below">'+(octave<0?dots:'')+'</i></b>'+
      '<small>'+value.toFixed(2)+'</small><u style="width:'+(value/longest*90)+'%"></u></span>'
  }).join('')
  return {key,score:'<div class="notation" style="grid-template-columns:repeat('+clip.notes.length+',minmax(46px,1fr))">'+cells+'</div>'}
}

function phraseExample(row,clip,title,relative=false) {
  clip=phraseContext(row.track,clip)
  if (!clip || clip.notes.length<2) return '没有可靠乐句'
  const time = stamp(clip.start)+'–'+stamp(clip.end)
  const key = 'clip-'+row.index+'-'+Math.round(clip.start*1000)+'-'+Math.round(clip.end*1000)
  const sheet = clip.chords ? {key:'和弦',score:'<div class="notation" style="grid-template-columns:repeat('+
    clip.notes.length+',minmax(52px,1fr))">'+clip.notes.map(c=>
    '<span class="tone" data-start="'+(c.start-clip.start)+'" data-end="'+(c.end-clip.start)+
    '"><b>'+c.name+'</b><small>'+(c.degree||'')+' '+(c.end-c.start).toFixed(1)+'s</small></span>').join('')+'</div>'} :
    phraseNotation(clip,relative)
  const voice = !clip.chords && row.voices?.has(clip.start) ?
    '<button class="hear" data-voice="1" data-preview="'+key+'-voice" data-row="'+row.index+
    '" data-from="'+clip.start+'" data-to="'+clip.end+'" aria-pressed="false" aria-label="只听人声 '+title+
    ' '+time+'">人声</button>' : ''
  return '<div class="excerpt"><div class="phraseHead"><button class="hear" data-preview="'+key+
    '" data-row="'+row.index+'" data-from="'+clip.start+'" data-to="'+clip.end+
    '" aria-pressed="false" aria-label="试听 '+title+' '+time+'"><span>'+title+'</span><time>'+time+
    '</time></button>'+voice+'<small>回放 '+(clip.end-clip.start).toFixed(1)+' 秒'+
    (clip.slots?' · '+clip.notes.length+' 音':clip.matchStart!==undefined?' · 高亮 '+(clip.matchEnd-clip.matchStart).toFixed(2)+' 秒':'')+
    ' · '+(clip.chords ? '' : '1 = ')+sheet.key+'</small></div>'+sheet.score+'</div>'
}

function bandReport(p,name,pct) {
  const rows=p.valid.filter(r=>r.track.band)
  if (!rows.length) return ''
  const bands=rows.map(r=>r.track.band)
  const reliable=bands.filter(b=>b.motion)
  const example=rows.filter(r=>r.track.band.clip.length).sort((a,b)=>b.track.band.coverage-a.track.band.coverage)[0]
  const accents=bands.filter(b=>b.accents)
  const rates=bands.map(b=>b.pulseRate).filter(Number.isFinite)
  const energies=bands.map(b=>b.energy).filter(Number.isFinite)
  let clip=''
  if (example) {
    const band=example.track.band, notes=band.clip
    clip='<div><h3>和弦切换示例</h3><p>'+name(example)+' · '+(band.key?.name ?? '调性待确认')+
      ' · 和弦候选覆盖 '+pct(band.coverage)+'</p>'+
      phraseExample(example,{start:notes[0].start,end:notes.at(-1).end,notes,chords:true},'回听原曲')+'</div>'
  }
  return '<section class="piece"><h2><em>03</em>伴奏与和声</h2><div class="movement"><div><h3>'+
    reliable.length+' / '+rows.length+' 首可估计和声变化</h3><p>'+
    (reliable.length ? '在相邻且可辨的半秒窗口中，平均有 '+pct(reliable.reduce((s,b)=>s+b.motion[0],0)/reliable.length)+' 的根音没有变化。' : '可靠连续和弦不足，暂不推断走向。')+
    (rates.length ? '伴奏瞬态密度中位数为每秒 '+profileMedian(rates).toFixed(1)+' 次。' : '')+
    (accents.length ? '在 '+accents.length+' 首有足够拍点的歌中，平均 '+pct(accents.reduce((s,b)=>s+b.accents[0],0)/accents.length)+' 的瞬态强度落在拍点附近。' : '')+
    (energies.length ? '末段相对首段的能量变化中位数为 '+profileMedian(energies).toFixed(1)+' dB。' : '')+
    '</p></div>'+clip+'</div><p class="subtle">仅估计大、小三和弦。转调、复杂和弦和人声残留可能影响判断。伴奏瞬态也可能来自乐器起音，不能直接当作鼓点。</p></section>'
}

// Curves are measured at the same fractional progress, before timing
// alignment. Gaps in the data break the path. Highlight the cited landmark.
function patternCard(group,index,name) {
  const {cue,members,extras}=group
  const examples=members.slice(0,5)
  const rest=members.slice(5).concat(extras)
  const traces=examples.map(x=>x.d)
  const low=Math.min(...traces.flatMap(d=>d.p)), high=Math.max(...traces.flatMap(d=>d.p))
  const color=['#0f6249','#cb501b','#5351ad','#987018','#127994']
  const curves=traces.map((d,k)=>{
    let path=''
    for(let i=0;i<32;i++)if(d.mask[i]){
      path+=(i&&d.mask[i-1]?'L':'M')+(8+i*8)+','+(74-64*(d.p[i]-low)/(high-low)).toFixed(1)
    }
    return '<path d="'+path+'" fill="none" stroke="'+color[k]+'" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'
  }).join('')
  const svg='<svg viewBox="0 0 264 84" role="img" aria-label="各句相对音高随乐句进度变化，黄底标出听点">'+
    '<rect width="32" height="84" rx="5" x="'+(4+32*cue.b)+'" fill="#ffea00"/>'+
    '<path stroke="#284b3d" stroke-opacity=".2" stroke-dasharray="3 4" d="M0 42h264"/>'+curves+'</svg>'
  const sample=(x,k)=>'<div class="lineExample">'+
    (k>=0?'<i style="background:'+color[k]+'" aria-hidden="true"></i>':'')+
    phraseExample(x.row,x.clip,name(x.row),true)+'</div>'
  const count=members.length
  const marker=cue.two?(cue.one.sign>0?'转向回落':'转向回升'):(cue.one.sign>0?'上行后的高处':'下行后的低处')
  return '<details class="family" id="pattern-'+(index+1)+'"'+(index===0?' open':'')+'>'+
    '<summary><span><small>第 '+(index+1)+' 组　·　'+count+' 首歌　·　'+(count+extras.length)+' 处　<span class="strength">候选</span></small>'+
    '<strong>'+cue.title+'</strong><span>'+cue.summary+'</span></span>'+svg+'</summary>'+
    '<div class="comparison"><div class="familyControls">'+
    '<button class="hear" data-sequence aria-pressed="false">连续试听 '+examples.length+' 首</button>'+
    '<span>亮黄色标出'+marker+'的位置，实框跟随播放，虚框提示其他句的对应音。</span></div>'+
    '<div class="representatives">'+examples.map(sample).join('')+'</div>'+
    (rest.length?'<details><summary>另有 '+rest.length+' 处，展开试听</summary>'+rest.map(x=>sample(x,-1)).join('')+'</details>':'')+
    '<p class="evidence">'+cue.description+'组内 '+group.pairs+' 对代表乐句全部通过整句比较。移调并对齐后，平均相差 '+group.delta.toFixed(2)+
    ' 个半音。收紧标准后仍有 '+group.strict+' / '+group.pairs+' 对达标。<span class="controlResult"></span></p></div></details>'
}

function displayControls(root,check) {
  const note=root.querySelector('.controlInfo')
  if(!note)return
  if(!check){note.textContent='未完成随机对照，以下结果仅作探索。';return}
  let strong=0
  root.querySelectorAll('.family').forEach((card,i)=>{
    const g=check.groups[i]
    const leading=(g.atLeast+1)/(check.trials+1)<=.05
    strong+=Number(leading)
    const tag=card.querySelector('.strength')
    tag.textContent=leading?'优先试听':'探索候选'
    tag.classList.toggle('leading',leading)
    card.querySelector('.controlResult').textContent='随机重排 '+check.trials+' 次，每次取最强组，有 '+g.atLeast+' 次达到或超过本组得分。'
  })
  note.textContent='将每句音高顺序打乱、保留节奏，重新分组 '+check.trials+' 次。'+
    (strong?'其中 '+strong+' 组在原始歌单里更突出，建议优先试听。':'这些走向在随机对照里也可能出现。')+
    ' 这项对照只检验音高顺序，无法证明个人喜好。'
}

function trackGuide() {
  return '<div class="trackGuide">'+
    '<p><b>同音或小步</b>全曲可比较的相邻音中，音高相同或只差 1–2 个半音的比例。</p>'+
    '<p><b>估速覆盖</b>能估出节拍速度的时长占全曲的比例。覆盖率高并不保证 BPM 准确。</p>'+
    '<p><b>本曲示例</b>按音符清晰度和句界选出的试听片段。只有标出组号的例句参与了上方的旋律对照。</p></div>'
}

let stopPreview = ()=>{}
function renderProfile(root,p,mix) {
  stopPreview()
  const escape = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
  const name = row=>escape(row.songId?row.name:row.name.replace(/\.[^.]+$/,'').replace(/^0*(\d+) 曲目 \1$/,'曲目 $1') || row.name)
  const pct = x=>(x*100).toFixed(1)+'%'
  const seconds = x=>x.toFixed(2)+' 秒'
  const count = p.valid.length
  const excluded = p.rows.filter(r=>!r.track || r.track.reason || r.omitted)
  const skipped = excluded.length ? '<details class="omitted"><summary>未计入的 '+excluded.length+' 个文件</summary>'+
    excluded.map(r=>'<p>'+escape(r.name)+' · '+escape(r.error || r.skipped || r.track.reason || '手动排除')+'</p>').join('')+'</details>' : ''
  if (!count) {
    root.innerHTML = '<section class="piece"><h2>还没有足够的旋律数据</h2><p>请检查文件或选择人声更清楚、连续音符更多的录音。</p>'+skipped+'</section>'
    const release=profilePlayback(root,p.rows,async(file,clip)=>excerptWav(await decodePreview(file),clip))
    stopPreview=release
    return
  }
  const replay=phraseExample
  const small = p.meanBins[0]+p.meanBins[1]
  const {groups,considered,eligible}=p.patterns
  const heading=groups.length?'找到 '+groups.length+' 组相似走向':'暂未找到跨曲相似组'
  const intro=groups.length?'每组至少有三首不同的歌。展开一组，连续听完整乐句，比较旋律在相近位置怎样抬高或回落。':
    '至少需要三首歌的乐句两两相似。下方仍可浏览单曲，暂不据此推断共同偏好。'
  const motif=groups.map((g,i)=>patternCard(g,i,name)).join('')
  const picked=new Map()
  for(const [i,g] of groups.entries())for(const x of g.members) {
    if(!picked.has(x.row))picked.set(x.row,[])
    picked.get(x.row).push({clip:x.clip,id:i+1})
  }
  const labels = ['同音','相差 1–2 半音','相差 3–4 半音','相差 5 半音以上']
  const chart = p.meanBins.map((v,i)=>'<div class="bar"><span>'+labels[i]+'</span><div><i style="width:'+pct(v)+'"></i></div><b>'+pct(v)+'</b></div>').join('')
  const lines=p.valid.flatMap(r=>r.track.lines)
  const typical=profileMedian(lines.map(l=>l.notes.at(-1).end-l.notes[0].start))
  const held=p.valid.flatMap(row=>row.track.holds.map(clip=>({row,clip})))
    .filter(x=>phraseContext(x.row.track,x.clip)).sort((a,b)=>b.clip.sustain-a.clip.sustain)[0]
  const hold = p.holdCount ? '<div class="hold"><h3>'+p.holdCount+' 首里出现「短、短、短、长」</h3>'+
    '<p>前三个音各不超过 0.35 秒，第四个音至少 0.60 秒。</p>'+
    (held?replay(held.row,held.clip,name(held.row)):'没有可供回听的完整乐句。')+'</div>' :
    '<p>没有检出连续三个短音接长音的片段。</p>'
  const detail = p.valid.map(row=>{
    const t = row.track, small = t.bins[0]+t.bins[1]
    const matches=picked.get(row) || []
    const clip = row.choice || matches[0]?.clip || t.primary
    const label = row.choice ? '我的选择' : matches.length ? '第 '+matches[0].id+' 组例句' : '本曲示例'
    const links=matches.map(m=>'<a data-group="pattern-'+m.id+'" href="#pattern-'+m.id+'">第 '+m.id+' 组</a>').join(' ')
    return '<tr><th scope="row">'+name(row)+(links?'<div class="patternLinks">'+links+'</div>':'')+'</th><td>'+pct(small)+'</td><td>'+seconds(t.spacing)+'</td><td>'+t.holds.length+
      '</td><td>'+(t.bpm ?? '—')+'</td><td>'+pct(t.covered/t.duration)+'</td><td>'+replay(row,clip,label)+'</td></tr>'
  }).join('')
  root.innerHTML = '<section class="cover"><div class="kicker">合拍　 /　我的听歌偏好</div><h1>'+heading+'</h1><p>'+intro+
    '</p><div class="stats">'+[['计入歌曲',count+' 首'],['参与比较',eligible+' 首'],['整句候选',considered+' 句']].map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join('')+'</div></section>'+
    '<label class="rateLine">下次回听速度 <select id="replayRate"><option value="1">原速</option><option value=".8">0.8 ×</option><option value=".65">0.65 ×</option></select></label>'+
    '<section class="piece patterns"><h2>跨歌听旋律</h2>'+
    '<p>每条线对应一首歌，横向是乐句进度，纵向是相对音高。比较整句走势和节奏，允许移调、快慢变化和音符数不同。黄色只提示听点。</p>'+
    (groups.length?'<p class="controlInfo" role="status">正在本机做随机对照，完成前可先试听。</p>':'')+motif+
    '<p class="subtle">每首歌可进入多组，同一组只计一次。组内差值按各曲代表句计算。收紧标准用于检查结果是否稳健，不能推断听众喜好。</p></section>'+
    '<details class="statsDetails"><summary>查看音程、节奏和伴奏统计</summary>'+
    '<section class="piece"><h2><em>01</em>旋律习惯</h2><div class="movement"><div><strong class="big">'+pct(small)+'</strong><h3>保持同音，或移动一两个半音</h3><p>'+
    (count>1 ? name(p.smooth)+' 里这个比例最高，达到 '+pct(p.smooth.track.bins[0]+p.smooth.track.bins[1])+'。'+
    (p.leaps.track.bins[3] ? name(p.leaps)+' 里跨度至少 5 个半音的比例最高，约 '+pct(p.leaps.track.bins[3])+'。多声部可能放大这个数字。' : '') : '只比较同一段连续发声里的相邻音。')+
    '</p></div><div>'+chart+'</div></div><p class="subtle">规则分句 · '+lines.length+' 个可回听候选句'+
    (typical?'，首音到尾音的时长中位数为 '+seconds(typical):'')+'。简谱数字下方为实际秒数，横条按句内最长音缩放。</p></section>'+
    '<section class="piece"><h2><em>02</em>节奏与留白</h2><div class="movement"><div><strong class="big">'+seconds(p.spacing)+'</strong>'+
    '<h3>连续发声时，两次起音的典型间隔</h3><p>单个音的典型时长约 '+seconds(p.length)+'。这两项先取每首歌的中位数，再取整组中位数。</p></div>'+hold+
    '</div><p class="subtle">可估速片段占总时长的 '+pct(p.tempoCoverage)+'。'+p.tempoCount+' 首达到下面的速度展示条件。'+
    (p.tempoCoverage<.5?'可用拍点较少，暂不推断整体快慢偏好。':'速度可能存在倍速或半速误差。')+'</p></section>'+
    bandReport(p,name,pct)+'</details>'+
    '<details class="statsDetails trackDetails"><summary>逐首听一听 · '+count+' 首歌的示例与技术数据</summary>'+
    '<section class="piece">'+trackGuide()+
    '<p class="subtle" id="clipInfo">点击片段播放原曲，再点一次停止。表中百分比按整首歌统计，简谱统一按 1 = C4 记谱。</p>'+
    '<div class="tableWrap"><table><thead><tr><th>歌曲</th><th>同音或小步</th><th>起音间隔</th><th>短接长</th><th>BPM</th><th>估速覆盖</th><th>片段</th></tr></thead><tbody>'+detail+'</tbody></table></div>'+skipped+'</section></details>'+
    '<div class="method"><b>如何读这份报告</b><p>使用'+(mix?'分离后的人声':'清唱或独奏音轨')+'，每首歌等权。只描述这次选择的歌曲，未使用播放次数、听歌历史或其他听众数据。'+
    '短句相似不能证明歌曲有关联。合唱、伴奏残留和颤音可能引起八度或分音误差。</p>'+
    '<p>分句依据停顿、起音间隔、长音、音高和可用拍点。整句比较只取至少 7 音且音高较连续的候选。允许局部伸缩，至少四分之三的时间位置需有双方音高。每首作品只保留一个版本，优先展示不同的旋律走向。简谱对照将每句首音记作 1。</p></div>'
  const dispose=profilePlayback(root,p.rows,async (file,clip)=>excerptWav(await decodePreview(file),clip))
  let cancel
  if(p.patterns.check)displayControls(root,p.patterns.check)
  else cancel=checkPatterns(p,check=>{
    p.patterns.check=check
    displayControls(root,check)
  })
  stopPreview=()=>{cancel?.();dispose()}
}

function previewDataURL(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result)
    reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function exportProfile(withAudio,list) {
  const sheet = field('profileSheet').cloneNode(true)
  const selection=list.cloud?prepareAnalysisExport(sheet,withAudio):null
  const analysisScript=exportAnalysisScript(list,withAudio,selection)
  if(sheet.querySelector('.strength')?.textContent==='候选')displayControls(sheet,null)
  sheet.querySelectorAll('[data-sequence]').forEach(b=>b.setAttribute('aria-pressed','false'))
  sheet.querySelectorAll('.sounding,.aligned').forEach(n=>n.classList.remove('sounding','aligned'))
  const status = field('batchStatus')
  const {signal} = list.controller
  const buttons = Array.from(sheet.querySelectorAll('button[data-preview]'))
  const nonce = crypto.randomUUID().replaceAll('-','')
  const archives=[]
  if (withAudio) {
    const ranges=list.analysis?analysisRanges(list.analysis.states):new Map()
    const sources = new Map()
    for (const button of buttons) {
      button.setAttribute('aria-pressed','false')
      if(button.closest('.algorithm'))continue
      sources.set(button.dataset.preview,button.dataset)
    }
    const rows = new Set(Array.from(sources.values(),x=>Number(x.row)))
    for(const index of ranges.keys())rows.add(index)
    let done = 0
    for (const index of rows) {
      signal.throwIfAborted()
      status.textContent = '正在截取本地试听片段　'+(++done)+' / '+rows.size
      const decoded = await decodePreview(list.rows[index].file)
      if(ranges.has(index))archives.push(await archivePreviews(list,index,decoded,ranges.get(index)))
      for (const [id,clip] of sources) {
        if (Number(clip.row)!==index) continue
        signal.throwIfAborted()
        const sound = document.createElement('span')
        sound.hidden = true
        sound.id = id
        sound.dataset.src = await previewDataURL(clip.voice ? new Blob([list.rows[index].voices.get(Number(clip.from))],
          {type:'audio/wav'}) : excerptWav(decoded,clip))
        sheet.append(sound)
      }
    }
  } else {
    sheet.querySelector('.rateLine')?.remove()
    if(sheet.querySelector('#clipInfo'))sheet.querySelector('#clipInfo').textContent = '简谱按 1 = C4 标注。乐句起止时间对应原始文件，此报告不含音频。'
    sheet.querySelectorAll('.familyControls').forEach(n=>n.remove())
    sheet.querySelectorAll('.family').forEach(n=>n.open=true)
    for(const info of sheet.querySelectorAll('.phraseHead small')) info.textContent=info.textContent.replace(/^回放 /,'片段 ')
    for (const button of buttons) {
      if (button.dataset.voice) {button.remove();continue}
      const text = document.createElement('span')
      text.className = 'hear'
      text.append(...button.childNodes)
      button.replaceWith(text)
    }
  }
  signal.throwIfAborted()
  const style = Array.from(document.querySelectorAll('style'),s=>s.textContent).join('\n')
  const reader=archives.length?[pcmWav,excerptWav,archivedPreviewReader].map(f=>f.toString()).join('\n')+'\n':''
  const playback=withAudio?reader+'('+profilePlayback.toString()+')(document.getElementById("profileSheet"),null,'+
    (reader?'archivedPreviewReader()':'null')+');':''
  const script = withAudio||list.analysis ? '<script nonce="'+nonce+'">'+playback+
    analysisScript+'<'+'/script>' : ''
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; media-src data: blob:; script-src \'nonce-'+nonce+'\'">'+
    '<title>合拍 · 我的听歌偏好</title><style>'+style+'</style></head><body><main>'+
    sheet.outerHTML+'</main>'
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([html,...archives,script,'</body></html>'],{type:'text/html;charset=utf-8'}))
  link.download = '合拍-我的听歌偏好'+(withAudio?'（含试听）':'')+'.html'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  status.textContent = withAudio ? '已生成带试听版，包含本地音频片段，请留作个人使用。' : '已生成报告，包含文件名和时间点，不含音频。'
}
