import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {readFile,readdir} from 'node:fs/promises'
import {basename,extname,isAbsolute,join,relative,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildFingerprints,config} from '../../src/fingerprint.mjs'

async function json(file) {
  return JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
}
async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
function link(dest,path) {
  const url = relative(dest,path)
  return isAbsolute(url) ? pathToFileURL(path).href : url.split(sep).map(encodeURIComponent).join('/')
}

export function workKey({workId,title,id}) {
  if (workId != null && String(workId).trim()) return 'id:'+String(workId).trim()
  const normalized = title.normalize('NFKC').toLowerCase().split(' · ')[0].replace(/\([^)]*\)/g,'').replace(/\s/g,'')
  return 'title:'+(normalized || id)
}

export async function library({root,audio,manifest,dest,limit}) {
  const files = (await readdir(audio)).filter(f => /\.(mp3|wav|flac|aac|m4a|ogg)$/i.test(f)).sort()
  const rows = manifest ? (await json(manifest)).rows : files.map(file => ({id:basename(file,extname(file)),file}))
  if (!Array.isArray(rows)) throw Error('清单缺少 rows 数组')
  const seen = new Set(), skipped = [], tracks = []
  let processed = 0
  for (const row of rows) {
    if (processed >= limit) break
    const id = String(row.id), title = String(row.title || id), artist = String(row.artist || '')
    const name = files.find(f => row.file ? f === row.file : basename(f,extname(f)) === id)
    if (!name) { skipped.push({id,reason:'缺少本机录音'}); continue }
    processed++
    try {
      const path = join(audio,name), key = await digest(path)
      if (seen.has(key)) { skipped.push({id,reason:'重复录音'}); continue }
      const input = await json(join(root,'phrase-features',key+'.json'))
      if (input.version !== 1) throw Error('特征版本不匹配')
      const fp = buildFingerprints(input)
      if (!fp.triples.length || fp.notes.length < config.minNotes) throw Error('有效音符或指纹不足')
      seen.add(key)
      tracks.push({id,title,artist,key,work:workKey({workId:row.workId,title,id}),src:link(dest,path),
        duration:input.duration,noteCount:fp.notes.length,fingerprints:fp.triples.length,fp})
    } catch (error) {
      const reason = error.code === 'ENOENT' ? '缺少特征缓存或录音' :
        error instanceof SyntaxError ? '缓存格式错误' : error.message
      skipped.push({id,reason})
    }
  }
  return {rows:rows.length,processed,tracks,skipped}
}
