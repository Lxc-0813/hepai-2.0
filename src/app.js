'use strict'
const field = id => document.getElementById(id)
const canvas = document.querySelector('canvas')
const audio = document.querySelector('audio')
const file = field('file')
const start = field('start')
let token = 0, worker, report, playbackUrl
const clock = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)]
  .map(x => String(x).padStart(2, '0')).join(':')

for (let r = 90; r <= 204; r += 5) {
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  ring.setAttribute('cx', 220)
  ring.setAttribute('cy', 220)
  ring.setAttribute('r', r)
  field('rings').append(ring)
}

function clearTrack() {
  token++
  worker?.terminate()
  worker = report = null
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
  if (playbackUrl) URL.revokeObjectURL(playbackUrl)
  playbackUrl = null
  field('report').hidden = field('result').hidden = true
  field('moments').replaceChildren()
  for (const key of ['duration','coverage','range']) field(key).textContent = ''
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height)
  field('name').textContent = field('status').textContent = ''
  start.hidden = false
  file.value = ''
}

function fail(message) {
  clearTrack()
  field('status').textContent = message
}

async function loadTrack(input) {
  if (!input) return
  clearTrack()
  const current = token
  if (input.size > 80e6) return fail('文件超过 80 MB，请选较短的音频。')
  field('name').textContent = input.name
  field('report').hidden = false
  start.hidden = true
  field('status').textContent = '正在本地解码…'
  try {
    const decoder = new OfflineAudioContext(1, 1, 12000)
    const decoded = await decoder.decodeAudioData(await input.arrayBuffer())
    if (current !== token) return
    if (decoded.duration < .15 || decoded.duration > 600)
      return fail('请选择 0.15 秒到 10 分钟的音频。')
    const mono = new Float32Array(decoded.length)
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const channel = decoded.getChannelData(c)
      for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / decoded.numberOfChannels
    }
    // Blob worker also runs when index.html is opened directly from disk.
    const code = analyzePitch.toString() +
      '\nself.onmessage = e => { const data = analyzePitch(e.data, progress => self.postMessage({progress})); self.postMessage({data}, [data.freq.buffer]) }'
    const url = URL.createObjectURL(new Blob([code], {type:'text/javascript'}))
    try { worker = new Worker(url) } finally { URL.revokeObjectURL(url) }
    worker.onerror = () => {
      if (token === current) fail('分析未完成，请尝试较短的 WAV 文件。')
    }
    worker.onmessage = ({data}) => {
      if (current !== token) return
      if (!data.data) {
        field('status').textContent = '正在分析音高　' + Math.round(100 * data.progress) + '%'
        return
      }
      worker.terminate()
      worker = null
      report = data.data
      playbackUrl = URL.createObjectURL(input)
      audio.src = playbackUrl
      display()
    }
    worker.postMessage(mono, [mono.buffer])
  } catch {
    if (current === token) fail('无法读取这段音频，请检查文件或改用标准 WAV 格式。')
  }
}

function display() {
  const {coverage, duration, low, high, highlights} = report
  field('status').textContent = coverage < .15 ? '稳定音高较少，建议换用更清晰的哼唱或独奏。' : ''
  field('result').hidden = false
  field('duration').textContent = duration < 1 ? duration.toFixed(2) + ' 秒' : clock(duration)
  field('coverage').textContent = (coverage * 100).toFixed(1) + '%'
  field('range').textContent = low ? Math.round(low) + '–' + Math.round(high) + ' Hz' : '未识别'
  for (const {change, time} of highlights) {
    const button = document.createElement('button')
    button.textContent = clock(time) + (change > 0 ? '　↗ 升高约 ' : '　↘ 降低约 ') +
      Math.round(Math.abs(change)) + ' 个半音'
    button.onclick = () => seek(Math.max(0, time - 1.5))
    field('moments').append(button)
  }
  if (!highlights.length)
    field('moments').textContent = '没有找到足够稳定、变化明显的片段。'
  field('marker').style.left = '0'
  draw()
}

function draw() {
  if (!report) return
  const {freq, duration, step, offset} = report
  const width = canvas.clientWidth, height = canvas.clientHeight
  const ratio = window.devicePixelRatio || 1
  canvas.width = width * ratio
  canvas.height = height * ratio
  const ctx = canvas.getContext('2d')
  ctx.scale(ratio, ratio)
  ctx.font = '12px monospace'
  ctx.fillStyle = '#4b655b'
  const y = hz => 16 + (height - 52) * Math.log(1000 / hz) / Math.log(1000 / 75)
  for (const hz of [100, 200, 400, 800]) {
    ctx.fillStyle = '#d8e6dd'
    ctx.fillRect(0, y(hz), width, 1)
    ctx.fillStyle = '#4b655b'
    ctx.fillText(hz + ' Hz', 6, y(hz) - 4)
  }
  const ticks = width < 480 ? 3 : 6
  for (let i = 0; i <= ticks; i++) {
    ctx.textAlign = i === 0 ? 'left' : i === ticks ? 'right' : 'center'
    const time = duration * i / ticks
    ctx.fillText(duration < 10 ? time.toFixed(1) + 's' : clock(time), 5 + (width - 10) * i / ticks, height - 8)
  }
  ctx.strokeStyle = '#187050'
  ctx.lineWidth = 2.5
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (let i = 0; i < freq.length; i++) {
    if (!freq[i]) continue
    const x = width * (i * step + offset) / duration
    if (!freq[i-1] || Math.abs(Math.log2(freq[i]/freq[i-1])) > .35) ctx.moveTo(x, y(freq[i]))
    ctx.lineTo(x, y(freq[i]))
  }
  ctx.stroke()
}

async function seek(time) {
  const current = token
  try {
    audio.currentTime = time
    await audio.play()
  } catch {
    if (current === token) field('status').textContent = '无法自动回听，请使用播放器的播放按钮。'
  }
}
audio.ontimeupdate = () => {
  if (report) field('marker').style.left = Math.min(100, 100 * audio.currentTime / report.duration) + '%'
}
canvas.onclick = e => seek(report.duration * e.offsetX / canvas.clientWidth)
window.addEventListener('resize', draw)
field('choose').onclick = () => file.click()
field('clear').onclick = clearTrack
file.onchange = () => loadTrack(file.files[0])
start.ondragover = e => {e.preventDefault(); start.classList.add('over')}
start.ondragleave = () => start.classList.remove('over')
start.ondrop = e => {
  e.preventDefault()
  start.classList.remove('over')
  loadTrack(e.dataTransfer.files[0])
}
