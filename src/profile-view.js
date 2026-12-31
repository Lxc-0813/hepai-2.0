'use strict'
// The same player runs on the analysis page and in self-contained audio reports.
function profilePlayback(root, rows, prepare) {
  const player = new Audio()
  let active, url, frame, request = 0
  const resetNotes = ()=>root.querySelectorAll('.sounding,.aligned').forEach(n=>n.classList.remove('sounding','aligned'))
  function stop() {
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
  player.onended = stop
  document.addEventListener('hepai-stop',stop)
  root.onclick = async event=>{
    const button = event.target.closest('button[data-preview]')
    if (!button) return
    const pause = button===active
    document.dispatchEvent(new Event('hepai-stop'))
    if (pause) return
    const current = request
    active = button
    button.setAttribute('aria-pressed','true')
    const box = button.closest('.excerpt')
    const notes = Array.from(box.querySelectorAll('.tone'))
    const peer = box.closest('.comparison')?.querySelectorAll('.excerpt')
    const other = Array.from(peer || []).find(x=>x!==box)?.querySelectorAll('.tone')
    let last = -1
    function follow() {
      if (current!==request) return
      const t = player.currentTime
      const i = notes.findIndex(n=>t>=Number(n.dataset.start) && t<Number(n.dataset.end))
      if (last!==i) {
        resetNotes()
        if (i>=0) {
          notes[i].classList.add('sounding')
          const index=notes[i].dataset.match
          const aligned=index==null ? null : Array.from(other || []).find(n=>n.dataset.match===index)
          aligned?.classList.add('aligned')
          const scroller = notes[i].parentElement
          const x = notes[i].getBoundingClientRect().left-scroller.getBoundingClientRect().left
          if (x<0 || x+notes[i].offsetWidth>scroller.clientWidth)
            scroller.scrollLeft += x-scroller.clientWidth/2
          if (aligned) {
            const target=aligned.parentElement
            const offset=aligned.getBoundingClientRect().left-target.getBoundingClientRect().left
            if (offset<0 || offset+aligned.offsetWidth>target.clientWidth)
              target.scrollLeft+=offset-target.clientWidth/2
          }
        }
        last = i
      }
      frame = requestAnimationFrame(follow)
    }
    try {
      if (rows) {
        const row = rows[button.dataset.row]
        const wav = button.dataset.voice ?
          new Blob([row.voices.get(button.dataset.from+':'+button.dataset.to)],{type:'audio/wav'}) :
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
  const base = relative ? clip.notes[clip.focus ?? 0].pitch : 60
  const key = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][base%12]+(Math.floor(base/12)-1)
  const longest = Math.max(...clip.notes.map(n=>n.end-n.start))
  const cells = clip.notes.map((n,i)=>{
    const {symbol,octave} = numberLabel(n.pitch,base-60)
    const dots = '•'.repeat(Math.abs(octave))
    const value = n.end-n.start
    const idx=clip.anchors?.indexOf(i)
    const featured = clip.anchors ? idx>=0 : i>=clip.focus && i<clip.focus+(clip.focusLength ?? 4)
    const aligned = relative && (clip.focus==null || featured) ?
      ' data-match="'+(idx ?? (i-(clip.focus ?? 0)))+'"' : ''
    const title = '第 '+(i+1)+' 音 · '+symbol+(octave?' '+(octave>0?'高':'低')+Math.abs(octave)+' 个八度':'')+
      ' · '+value.toFixed(2)+' 秒'+(n.beats!==undefined?' · 约 '+n.beats.toFixed(2)+' 拍':'')
    return '<span class="tone'+(featured?' featured':'')+'"'+aligned+' data-start="'+(n.start-clip.start)+
      '" data-end="'+(n.end-clip.start)+'" title="'+title+'" aria-label="'+title+'">'+
      '<b><i class="above">'+(octave>0?dots:'')+'</i>'+symbol+'<i class="below">'+(octave<0?dots:'')+'</i></b>'+
      '<small>'+value.toFixed(2)+'</small><u style="width:'+(value/longest*90)+'%"></u></span>'
  }).join('')
  return {key,score:'<div class="notation" style="grid-template-columns:repeat('+clip.notes.length+',minmax(46px,1fr))">'+cells+'</div>'}
}

function phraseExample(row,clip,title,relative=false) {
  if (!clip || clip.notes.length<2) return '没有可靠乐句'
  const time = stamp(clip.start)+'–'+stamp(clip.end)
  const key = 'clip-'+row.index+'-'+Math.round(clip.start*1000)+'-'+Math.round(clip.end*1000)
  const sheet = clip.chords ? {key:'和弦',score:'<div class="notation" style="grid-template-columns:repeat('+
    clip.notes.length+',minmax(52px,1fr))">'+clip.notes.map(c=>
    '<span class="tone" data-start="'+(c.start-clip.start)+'" data-end="'+(c.end-clip.start)+
    '"><b>'+c.name+'</b><small>'+(c.degree||'')+' '+(c.end-c.start).toFixed(1)+'s</small></span>').join('')+'</div>'} :
    phraseNotation(clip,relative)
  const voice = !clip.chords && row.voices?.has(clip.start+':'+clip.end) ?
    '<button class="hear" data-voice="1" data-preview="'+key+'-voice" data-row="'+row.index+
    '" data-from="'+clip.start+'" data-to="'+clip.end+'" aria-pressed="false" aria-label="只听人声 '+title+
    ' '+time+'">人声</button>' : ''
  return '<div class="excerpt"><div class="phraseHead"><button class="hear" data-preview="'+key+
    '" data-row="'+row.index+'" data-from="'+clip.start+'" data-to="'+clip.end+
    '" aria-pressed="false" aria-label="试听 '+title+' '+time+'"><span>'+title+'</span><time>'+time+
    '</time></button>'+voice+'<small>'+(clip.chords ? '' : '1 = ')+sheet.key+'</small></div>'+sheet.score+'</div>'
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
    return
  }
  const replay=(row,clip,title,relative)=>phraseExample(row,listeningContext(row.track,clip),title,relative)
  const small = p.meanBins[0]+p.meanBins[1]
  const majority = p.smallCount>count/2
  const heading = count<3 ? '这组录音的旋律特征' :
    majority ? (p.holdCount>count/2 ? '小步起伏，短音后拉长' : '旋律多在邻近音间移动') : '旋律在不同音区间移动'
  const intro = count<3 ? '样本较少，建议多选几首常听的歌再判断偏好。' :
    (p.smallCount ? p.smallCount+' 首歌都以同音或一两个半音的变化为主，这些音程在每首中都超过一半。' : '这组歌曲中，每首至少有一半的相邻音跨度达到 3 个半音。')+
    (p.holdCount ? '整组中有 '+p.holdCount+' 首出现了三个短音后接一个长音的节奏，共 '+p.holds+' 处。' : '')
  const labels = ['同音','相差 1–2 半音','相差 3–4 半音','相差 5 半音以上']
  const chart = p.meanBins.map((v,i)=>'<div class="bar"><span>'+labels[i]+'</span><div><i style="width:'+pct(v)+'"></i></div><b>'+pct(v)+'</b></div>').join('')
  const longest = p.longest.track.holds.slice().sort((a,b)=>b.sustain-a.sustain)[0]
  let motif = ''
  let suggestion = ''
  if (p.motif) {
    const m = p.motif
    const words = m.steps.map(x=>x===0?'同音':(x>0?'升 ':'降 ')+Math.abs(x)+' 个半音').join('，')
    const both = Array.from(m.group.keys()).filter(r=>r.track.holds.length).length
    if (count>=3 && both>count/2 && !m.steps.includes(0)) {
      const direction = m.steps.every(x=>x>0) ? '连续向上' : m.steps.every(x=>x<0) ? '连续向下' :
        m.steps[0]>0 ? '先上行再回落' : '先下行再回升'
      suggestion = '<div class="tip"><h3>找相似的歌，可以先听这两处</h3><p>留意乐句'+direction+
        '的走向，再听歌里有没有一串短音之后把声音拖长的地方。这组歌中有 '+both+
        ' 首同时出现过这两种特点，它们可以出现在不同段落。</p></div>'
    }
    const path = [0]
    for (const step of m.steps) path.push(path.at(-1)+step)
    const y = x=>84-65*(x-Math.min(...path))/(Math.max(...path)-Math.min(...path))
    const svg = '<svg viewBox="0 0 276 108" role="img" aria-label="'+words+'">'+
      [20,52,84].map(v=>'<path d="M12 '+v+' H264" stroke="#d6dfce" stroke-dasharray="4 4"/>').join('')+
      '<polyline fill="none" stroke="#1a7258" stroke-width="3" points="'+path.map((v,i)=>(22+232*i/m.steps.length)+','+y(v)).join(' ')+'"/>'+
      path.map((v,i)=>'<circle cx="'+(22+232*i/m.steps.length)+'" cy="'+y(v)+'" r="6" fill="'+(i===m.steps.length?'#ed744a':'#164738')+'" stroke="#faf9ef" stroke-width="3"/>').join('')+'</svg>'
    motif = '<div class="motif"><div><h3>'+m.size+' 首里出现相似的 '+path.length+' 音乐句</h3><p>'+words+'。'+
      '整句音程相同，'+(m.error<=.1 ? '时值比例也接近。' : '部分音符的时值有差异。')+
      '</p></div>'+svg+'<div class="comparison"><p>以匹配起点为 1。浅绿是局部匹配，橙色跟随回放，描边只对应匹配区内的音。</p>'+
      m.examples.map(x=>replay(x.row,x.clip,name(x.row),true)).join('')+'</div></div>'
  } else {
    motif = '<p class="subtle">没有找到跨曲目、整句音程一致且时值比例接近的乐句。</p>'
  }
  const hold = longest ? '<div class="hold"><h3>'+p.holdCount+' 首里出现「短、短、短、长」</h3>'+
    '<p>前三个音各不超过 0.35 秒，第四个音至少 0.60 秒。'+name(p.longest)+' 中找到 '+p.longest.track.holds.length+
    ' 处，浅绿标出的第四音约 '+seconds(longest.sustain)+'。</p>'+replay(p.longest,longest,name(p.longest))+'</div>' :
    '<p>没有检出连续三个短音接长音的片段。</p>'
  const skeleton='<section class="piece"><h2>跨曲对照 · 骨架音与装饰音</h2>'+
    '<p>对齐骨架音的相对音高、起音间隔和持续时值。允许中间的音增减或改变。匹配分用于排序，无法推断喜好。</p>'+
    (p.skeletons?.slice(0,5).map((g,i)=>{
      const n=g.examples[0].clip.anchors.length
      return '<div class="motif"><div><h3>候选 '+(i+1)+' · '+n+' 个骨架音</h3><p>'+
        g.size+' 首支持，示例之间共跳过 '+g.skipped+' 个音。'+(n===3?'短线索，需核听。':'')+
        '</p></div><div>示例匹配分 '+Math.round(100*g.similarity)+' / 100</div>'+
        '<div class="comparison"><p>首个骨架音记作 1，浅绿标出对应音。其余音保留原声，回放时不做跨曲连线。</p>'+
        g.examples.map(({row,clip})=>phraseExample(row,clip,name(row),true)).join('')+'</div></div>'
    }).join('') || '<p>未找到超过筛选门槛的跨曲骨架。</p>')+'</section>'
  const supported=p.valid.filter(r=>r.track.passages[0]?.repeats.length)
  const candidates=p.valid.reduce((n,r)=>n+r.track.passages.length,0)
  const examples=supported.slice().sort((a,b)=>b.track.passages[0].repeats[0].similarity-
    a.track.passages[0].repeats[0].similarity).slice(0,3)
  const section='<section class="piece"><h2><em>B</em>同一首歌里，哪里又唱了一遍？</h2>'+
    '<p>'+supported.length+' / '+count+' 首找到重复线索，共选出 '+candidates+' 个候选乐句（含无重复的候选）。重复不一定是副歌。'+
    '先听一遍，再听另一次，留意起伏和句尾变化。下表可以逐曲核听。人声试听优先保留排名靠前的片段。</p>'+
    examples.map(row=>{
      const x=row.track.passages[0], y=x.repeats[0]
      const pair=[x,y].sort((a,b)=>a.start-b.start)
      return '<div class="motif"><div><h3>'+name(row)+'</h3><p>同曲重复 · 匹配分 '+Math.round(100*y.similarity)+
        ' / 100，供排序使用。两句分别有 '+pair.map(z=>z.notes.length).join(' 和 ')+' 个音。</p></div>'+
        '<div><p>'+pair.map(z=>seconds(z.end-z.start)).join('　/　')+'</p></div>'+
        '<div style="grid-column:1/-1">'+pair.map((z,i)=>phraseExample(row,z,i?'另一次':'较早一次')).join('')+'</div></div>'
    }).join('')+'</section>'
  const detail = p.valid.map(row=>{
    const t = row.track, small = t.bins[0]+t.bins[1]
    const clip = row.choice || t.passages[0] || t.holds[0] || t.phrases[0] || t.example
    const label = row.choice ? '我的选择' : t.passages.length ?
      (clip.repeats.length ? '重复乐句' : '按句界选取') : '短句回退'
    const peer=clip?.repeats?.[0]
    const partner=peer ? '<details><summary>再听另一处 · '+stamp(peer.start)+'</summary>'+
      phraseExample(row,peer,'另一次')+'</details>' : ''
    return '<tr><th scope="row">'+name(row)+'</th><td>'+pct(small)+'</td><td>'+seconds(t.spacing)+'</td><td>'+t.holds.length+
      '</td><td>'+(t.bpm ?? '—')+'</td><td>'+pct(t.covered/t.duration)+'</td><td>'+replay(row,clip,label)+partner+'</td></tr>'
  }).join('')
  root.innerHTML = '<section class="cover"><div class="kicker">合拍　 /　我的听歌偏好</div><h1>'+heading+'</h1><p>'+intro+
    '</p><div class="stats">'+[['计入歌曲',count+' / '+p.rows.length+' 首'],['音频总时长',clock(Math.round(p.duration))],['相邻音程',p.pairs.toLocaleString('zh-CN')+' 组']].map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join('')+'</div></section>'+
    '<label class="rateLine">下次回听速度 <select id="replayRate"><option value="1">原速</option><option value=".8">0.8 ×</option><option value=".65">0.65 ×</option></select></label>'+
    skeleton+section+'<section class="piece"><h2><em>01</em>旋律习惯</h2><div class="movement"><div><strong class="big">'+pct(small)+'</strong><h3>保持同音，或移动一两个半音</h3><p>'+
    (count>1 ? name(p.smooth)+' 里这个比例最高，达到 '+pct(p.smooth.track.bins[0]+p.smooth.track.bins[1])+'。'+
    (p.leaps.track.bins[3] ? name(p.leaps)+' 里跨度至少 5 个半音的比例最高，约 '+pct(p.leaps.track.bins[3])+'。多声部可能放大这个数字。' : '') : '只比较同一段连续发声里的相邻音。')+
    '</p></div><div>'+chart+'</div></div><p class="subtle">识别到 '+p.phraseCount+' 个至少含四音的候选乐句。简谱上下点表示八度，数字下方为实际秒数，横条按句内最长音缩放。</p><details><summary>原算法对照 · 跨曲短句</summary>'+motif+'</details></section>'+
    '<section class="piece"><h2><em>02</em>节奏与留白</h2><div class="movement"><div><strong class="big">'+seconds(p.spacing)+'</strong>'+
    '<h3>连续发声时，两次起音的典型间隔</h3><p>单个音的典型时长约 '+seconds(p.length)+'。这两项先取每首歌的中位数，再取整组中位数。</p></div>'+hold+
    '</div><p class="subtle">可估速片段占总时长的 '+pct(p.tempoCoverage)+'。'+p.tempoCount+' 首达到下面的速度展示条件。'+
    (p.tempoCoverage<.5?'可用拍点较少，暂不推断整体快慢偏好。':'速度可能存在倍速或半速误差。')+'</p>'+suggestion+'</section>'+
    bandReport(p,name,pct)+
    '<section class="piece"><h2><em>'+(mix?'04':'03')+'</em>逐首听一听</h2><p class="subtle" id="clipInfo">按识别出的句首到句尾回听，再点一次停止。这里统一按 1 = C4 记谱。</p>'+
    '<div class="tableWrap"><table><thead><tr><th>歌曲</th><th>同音或小步</th><th>起音间隔</th><th>短接长</th><th>BPM</th><th>估速覆盖</th><th>片段</th></tr></thead><tbody>'+detail+'</tbody></table></div>'+skipped+'</section>'+
    '<div class="method"><b>如何读这份报告</b><p>使用'+(mix?'分离后的人声':'清唱或独奏音轨')+'，每首歌等权。只描述这次选择的歌曲，未使用播放次数、听歌历史或其他听众数据。'+
    '短句相似不能证明歌曲有关联。合唱、伴奏残留和颤音可能引起八度或分音误差。</p>'+
    '<p>B 版按拍或实际时间对齐同一首歌的不同位置，比较人声走向、节奏和可用伴奏色度。无重复依据时按句界选取。原算法对照按休止、未识别段、空隙和相对长音分句。自动分句可能受换气、漏音影响。相似乐句至少含四音、三个不同音高，整句音程一致、时值和起音间隔的比例接近，每首只计一次。速度需覆盖至少 8 秒和全曲的 30%，且其中至少 60% 集中在候选速度上下 4 BPM 内。— 表示证据不足。</p></div>'
  stopPreview = profilePlayback(root,p.rows,async (file,clip)=>excerptWav(await decodePreview(file),clip))
}

// Keep the report portable. Only the optional listening edition includes
// audio, and only the measured phrase for each distinct example.
async function exportProfile(withAudio,list) {
  const sheet = field('profileSheet').cloneNode(true)
  sheet.querySelectorAll('.sounding,.aligned').forEach(n=>n.classList.remove('sounding','aligned'))
  const status = field('batchStatus')
  const {signal} = list.controller
  const buttons = Array.from(sheet.querySelectorAll('button[data-preview]'))
  const nonce = crypto.randomUUID().replaceAll('-','')
  if (withAudio) {
    const sources = new Map()
    for (const button of buttons) {
      button.setAttribute('aria-pressed','false')
      sources.set(button.dataset.preview,button.dataset)
    }
    const rows = new Set(Array.from(sources.values(),x=>Number(x.row)))
    let done = 0
    for (const index of rows) {
      signal.throwIfAborted()
      status.textContent = '正在截取本地试听片段　'+(++done)+' / '+rows.size
      const decoded = await decodePreview(list.rows[index].file)
      for (const [id,clip] of sources) {
        if (Number(clip.row)!==index) continue
        signal.throwIfAborted()
        const sound = document.createElement('span')
        sound.hidden = true
        sound.id = id
        sound.dataset.src = await new Promise((resolve,reject)=>{
          const reader = new FileReader()
          reader.onload = ()=>resolve(reader.result)
          reader.onerror = ()=>reject(reader.error)
          reader.readAsDataURL(clip.voice ? new Blob([list.rows[index].voices.get(clip.from+':'+clip.to)],
            {type:'audio/wav'}) : excerptWav(decoded,clip))
        })
        sheet.append(sound)
      }
    }
  } else {
    sheet.querySelector('.rateLine').remove()
    sheet.querySelector('#clipInfo').textContent = '简谱按 1 = C4 标注。乐句起止时间对应原始文件，此报告不含音频。'
    const hint = sheet.querySelector('.comparison p')
    if (hint) hint.textContent = '两段乐句以匹配起点为 1，浅绿标出局部匹配。'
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
  const script = withAudio ? '<script nonce="'+nonce+'">('+profilePlayback.toString()+
    ')(document.getElementById("profileSheet"))<'+'/script>' : ''
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; media-src data:; script-src \'nonce-'+nonce+'\'">'+
    '<title>合拍 · 我的听歌偏好</title><style>'+style+'</style></head><body><main>'+
    sheet.outerHTML+'</main>'+script+'</body></html>'
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}))
  link.download = '合拍-我的听歌偏好'+(withAudio?'（含试听）':'')+'.html'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  status.textContent = withAudio ? '已生成带试听版，包含本地音频片段，请留作个人使用。' : '已生成报告，包含文件名和时间点，不含音频。'
}
