import {mkdir,writeFile,readFile,lstat,link,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Unavailable,maxAudio,audioType,downloadOriginal} from './source.mjs'

export const validId=id=>typeof id==='string' && /^[1-9]\d{0,18}$/.test(id)
const formats=['mp3','flac','m4a','wav','ogg']

// A hand-copied file may be used for analysis, but must not be deleted
// as a download. A receipt follows the identity of the file we published.
const identity=s=>[s.dev,s.ino,s.birthtimeNs,s.mtimeNs,s.size].join(':')
export async function downloadStamp(path,info) {
  const marker=await lstat(path+'.hepai',{bigint:true}).catch(e=>{if(e.code!=='ENOENT') throw e})
  if (!marker?.isFile() || marker.size>256n) return false
  return await readFile(path+'.hepai','utf8')===identity(info)
}

export function createLibrary(folder,download=downloadOriginal) {
  async function cached(id) {
    for (const ext of formats) {
      const path=join(folder,id+'.'+ext)
      const stats=await lstat(path).catch(e=>{if(e.code!=='ENOENT') throw e})
      if (!stats) continue
      if (!stats.isFile() || stats.size>maxAudio || !stats.size)
        throw new Unavailable('本地文件无效或过大，请核对缓存')
      const bytes=await readFile(path)
      audioType(bytes)
      return {bytes,ext,source:'cache'}
    }
  }
  return async function obtain(job,index,signal,cacheOnly=false) {
    signal.throwIfAborted()
    const row=job.manifest.rows[index]
    if (!validId(row?.id)) throw new Unavailable('缺少有效歌曲 ID')
    const existing=await cached(row.id)
    if (existing) return existing
    if (cacheOnly || !job.allow) throw new Unavailable('本地暂无音频')
    if (!job.permitted.has(row.id)) throw new Unavailable('平台限制或授权信息不足，请补充本地音频')
    signal.throwIfAborted()
    const {bytes,ext}=await download(job.manifest.playlistId,row,signal)
    signal.throwIfAborted()
    if (!formats.includes(ext) || bytes.length>maxAudio || audioType(bytes)!==ext)
      throw new Unavailable('音频格式或大小不符合要求')
    await mkdir(folder,{recursive:true})
    const temp=join(folder,randomUUID()+'.part')
    const target=join(folder,row.id+'.'+ext)
    try {
      await writeFile(temp,bytes,{flag:'wx',signal})
      signal.throwIfAborted()
      // Publish only a complete file and never overwrite an existing recording.
      try {await link(temp,target)}
      catch(e) {if (e.code==='EEXIST') return await cached(row.id); throw e}
      const receipt=identity(await lstat(target,{bigint:true}))
      try {
        await writeFile(target+'.hepai',receipt,{flag:'wx'})
      } catch(e) {
        // An old receipt may survive a user removing the audio by hand.
        // Never follow or overwrite an unrelated existing file.
        if (e.code!=='EEXIST') throw e
        const marker=await lstat(target+'.hepai')
        if (marker.isFile() && marker.size<=256 && /^\d+:\d+:\d+:\d+:\d+$/.test(await readFile(target+'.hepai','utf8'))) {
          await unlink(target+'.hepai')
          await writeFile(target+'.hepai',receipt,{flag:'wx'})
        }
      }
    } finally {await unlink(temp).catch(()=>{})}
    return {bytes,ext,source:'download'}
  }
}
