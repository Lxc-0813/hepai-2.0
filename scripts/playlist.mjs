// Optional public metadata importer. The offline player makes no network requests.
import {writeFile, mkdir} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {parsePlaylist} from '../src/playlist.js'

const hosts = ['music.163.com','y.music.163.com','163cn.tv','163cn.cn']
export class PlaylistError extends Error {}
export async function publicPlaylistId(value,request=fetch) {
  value=String(value ?? '').replace(/[\u200b-\u200d\ufeff]/g,'').trim()
    .replace(/\\([:/?=&])/g,'$1').replace(/&amp;/gi,'&')
  if (/^\d+$/.test(value)) return value
  const share=value.match(/https?:\/\/[^\s，。；【】（）“”<>"']+/i)?.[0].replace(/[.,;)\]]+$/,'')
  if (!share || !URL.canParse(share)) throw new PlaylistError('没有识别到网易云歌单链接，请粘贴完整分享文本或数字歌单 ID。')
  let url=new URL(share)
  for (let i=0;i<5;i++) {
    if (!hosts.includes(url.hostname) || url.username || url.password || url.port ||
        !['http:','https:'].includes(url.protocol)) break
    url.protocol='https:'
    if (url.hostname.endsWith('music.163.com')) {
      const page = url.hash.startsWith('#/') ? new URL(url.hash.slice(1),url) : url
      const id = page.searchParams.get('id') || page.pathname.match(/\/playlist\/(\d+)/)?.[1]
      if (/\/(?:playlist|playlistDetail)(?:\/|$)/i.test(page.pathname) && /^\d+$/.test(id)) return id
      break
    }
    const res=await request(url,{redirect:'manual',signal:AbortSignal.timeout(12000)})
    if (res.status<300 || res.status>=400 || !res.headers.get('location')) break
    url = new URL(res.headers.get('location'),url)
  }
  throw new PlaylistError('无法确认网易云歌单地址，请检查链接或直接提供歌单 ID。')
}

const api='https://music.163.com/api/'
async function metadata(path,request) {
  const res=await request(api+path,{redirect:'error',signal:AbortSignal.timeout(20000)})
  if (!res.ok) throw new PlaylistError('网易云清单请求返回 HTTP '+res.status+'，请稍后重试。')
  return res.json()
}

// The public v6 response can contain all ordered IDs but just a few details.
// Look up only the missing public metadata, keeping gaps if a batch fails.
async function completeDetails(data,request) {
  if (!Array.isArray(data.trackIds) || !data.trackIds.length) return
  const known=new Set((data.tracks || []).filter(t=>t?.name).map(t=>String(t.id)))
  const missing=new Set(data.trackIds.map(t=>String(t?.id ?? t))
    .filter(id=>/^[1-9]\d{0,15}$/.test(id) && !known.has(id)))
  const ids=[...missing], extra=[]
  for (let i=0;i<ids.length;i+=100) {
    const chunk=ids.slice(i,i+100)
    try {
      const body=await metadata('song/detail?ids='+encodeURIComponent('['+chunk.join(',')+']'),request)
      if (body.code!==200 || !Array.isArray(body.songs)) break
      for (const song of body.songs) {
        if (chunk.includes(String(song?.id)) && song.name) extra.push(song)
      }
    } catch(e) {
      if (e.name==='AbortError') throw e
      break
    }
  }
  if (extra.length) data.tracks=[...(data.tracks || []),...extra]
}

export async function publicPlaylistData(value,request=fetch) {
  const id = await publicPlaylistId(value,request)
  if (!/^\d{1,19}$/.test(id)) throw new PlaylistError('歌单 ID 格式有误。')
  let body=await metadata('playlist/detail?id='+id,request)
  if (body.code===20001) body=await metadata('v6/playlist/detail?id='+id+'&n=1000&s=0',request)
  const data=body.result ?? body.playlist
  if (body.code!==200 || !data || data.privacy!=null && data.privacy!==0)
    throw new PlaylistError('网易云没有返回公开曲目清单，请核对歌单可见范围或导入自己的 CSV / JSON。')
  if (data.id!=null && String(data.id)!==id) throw new PlaylistError('返回的歌单 ID 不一致，请重新复制分享链接。')
  await completeDetails(data,request)
  if (!data.tracks?.length && !data.trackIds?.length)
    throw new PlaylistError('已识别歌单，但网易云没有返回任何曲目。可导入本地清单。')
  return {id,data}
}

export async function fetchManifest(value,request=fetch) {
  const {id,data}=await publicPlaylistData(value,request)
  return {playlistId:id,...parsePlaylist(data)}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const manifest = await fetchManifest(process.argv[2] || '')
    await mkdir('private',{recursive:true})
    const path = 'private/playlist-'+manifest.playlistId+'-'+Date.now()+'.json'
    await writeFile(path,JSON.stringify(manifest,null,2),{flag:'wx'})
    console.log('已保存曲目清单 '+path)
    console.log('取得 '+manifest.rows.length+' 项，来源标注总数 '+(manifest.expected ?? '未知')+'。')
    if (manifest.expected!==manifest.rows.length) console.warn('清单可能不完整，未自动补全。')
  } catch (e) {
    console.error(e.message)
    process.exitCode=1
  }
}
