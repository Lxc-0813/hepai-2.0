// Only keep playlist metadata. Do not persist response URLs, user profiles or credentials.
function playlistCsv(text) {
  const rows = []
  let fields = [], value = '', quoted = false
  const sep = text.split(/\r?\n/,1)[0].includes('\t') ? '\t' : ','
  for (let i=0;i<=text.length;i++) {
    const ch = text[i] ?? '\n'
    if (ch==='"') {
      if (quoted && text[i+1]==='"') {value+='"'; i++}
      else quoted=!quoted
    } else if (!quoted && (ch===sep || ch==='\n' || ch==='\r')) {
      fields.push(value.trim())
      value=''
      if (ch===sep) continue
      if (fields.some(Boolean)) rows.push(fields)
      fields=[]
      if (ch==='\r' && text[i+1]==='\n') i++
    } else value+=ch
  }
  if (quoted) throw Error('CSV 中有未闭合的引号。')
  const keys = rows.shift()?.map(k=>k.toLowerCase()) ?? []
  return rows.map((row,i)=>{
    if (row.length!==keys.length) throw Error('请检查 CSV 第 '+(i+2)+' 行的列数或引号。')
    return Object.fromEntries(keys.map((key,k)=>[key,row[k]]))
  })
}

function parsePlaylist(input) {
  if (typeof input==='string') {
    const text = input.trim()
    try {input = /^[\[{]/.test(text) ? JSON.parse(text) : playlistCsv(text)}
    catch (e) {throw Error(e instanceof SyntaxError ? 'JSON 格式有误。' : e.message)}
  }
  const list = input?.playlist ?? input?.result ?? input
  const clean = x => typeof x==='string' || typeof x==='number' ? String(x).trim() : ''
  const entry = obj=>{
    const t = obj ?? {}
    const artists = t.artist ?? t.artist_names ?? t.artists ?? t.ar ?? t['歌手'] ?? t['艺术家']
    const album = t.album ?? t.al ?? t.album_name ?? t['专辑']
    const id = clean(t.id ?? t.songId ?? t.songid ?? t.netease_song_id ?? t.song_id ?? t['歌曲id'] ?? t['歌曲ID'] ?? t['网易云歌曲ID'] ?? t['网易云歌曲id'])
    const title = clean(t.title ?? t.name ?? t.song_name ?? t['歌名'] ?? t['歌曲名'] ?? t['歌曲名称'])
    return {id,title,artist:Array.isArray(artists) ? artists.map(a=>clean(a?.name ?? a)).join(' / ') : clean(artists),
      album:clean(album?.name ?? album),version:clean(t.version ?? t['版本']),
      duration:clean(t.duration ?? t.duration_ms ?? t.dt ?? t['时长']),
      status:clean(t.status ?? t['状态']) || (!title ? '信息缺失' : '')}
  }
  const tracks = Array.isArray(list) ? list :
    list?.tracks ?? list?.songs ?? list?.rows ?? input?.tracks ?? input?.songs ?? input?.rows
  let rows = Array.isArray(tracks) ? tracks.map(entry) : []
  if (Array.isArray(list?.trackIds) && list.trackIds.length) {
    const details = new Map(rows.filter(x=>x.id).map(x=>[x.id,x]))
    rows = list.trackIds.map(x=>{
      const id=clean(x?.id ?? x)
      return details.get(id) ?? entry({id})
    })
  }
  if (!rows.some(r=>r.id || r.title)) throw Error('清单为空或找不到歌名、歌曲 ID。请检查导出格式。')
  const total = Number(list.trackCount ?? list.expected ?? input.expected ?? input.track_count)
  const expected = Number.isSafeInteger(total) && total>0 ? total : null
  return {name:clean(list.name ?? tracks?.[0]?.playlist_name), expected, rows}
}

// Filename matching proposes candidates only. An explicit review is required.
function fileCandidates(rows,files) {
  const normalize = s=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
  const index = new Map()
  files.forEach((file,i)=>{
    const key = normalize(file.name.replace(/\.[^.]+$/,''))
    if (/\[试听\]$/.test(key)) return
    // Yun renumbers its output after filtering. Never use that number as
    // an ID or position. Only strip it from an artist - title filename.
    const bare=key.replace(/^\d+ - (?=.+ - .+)/,'')
    for (const candidate of new Set([key,bare])) {
      if (!index.has(candidate)) index.set(candidate,[])
      index.get(candidate).push(i)
    }
  })
  const owners=new Map()
  const choices=rows.map(r=>{
    const names = r.title ? [r.title] : []
    if (r.artist && r.title) {
      names.unshift(r.artist+' - '+r.title,r.title+' - '+r.artist)
      if (r.artist.includes(' / ')) names.push(r.artist.split(' / ')[0]+' - '+r.title)
    }
    if (r.id) names.unshift(r.id)
    const found = new Set(names.flatMap(n=>index.get(normalize(n)) || []))
    for (const file of found) {
      if (!owners.has(file)) owners.set(file,new Set())
      owners.get(file).add(r.id || JSON.stringify([r.title,r.artist,r.version,r.album]))
    }
    return {file:found.size===1 ? [...found][0] : -1, ambiguous:found.size>1}
  })
  // The opposite ambiguity also matters: one title-only file can fit
  // several editions. Leave them unassigned until someone checks the audio.
  return choices.map(c=>c.file>=0 && owners.get(c.file).size>1 ? {file:-1,ambiguous:true} : c)
}

function playlistMetrics(manifest,rows) {
  const identified = manifest.rows.filter(r=>r.title && r.id).length
  const readable = rows.filter(r=>r.track || r.duplicate).length
  const usable = rows.filter(r=>r.track && !r.track.reason || r.duplicate?.track && !r.duplicate.track.reason).length
  return {total:Math.max(manifest.expected||0,manifest.rows.length),identified,readable,usable}
}

if (typeof module!=='undefined') module.exports = {parsePlaylist,fileCandidates,playlistMetrics}
