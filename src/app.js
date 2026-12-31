'use strict'
const field = id => document.getElementById(id)
const canvas = document.querySelector('#chart canvas')
const overview = document.querySelector('#overview canvas')
const audio = document.querySelector('#report audio')
const file = field('file')
const start = field('start')
let token = 0, worker, report, tracks = {}, pages = [], pageIndex = -1, events = []
let animation, selected, switching = false
const clock = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)]
  .map(x => String(x).padStart(2, '0')).join(':')

for (let r = 90; r <= 204; r += 5) {
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  ring.setAttribute('cx', 220)
  ring.setAttribute('cy', 220)
  ring.setAttribute('r', r)
  field('rings').append(ring)
}

for (const [i, name] of ['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'].entries())
  field('key').add(new Option(name,i))

function clearTrack() {
  token++
  worker?.terminate()
  worker = report = null
  cancelAnimationFrame(animation)
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  for (const url of Object.values(tracks)) URL.revokeObjectURL(url)
  tracks = {}
  pages = []; events = []; pageIndex = -1
  switching = false
  field('key').value = '0'
  field('review').open = false
  field('reference').value = ''
  field('compare').disabled = false
  field('issues').hidden = true
  field('issue').replaceChildren()
  field('metrics').replaceChildren()
  field('report').hidden = field('result').hidden = true
  for (const key of ['duration','coverage','range','tempo','timing','score','moments','name','status','interval'])
    field(key).replaceChildren()
  for (const plot of [canvas,overview]) plot.getContext('2d').clearRect(0, 0, plot.width, plot.height)
  field('jump').onclick = null
  field('chordJump').onclick = null
  field('chordText').textContent = ''
  document.body.classList.remove('busy')
  start.hidden = false
  file.value = ''
}

function fail(message) {
  clearTrack()
  field('status').textContent = message
}
function stage(message, amount) {
  field('status').textContent = message
  field('progress').hidden = false
  field('progress').value = amount
}

async function processAudio({data:{channels, assets, pulses, band, summaryOnly}}) {
  try {
    if (assets) {
      const predict = await createSeparator(assets)
      const {voice, backing} = await separate(channels, predict, progress => self.postMessage({progress}))
      const vocals = pcmWav(voice), accompaniment = summaryOnly ? null : pcmWav(backing)
      const hits = backingPulses(backing)
      self.postMessage({vocals,accompaniment,pulses:hits,band:arrangement(backing,hits)},accompaniment ? [vocals,accompaniment] : [vocals])
    } else {
      const result = analyzePitch(channels[0], progress => self.postMessage({progress}), pulses !== undefined)
      const events = transcribe(result, notes=>estimateRhythm(notes,result.duration,pulses))
      result.rhythm = estimateRhythm(events, result.duration, pulses)
      if (band) result.band = {...band,accents:beatAccents(pulses,result.rhythm)}
      delete result.levels
      if (summaryOnly) {
        const track=profileTrack({...result,events})
        // Keep only eligible, already bounded vocal excerpts. Never put
        // audio in the statistics object that is used for comparison.
        const voices=new Map()
        if (band && !track.reason) {
          // Bound retained PCM across a playlist. All remaining clips
          // are still playable from the original file on demand.
          let budget=48*12000
          const excerpts=track.passages.flatMap(x=>[x,...x.repeats])
          for (const clip of [...excerpts,track.example,...track.phrases,...track.holds]) {
            if (!clip || clip.notes.length<2) continue
            const key=clip.start+':'+clip.end
            if (voices.has(key)) continue
            const data=channels[0].subarray(Math.round(clip.start*12000),Math.round(clip.end*12000))
            if (data.length>budget) continue
            budget-=data.length
            voices.set(key,pcmWav(data,12000))
          }
        }
        self.postMessage({track,voices},Array.from(voices.values()))
      } else self.postMessage({result,events},[result.freq.buffer,result.quiet.buffer])
    }
  } catch (error) {
    self.postMessage({error:String(error)})
  }
}

function audioWorker() {
  const code = [createSeparator, separate, pcmWav, analyzePitch, articulate, transcribe,
    backingPulses, estimateRhythm, arrangement, beatAccents,
    profileMedian, segmentPhrases, repetitionPhrases, profileTrack, processAudio]
    .map(fn => fn.toString()).join('\n') + '\nself.onmessage=processAudio'
  const url = URL.createObjectURL(new Blob([code],{type:'text/javascript'}))
  try { return new Worker(url) } finally { URL.revokeObjectURL(url) }
}

function run(channels, mix, current, pulses, band) {
  worker = audioWorker()
  const workerFail = error => {
    if (current !== token) return
    console.error(error)
    fail(mix ? '分离失败，未使用原曲代替人声。请用新版桌面 Chrome 或 Edge 打开离线版。'
      : '音高分析未完成，请尝试较短的音频。')
  }
  worker.onerror = workerFail
  worker.onmessage = async ({data}) => {
    if (current !== token) return
    if (data.error) return workerFail(data.error)
    if (data.progress !== undefined) {
      const percent = Math.round(data.progress * 100)
      if (mix) stage('正在分离人声与伴奏　'+percent+'%', 5 + percent*.72)
      else stage('正在提取旋律　'+percent+'%', tracks.voice ? 80+percent*.2 : 5+percent*.95)
      return
    }
    worker.terminate()
    worker = null
    if (mix) {
      try {
        stage('分离完成，正在读取人声轨…',79)
        const vocal = new Blob([data.vocals],{type:'audio/wav'})
        tracks.voice = URL.createObjectURL(vocal)
        tracks.backing = URL.createObjectURL(new Blob([data.accompaniment],{type:'audio/wav'}))
        // Only the separated voice is resampled for pitch and numbered notation.
        const decoded = await new OfflineAudioContext(1,1,12000).decodeAudioData(data.vocals)
        if (current === token) run([decoded.getChannelData(0).slice()], false, current, data.pulses, data.band)
      } catch (error) { workerFail(error) }
      return
    }
    report = data.result
    events = data.events
    selectTrack('mix')
    display()
  }
  worker.postMessage({channels,pulses,band,assets:mix ? window.models : null},channels.map(c => c.buffer))
}

async function decodeChannels(bytes, mix) {
  const decoder = new OfflineAudioContext(1,1,mix ? 44100 : 12000)
  const decoded = await decoder.decodeAudioData(bytes)
  if (decoded.duration < .15 || decoded.duration > 600) throw new RangeError('请选择 0.15 秒到 10 分钟的音频。')
  const channels = [decoded.getChannelData(0).slice()]
  if (mix && decoded.numberOfChannels > 1) channels.push(decoded.getChannelData(1).slice())
  if (!mix && decoded.numberOfChannels > 1) {
    for (let c = 1; c < decoded.numberOfChannels; c++) {
      const extra = decoded.getChannelData(c)
      for (let i=0; i<extra.length; i++) channels[0][i] += extra[i]
    }
    for (let i=0; i<channels[0].length; i++) channels[0][i] /= decoded.numberOfChannels
  }
  return channels
}

async function loadTrack(input) {
  if (!input) return
  clearTrack()
  const current = token
  const mix = document.querySelector('[name=mode]:checked').value === 'mix'
  if (mix && !window.models) return fail('尚未加载分离模型。请使用打包后的离线版，或在项目目录运行 node scripts/pack.mjs。')
  if (input.size > 80e6) return fail('文件超过 80 MB，请选较短的音频。')
  document.body.classList.add('busy')
  field('name').textContent = input.name
  field('report').hidden = false
  start.hidden = true
  stage('正在本地解码…',1)
  try {
    const channels = await decodeChannels(await input.arrayBuffer(),mix)
    if (current !== token) return
    tracks.mix = URL.createObjectURL(input)
    stage(mix?'正在加载本地人声模型…':'正在提取旋律…',5)
    run(channels,mix,current)
  } catch (error) {
    if (current === token) fail(error instanceof RangeError ? error.message : '无法读取这段音频，请检查文件或改用标准 WAV 格式。')
  }
}

function display() {
  const {coverage, duration, low, high, highlights} = report
  field('status').textContent = coverage < .15 ? '稳定音高较少。请检查人声是否清晰，或用清唱模式重试。' : ''
  field('progress').hidden = true
  field('result').hidden = false
  field('stems').hidden = !tracks.voice
  field('trackTitle').textContent = tracks.voice ? '人声音高轨迹与简谱' : '音高轨迹与简谱'
  const firstNote = events.find(e=>e.pitch !== null)
  field('jump').hidden = !firstNote
  field('jump').onclick = () => seek(firstNote.start)
  field('duration').textContent = duration < 1 ? duration.toFixed(2)+' 秒' : clock(duration)
  field('coverage').textContent = (coverage * 100).toFixed(1) + '%'
  field('range').textContent = low ? Math.round(low) + '–' + Math.round(high) + ' Hz' : '未识别'
  field('beatHint').hidden = !report.rhythm.segments.length
  const band = report.band
  field('chords').hidden = !band
  if (band) {
    const where = band.clip.map(c=>c.name+(c.degree?' ('+c.degree+')':'')).join(' → ')
    field('chordText').textContent = '三和弦候选覆盖 '+(100*band.coverage).toFixed(1)+'%。'+
      (band.key ? '估计调性 '+band.key.name+'。' : '调性待确认。')+
      (where || '没有足够连续的和弦可供对照。')
    field('chordJump').hidden = !band.clip.length
    field('chordJump').onclick = ()=>{
      selectTrack('backing')
      seek(band.clip[0].start)
    }
  }
  for (const {change, time} of highlights) {
    const button = document.createElement('button')
    button.textContent = clock(time) + (change > 0 ? '　↗ 升高约 ' : '　↘ 降低约 ') +
      Math.round(Math.abs(change)) + ' 个半音'
    button.onclick = () => seek(Math.max(0, time - 1.5))
    field('moments').append(button)
  }
  if (!highlights.length)
    field('moments').textContent = '没有找到足够稳定、变化明显的片段。'
  layout()
}

function layout() {
  if (!report) return
  pages = scorePages(events, report.duration, canvas.clientWidth)
  field('overview').hidden = field('summary').hidden = pages.length <= 1
  if (pages.length > 1) drawOverview()
  pageIndex = -1
  sync(audio.currentTime)
}

function drawOverview() {
  const {freq,duration,step,offset} = report
  const ratio = window.devicePixelRatio || 1
  const width = overview.clientWidth, height = overview.clientHeight
  overview.width = width * ratio
  overview.height = height * ratio
  const ctx = overview.getContext('2d')
  ctx.scale(ratio,ratio)
  ctx.strokeStyle = '#47806b'
  ctx.lineWidth = 1.6
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (let i=0;i<freq.length;i++) {
    if (!freq[i]) continue
    const x = width * (i*step+offset) / duration
    const y = 3 + (height-6)*Math.log(1000/freq[i])/Math.log(1000/75)
    if (!freq[i-1] || Math.abs(Math.log2(freq[i]/freq[i-1])) > .35) ctx.moveTo(x,y)
    ctx.lineTo(x,y)
  }
  ctx.stroke()
}

function beatLabel(event) {
  if (event.beats === undefined) return ''
  const rounded = Math.round(event.beats * 4) / 4
  return (rounded || event.beats.toFixed(2)) + ' 拍'
}

function draw() {
  const {freq, step, offset} = report
  const {start,end,items} = pages[pageIndex]
  const duration = end-start
  field('window').style.left = 100 * start/report.duration + '%'
  field('window').style.width = 100 * duration/report.duration + '%'
  field('interval').textContent = stamp(start)+' – '+stamp(end)
  field('prev').disabled = pageIndex === 0
  field('next').disabled = pageIndex === pages.length-1
  const width = canvas.clientWidth, height = canvas.clientHeight
  const ratio = window.devicePixelRatio || 1
  canvas.width = width * ratio
  canvas.height = height * ratio
  const ctx = canvas.getContext('2d')
  ctx.scale(ratio, ratio)
  ctx.font = '12px monospace'
  const y = hz => 16 + (height - 52) * Math.log(1000 / hz) / Math.log(1000 / 75)
  ctx.save()
  ctx.strokeStyle = '#90b5a3'
  ctx.setLineDash([3,4])
  ctx.beginPath()
  for (const time of report.rhythm.beats) {
    if (time < start || time >= end) continue
    const x = width * (time-start) / duration
    ctx.moveTo(x,0)
    ctx.lineTo(x,height-24)
  }
  ctx.stroke()
  ctx.restore()
  for (const hz of [100, 200, 400, 800]) {
    ctx.fillStyle = '#d8e6dd'
    ctx.fillRect(0, y(hz), width, 1)
    ctx.fillStyle = '#4b655b'
    ctx.fillText(hz + ' Hz', 6, y(hz) - 4)
  }
  const ticks = Math.min(6,Math.max(2, Math.floor(width / 100)))
  for (let i = 0; i <= ticks; i++) {
    ctx.textAlign = i === 0 ? 'left' : i === ticks ? 'right' : 'center'
    ctx.fillText(stamp(start+duration*i/ticks), 5 + (width - 10) * i / ticks, height - 8)
  }
  ctx.strokeStyle = '#187050'
  ctx.lineWidth = 2.5
  ctx.lineCap = 'round'
  ctx.beginPath()
  const from = Math.max(0,Math.floor((start-offset)/step))
  for (let i = from; i < freq.length && i*step+offset < end+step; i++) {
    if (!freq[i]) continue
    const x = width * (i * step + offset - start) / duration
    if (i === from || !freq[i-1] || Math.abs(Math.log2(freq[i]/freq[i-1])) > .35) ctx.moveTo(x, y(freq[i]))
    ctx.lineTo(x, y(freq[i]))
  }
  ctx.stroke()
  const score = field('score')
  score.replaceChildren()
  items.forEach(event => {
    const button = document.createElement('button')
    const left = Math.max(start,event.start)
    button.style.left = (left-start)*100/duration + '%'
    button.style.width = (Math.min(end,event.end)-left)*100/duration + '%'
    let text
    if (event.pitch === null) {
      button.textContent = event.rest ? '0' : '?'
      button.className = 'gap'
      text = event.rest ? '静音' : '音高不确定'
    } else {
      const {symbol,octave} = numberLabel(event.pitch, Number(field('key').value))
      const dots = Array(Math.abs(octave)).fill('•').join('\n')
      const note = document.createElement('b')
      note.textContent = symbol.slice(-1)
      if (symbol.length > 1) {
        const sharp = document.createElement('sup')
        sharp.textContent = '♯'
        note.prepend(sharp)
      }
      if (dots) {
        const mark = document.createElement('i')
        mark.className = octave>0?'up':'down'
        mark.textContent = dots
        note.append(mark)
      }
      button.append(note)
      text = symbol + (octave ? ' '+(octave>0?'高':'低')+Math.abs(octave)+'个八度' : '')
    }
    const beats = beatLabel(event)
    if (beats && (Math.min(end,event.end)-left)*width/duration >= 50) {
      const label = document.createElement('span')
      label.textContent = beats
      button.append(label)
    }
    button.title = event.start.toFixed(2)+' 秒起 · '+text+' · '+(event.end-event.start).toFixed(2)+' 秒'+
      (beats ? ' ≈ '+beats : '')
    button.setAttribute('aria-label',button.title)
    button.onclick = e => {e.stopPropagation();seek(left)}
    score.append(button)
  })
}

function stamp(time) {
  const t = Math.round(time*10)
  return clock(t/10)+'.'+t%10
}
function sync(time) {
  if (!report || !pages.length) return
  let part = pages[pageIndex]
  if (!part || time < part.start || (time >= part.end && pageIndex < pages.length-1)) {
    const index = pages.findIndex(p => time < p.end)
    pageIndex = index < 0 ? pages.length-1 : index
    draw()
    part = pages[pageIndex]
  }
  field('marker').style.left = Math.max(0,Math.min(100,100*(time-part.start)/(part.end-part.start)))+'%'
  const segment = report.rhythm.segments.find(s => s.start <= time && time < s.end)
  const tempo = segment ? segment.bpm+' BPM' : '未确定'
  const source = segment ? segment.source+'估速' : '局部估速'
  if (field('tempo').textContent !== tempo) field('tempo').textContent = tempo
  if (field('source').textContent !== source) field('source').textContent = source
  let timing = ''
  Array.from(field('score').children).forEach((node,i)=>{
    const n = part.items[i]
    const active = time >= n.start && time < n.end
    node.classList.toggle('active', active)
    if (active) timing = node.title
  })
  if (field('timing').textContent !== timing) field('timing').textContent = timing
}
function tick() {
  cancelAnimationFrame(animation)
  if (!report || switching) return
  sync(audio.currentTime)
  if (!audio.paused) animation = requestAnimationFrame(tick)
}
async function seek(time, play=true) {
  const current = token, track = selected
  try {
    audio.currentTime = time
    sync(time)
    if (play) await audio.play()
  } catch (err) {
    if (current === token && track === selected && err.name !== 'AbortError')
      field('status').textContent = '无法自动回听，请使用播放器的播放按钮。'
  }
}
function selectTrack(track) {
  if (!tracks[track] || audio.getAttribute('src') === tracks[track]) return
  const time = audio.currentTime, play = !audio.paused
  selected = track
  switching = true
  audio.src = tracks[track]
  audio.currentTime = time
  audio.onloadedmetadata = () => {
    switching = false
    tick()
  }
  document.querySelectorAll('[data-track]').forEach(b => b.setAttribute('aria-pressed', b.dataset.track === track))
  if (play) seek(time)
}
for (const button of document.querySelectorAll('[data-track]'))
  button.onclick = () => selectTrack(button.dataset.track)
audio.onplay = audio.onpause = audio.onseeked = audio.ontimeupdate = tick
field('prev').onclick = () => seek(pages[pageIndex-1].start, !audio.paused)
field('next').onclick = () => seek(pages[pageIndex+1].start, !audio.paused)
field('key').onchange = () => {draw();tick()}
overview.onclick = e => seek(report.duration * e.offsetX / overview.clientWidth)
field('chart').onclick = e => {
  const rect = canvas.getBoundingClientRect()
  const {start,end} = pages[pageIndex]
  seek(start+(e.clientX-rect.left)/rect.width*(end-start))
}
window.addEventListener('resize',layout)
if (!window.models) {
  const mixMode = document.querySelector('[value=mix]')
  mixMode.disabled = true
  document.querySelector('[value=solo]').checked = true
  field('status').textContent = '当前仅支持清唱或独奏。运行 node scripts/pack.mjs 生成带人声分离模型的离线版。'
}
field('choose').onclick = () => file.click()
field('compare').onclick = () => field('reference').click()
field('replay').onclick = () => seek(Math.max(0, Number(field('issue').value)-.6))
field('reference').onchange = async () => {
  const input = field('reference').files[0], current = token
  if (!input || !report) return
  field('reference').value = ''
  field('compare').disabled = true
  field('issues').hidden = true
  field('issue').replaceChildren()
  const metrics = field('metrics')
  metrics.textContent = '正在核对参考谱…'
  try {
    if (input.size > 2e6) throw Error('参考谱文件超过 2 MB。')
    const content = await input.text()
    if (current !== token) return
    const r = evaluateScore(events, JSON.parse(content), report.duration)
    const percent = n => n === null ? '—' : (100*n).toFixed(1)+'%'
    const repeated = r.repeats ? percent(1-r.missed/r.repeats)+'（'+(r.repeats-r.missed)+'/'+r.repeats+'）' : '—'
    metrics.textContent = [
      '参考 '+r.expected+' 个音符，识别 '+r.predicted+' 个，匹配 '+r.count+' 个。',
      '连续同音召回率 '+repeated+'　漏分候选 '+r.missed+'　误切候选 '+r.extra,
      '精确率 '+percent(r.precision)+'　召回率 '+percent(r.recall)+'　起音 F1 '+percent(r.f1)+'　含收音 F1 '+percent(r.offsetF1)
    ].join('\n')
    for (const item of r.issues)
      field('issue').add(new Option(item.time.toFixed(2)+' 秒 · '+item.label, item.time))
    field('issues').hidden = !r.issues.length
  } catch (error) {
    if (current === token)
      metrics.textContent = error instanceof SyntaxError ? '无法解析 JSON，请检查参考谱格式。' : error.message
  } finally {
    if (current === token) field('compare').disabled = false
  }
}
field('clear').onclick = clearTrack
file.onchange = () => file.files.length > 1 ? loadPlaylist(file.files) : loadTrack(file.files[0])
start.ondragover = e => {e.preventDefault(); start.classList.add('over')}
start.ondragleave = () => start.classList.remove('over')
start.ondrop = e => {
  e.preventDefault()
  start.classList.remove('over')
  if (e.dataTransfer.files.length > 1) loadPlaylist(e.dataTransfer.files)
  else loadTrack(e.dataTransfer.files[0])
}
