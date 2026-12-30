'use strict'
// The same player runs on the analysis page and in self-contained audio reports.
function profilePlayback(root, rows) {
  const player = new Audio()
  let active, url, until
  function stop() {
    player.pause()
    player.removeAttribute('src')
    if (url) URL.revokeObjectURL(url)
    url = null
    active?.setAttribute('aria-pressed','false')
    active = null
  }
  player.ontimeupdate = ()=>{if (player.currentTime>=until) stop()}
  player.onended = stop
  root.onclick = async event=>{
    const button = event.target.closest('button[data-preview]')
    if (!button) return
    const pause = button===active
    stop()
    if (pause) return
    active = button
    button.setAttribute('aria-pressed','true')
    const from = Number(button.dataset.from)
    try {
      if (rows) {
        url = URL.createObjectURL(rows[button.dataset.row].file)
        player.src = url
        player.currentTime = from
      } else {
        player.src = document.getElementById(button.dataset.preview).dataset.src
      }
      until = rows ? from+7 : 7
      await player.play()
    } catch (e) {
      if (active===button && e.name!=='AbortError') {
        stop()
        button.textContent = '无法播放，请核对原文件'
      }
    }
  }
  return ()=>{
    stop()
    root.onclick = null
  }
}

let stopPreview = ()=>{}
function renderProfile(root,p,mix) {
  stopPreview()
  const escape = s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
  const name = row=>escape(row.name.replace(/\.[^.]+$/,'').replace(/^0*(\d+) 曲目 \1$/,'曲目 $1') || row.name)
  const pct = x=>(x*100).toFixed(1)+'%'
  const seconds = x=>x.toFixed(2)+' 秒'
  const count = p.valid.length
  const excluded = p.rows.filter(r=>!r.track || r.track.reason)
  const skipped = excluded.length ? '<details class="omitted"><summary>未计入的 '+excluded.length+' 个文件</summary>'+
    excluded.map(r=>'<p>'+escape(r.name)+' · '+escape(r.error || r.skipped || r.track.reason)+'</p>').join('')+'</details>' : ''
  if (!count) {
    root.innerHTML = '<section class="piece"><h2>还没有足够的旋律数据</h2><p>请检查文件或选择人声更清楚、连续音符更多的录音。</p>'+skipped+'</section>'
    return
  }
  function replay(row,clip,title) {
    const time = stamp(clip.start), from = Math.max(0,clip.start-1.2)
    const key = 'clip-'+row.index+'-'+Math.round(clip.start*1000)
    return '<button class="hear" data-preview="'+key+'" data-row="'+row.index+'" data-from="'+from+
      '" aria-pressed="false" aria-label="试听 '+name(row)+' '+time+'"><span>'+title+'</span><time>'+time+'</time></button>'
  }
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
  const picked = new Map()
  let motif = ''
  let suggestion = ''
  if (p.motif) {
    const m = p.motif
    const words = m.steps.map(x=>(x>0?'升 ':'降 ')+Math.abs(x)+' 个半音').join('，')
    const both = Array.from(m.group.keys()).filter(r=>r.track.holds.length).length
    if (count>=3 && both>count/2) {
      const direction = m.steps.every(x=>x>0) ? '连续向上' : m.steps.every(x=>x<0) ? '连续向下' :
        m.steps[0]>0 ? '先上行再回落' : '先下行再回升'
      suggestion = '<div class="tip"><h3>找相似的歌，可以先听这两处</h3><p>留意四个音'+direction+
        '的走向，再听歌里有没有一串短音之后把声音拖长的地方。这组歌中有 '+both+
        ' 首同时出现过这两种特点，它们可以出现在不同段落。</p></div>'
    }
    const path = [0]
    for (const step of m.steps) path.push(path.at(-1)+step)
    const y = x=>84-65*(x-Math.min(...path))/(Math.max(...path)-Math.min(...path))
    const svg = '<svg viewBox="0 0 276 108" role="img" aria-label="'+words+'">'+
      [20,52,84].map(v=>'<path d="M12 '+v+' H264" stroke="#d6dfce" stroke-dasharray="4 4"/>').join('')+
      '<polyline fill="none" stroke="#1a7258" stroke-width="3" points="'+path.map((v,i)=>(22+76*i)+','+y(v)).join(' ')+'"/>'+
      path.map((v,i)=>'<circle cx="'+(22+76*i)+'" cy="'+y(v)+'" r="7" fill="'+(i===3?'#ed744a':'#164738')+'" stroke="#faf9ef" stroke-width="3"/>').join('')+'</svg>'
    for (const [row,found] of m.group) picked.set(row,{clip:found[0],label:'四音走向'})
    for (const {row,clip} of m.examples) picked.set(row,{clip,label:'四音走向'})
    motif = '<div class="motif"><div><h3>'+m.size+' 首里都有这四个音的走向</h3><p>'+words+'。'+
      '起始音高可以不同。'+(m.error<=.1 ? '下面两处的起音间隔比例也接近。' : '下面两处的节奏有差异。')+
      '</p><div class="plays">'+m.examples.map(x=>replay(x.row,x.clip,name(x.row))).join('')+'</div></div>'+svg+'</div>'
  } else {
    motif = '<p class="subtle">没有找到至少两首都出现、且满足筛选条件的四音走向。</p>'
  }
  const hold = longest ? '<div class="hold"><h3>'+p.holdCount+' 首里出现「短、短、短、长」</h3>'+
    '<p>前三个音各不超过 0.35 秒，第四个音至少 0.60 秒。'+name(p.longest)+' 中找到 '+p.longest.track.holds.length+
    ' 处，下面这处的末音约 '+seconds(longest.sustain)+'。</p>'+replay(p.longest,longest,name(p.longest))+'</div>' :
    '<p>没有检出连续三个短音接长音的片段。</p>'
  const detail = p.valid.map(row=>{
    const t = row.track, small = t.bins[0]+t.bins[1]
    const found = picked.get(row)
    const clip = found?.clip || t.holds[0] || t.phrases[0] || t.example
    const label = found?.label || (t.holds.length ? '短接长' : t.phrases.length ? '连续四音' : '持续音')
    return '<tr><th scope="row">'+name(row)+'</th><td>'+pct(small)+'</td><td>'+seconds(t.spacing)+'</td><td>'+t.holds.length+
      '</td><td>'+(t.bpm ?? '—')+'</td><td>'+pct(t.covered/t.duration)+'</td><td>'+replay(row,clip,label)+'</td></tr>'
  }).join('')
  root.innerHTML = '<section class="cover"><div class="kicker">合拍　 /　我的听歌偏好</div><h1>'+heading+'</h1><p>'+intro+
    '</p><div class="stats">'+[['计入歌曲',count+' / '+p.rows.length+' 首'],['音频总时长',clock(Math.round(p.duration))],['相邻音程',p.pairs.toLocaleString('zh-CN')+' 组']].map(([k,v])=>'<div>'+k+'<strong>'+v+'</strong></div>').join('')+'</div></section>'+
    '<section class="piece"><h2><em>01</em>旋律习惯</h2><div class="movement"><div><strong class="big">'+pct(small)+'</strong><h3>保持同音，或移动一两个半音</h3><p>'+
    (count>1 ? name(p.smooth)+' 里这个比例最高，达到 '+pct(p.smooth.track.bins[0]+p.smooth.track.bins[1])+'。'+
    (p.leaps.track.bins[3] ? name(p.leaps)+' 里跨度至少 5 个半音的比例最高，约 '+pct(p.leaps.track.bins[3])+'。多声部可能放大这个数字。' : '') : '只比较同一段连续发声里的相邻音。')+
    '</p></div><div>'+chart+'</div></div>'+motif+'</section>'+
    '<section class="piece"><h2><em>02</em>节奏与留白</h2><div class="movement"><div><strong class="big">'+seconds(p.spacing)+'</strong>'+
    '<h3>连续发声时，两次起音的典型间隔</h3><p>单个音的典型时长约 '+seconds(p.length)+'。这两项先取每首歌的中位数，再取整组中位数。</p></div>'+hold+
    '</div><p class="subtle">可估速片段占总时长的 '+pct(p.tempoCoverage)+'。'+p.tempoCount+' 首达到下面的速度展示条件。'+
    (p.tempoCoverage<.5?'可用拍点较少，暂不推断整体快慢偏好。':'速度可能存在倍速或半速误差。')+'</p>'+suggestion+'</section>'+
    '<section class="piece"><h2><em>03</em>逐首听一听</h2><p class="subtle" id="clipInfo">时间标在片段起音处，回听从前 1.2 秒开始，最长 7 秒。再点一次可停止。</p>'+
    '<div class="tableWrap"><table><thead><tr><th>歌曲</th><th>同音或小步</th><th>起音间隔</th><th>短接长</th><th>BPM</th><th>估速覆盖</th><th>片段</th></tr></thead><tbody>'+detail+'</tbody></table></div>'+skipped+'</section>'+
    '<div class="method"><b>如何读这份报告</b><p>使用'+(mix?'分离后的人声':'清唱或独奏音轨')+'，每首歌等权。只描述这次选择的歌曲，未使用播放次数、听歌历史或其他听众数据。'+
    '短句相似不能证明歌曲有关联。合唱、伴奏残留和颤音可能引起八度或分音误差。</p>'+
    '<p>跳过短于约 0.12 秒的音。遇休止、未识别段或超过 0.15 秒的空隙即断开。示例不跨越大于 7 半音的跳进。'+
    '四音走向至少含三个不同音高且无相邻同音，每首只计一次。速度需覆盖至少 8 秒和全曲的 30%，且其中至少 60% 集中在候选速度上下 4 BPM 内。— 表示证据不足。</p></div>'
  stopPreview = profilePlayback(root,p.rows)
}

// Keep the report portable. Only the optional listening edition includes
// audio, and only the seven seconds around each distinct example.
async function exportProfile(withAudio,list) {
  const sheet = field('profileSheet').cloneNode(true)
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
      const decoder = new OfflineAudioContext(1,1,22050)
      const decoded = await decoder.decodeAudioData(await list.rows[index].file.arrayBuffer())
      const rate = decoded.sampleRate
      for (const [id,clip] of sources) {
        if (Number(clip.row)!==index) continue
        signal.throwIfAborted()
        const first = Math.floor(Number(clip.from)*rate)
        const samples = new Float32Array(Math.min(7*rate,decoded.length-first))
        for (let c=0;c<decoded.numberOfChannels;c++) {
          const channel = decoded.getChannelData(c)
          for (let i=0;i<samples.length;i++) samples[i]+=channel[first+i]/decoded.numberOfChannels
        }
        const sound = document.createElement('span')
        sound.hidden = true
        sound.id = id
        sound.dataset.src = await new Promise((resolve,reject)=>{
          const reader = new FileReader()
          reader.onload = ()=>resolve(reader.result)
          reader.onerror = ()=>reject(reader.error)
          reader.readAsDataURL(new Blob([pcmWav(samples,rate)],{type:'audio/wav'}))
        })
        sheet.append(sound)
      }
    }
  } else {
    sheet.querySelector('#clipInfo').textContent = '片段时间对应原始文件，此报告不包含音频。'
    for (const button of buttons) {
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
