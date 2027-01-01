// Shared title and ordering rules for the command-line phrase and contour reports.
import {readFile,readdir} from 'node:fs/promises'
import {join,parse} from 'node:path'
import {fileTitle,workKey,parsePlaylist} from '../src/playlist.js'

export async function localRecordings(dir,manifest) {
  const titles=new Map()
  if(manifest){
    for(const [order,row] of parsePlaylist(await readFile(manifest,'utf8')).rows.entries()){
      if(row.id && !titles.has(row.id))titles.set(row.id,{...row,order})
    }
  }
  const labels=await readFile(join(dir,'..','titles.json'),'utf8').catch(e=>{
    if(e.code!=='ENOENT')throw e
    return '{}'
  })
  for(const [id,label] of Object.entries(JSON.parse(labels.replace(/^\uFEFF/,'')))){
    if(!titles.get(id)?.title){
      const [title,...artist]=String(label).split(' · ')
      titles.set(id,{title,artist:artist.join(' · '),order:titles.get(id)?.order})
    }
  }
  return (await readdir(dir,{withFileTypes:true}))
    .filter(f=>f.isFile() && /\.(mp3|wav|flac|aac|m4a|ogg)$/i.test(f.name))
    .map(f=>f.name).sort().map(file=>{
      const id=parse(file).name, row=titles.get(id)
      const title=row?.title||fileTitle(id)
      return {file,work:workKey(title),title:row?.title?[title,row.artist].filter(Boolean).join(' · '):id,
        order:row?.order??Number.MAX_SAFE_INTEGER}
    }).sort((a,b)=>a.order-b.order)
}

export function distinctRecordings(records) {
  const seen=new Set()
  return records.filter(({work})=>{
    if(seen.has(work))return false
    seen.add(work)
    return true
  })
}
