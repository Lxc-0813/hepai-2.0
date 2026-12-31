import {randomUUID} from 'node:crypto'
import {lstat,open,readdir,realpath,unlink} from 'node:fs/promises'
import {join,relative,resolve} from 'node:path'
import {downloadStamp} from './netease/library.mjs'

const audioName=/^[1-9]\d{0,18}\.(?:mp3|flac|wav|ogg|m4a)$/
const reportName=/^合拍-(?:我的听歌偏好|乐句简谱报告|完整乐句报告|乐句对照(?:与人声试听)?)(?:（含试听）)?(?: ?\(\d+\))?\.html$/i

async function startsWithReport(file) {
  const handle=await open(file,'r')
  try {
    const {buffer,bytesRead}=await handle.read(Buffer.alloc(65536),0,65536,0)
    const text=buffer.toString('utf8',0,bytesRead)
    return text.startsWith('<!doctype html><html lang="zh-CN">') &&
      text.includes('<title>合拍 · 我的听歌偏好</title>') &&
      text.includes('<article id="profileSheet"') &&
      text.includes('http-equiv="Content-Security-Policy"')
  } finally {await handle.close()}
}

// Never accept filenames or paths from the browser. Skip linked directories,
// non-regular files and replacements made between preview and confirmation.
async function directDirectory(dir) {
  try {return relative(resolve(dir),await realpath(dir))===''}
  catch(e) {if (e.code==='ENOENT') return false;throw e}
}
async function candidate(dir,name,kind) {
  const path=join(dir,name)
  const info=await lstat(path,{bigint:true})
  if (!info.isFile()) return
  if (kind==='audio') {
    if (!await downloadStamp(path,info)) return
  } else if (!await startsWithReport(path)) return
  return {dir,name,size:Number(info.size),stamp:[info.dev,info.ino,info.mtimeNs,info.ctimeNs,info.size].join(':')}
}

export function createStorage(folder,reportDirs) {
  const previews=new Map()
  async function preview(kind) {
    const files=[],unreadable=[]
    const locations=kind==='audio' ? [{dir:folder,label:'private/netease/audio'}] : reportDirs
    for (const {dir,label} of locations) {
      try {
        if (!await directDirectory(dir)) continue
        for (const entry of await readdir(dir,{withFileTypes:true})) {
          if (!entry.isFile() || !(kind==='audio'?audioName:reportName).test(entry.name)) continue
          try {
            const item=await candidate(dir,entry.name,kind)
            if (item) files.push({...item,label})
          } catch(e) {if (e.code!=='ENOENT') unreadable.push(label+'/'+entry.name)}
        }
      } catch {unreadable.push(label)}
    }
    const token=files.length?randomUUID():null
    const now=Date.now()
    for (const [key,value] of previews) if (value.until<now) previews.delete(key)
    if (previews.size>=8) previews.delete(previews.keys().next().value)
    if (token) previews.set(token,{kind,files,until:now+120000})
    return {token,unreadable,files:files.map(({name,label,size})=>({name,label,size}))}
  }
  async function remove(kind,token) {
    const plan=previews.get(token)
    if (!plan || kind!==plan.kind || plan.until<Date.now()) return null
    previews.delete(token)
    let deleted=0
    const skipped=[]
    for (const {dir,name,stamp,label} of plan.files) {
      try {
        if (!await directDirectory(dir) || (await candidate(dir,name,kind))?.stamp!==stamp)
          throw Error('changed')
        const file=join(dir,name)
        await unlink(file)
        deleted++
        if (kind==='audio') await unlink(file+'.hepai').catch(()=>{})
      } catch {skipped.push(label+'/'+name)}
    }
    return {deleted,skipped}
  }
  return {preview,remove}
}
