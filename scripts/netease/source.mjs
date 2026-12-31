import {parsePlaylist} from '../../src/playlist.js'
import {publicPlaylistData} from '../playlist.mjs'

// Only send track ids from public, server-fetched metadata to the provider.
// A zero fee is a preliminary filter, never proof of a right to download.
export function eligible(track) {
  return track?.fee===0 && Number.isFinite(track.status) && track.status>=0 && !track.noCopyrightRcmd &&
    !track.freeTrialInfo && (!track.privilege || track.privilege.dl>0)
}
async function fillPlaylist(id) {
  const {getAdapter}=await import('yun-playlist-downloader')
  const adapter=getAdapter('https://music.163.com/playlist?id='+id)
  const tracks=await adapter.getSongDatas()
  return {trackIds:adapter.playlist.trackIds,tracks,trackCount:adapter.playlist.trackCount}
}

export async function resolvePlaylist(input,signal,request=fetch,complete=fillPlaylist) {
  const {id,data}=await publicPlaylistData(input,(url,init)=>request(url,{
    ...init,signal:AbortSignal.any([signal,init.signal])
  }))
  // For truncated responses use the adapter's paged metadata reader only.
  // Keep the public order if the two snapshots disagree.
  const ids=data.trackIds
  if (data.trackCount>(ids?.length || data.tracks?.length || 0)) {
    const extra=await complete(id).catch(()=>null)
    signal.throwIfAborted()
    const order=ids?.length?ids:data.tracks || []
    if (extra?.trackIds?.length>=order.length && order.every((item,i)=>
        String(item.id ?? item)===String(extra.trackIds[i]?.id ?? extra.trackIds[i]))) {
      data.trackIds=extra.trackIds
      data.tracks=[...extra.tracks,...(data.tracks || [])]
      data.trackCount=data.trackCount || extra.trackCount
    }
  }
  const manifest={playlistId:id,...parsePlaylist(data)}
  const tracks=new Map((data.tracks || []).map(track=>[String(track.id),track]))
  const permitted=new Set(manifest.rows.filter(row=>row.title && eligible(tracks.get(row.id))).map(row=>row.id))
  return {manifest,permitted}
}

export const maxAudio=80_000_000
export class Unavailable extends Error {}

export function checkDownload(info,id) {
  if (!info || info.code!==200 || String(info.id)!==id || info.fee>0 ||
      info.freeTrialInfo || info.freeTrialPrivilege?.resConsumable || !info.url)
    throw new Unavailable('无完整下载权限或仅提供试听')
  let url
  try {url=new URL(info.url)} catch {}
  if (!url || !['https:','http:'].includes(url.protocol) || !url.hostname.endsWith('.music.126.net') ||
      url.username || url.password || url.port)
    throw new Unavailable('平台未提供支持的安全下载地址')
  url.protocol='https:'
  if (info.size>maxAudio) throw new Unavailable('文件超过 80 MB')
  return url
}

export function audioType(bytes) {
  const header=bytes.toString('ascii',0,12)
  if (header.startsWith('RIFF') && header.endsWith('WAVE')) return 'wav'
  if (header.startsWith('fLaC')) return 'flac'
  if (header.startsWith('OggS')) return 'ogg'
  if (header.slice(4,8)==='ftyp') return 'm4a'
  if (header.startsWith('ID3') || bytes[0]===255 && (bytes[1]&224)===224) return 'mp3'
  throw new Unavailable('返回内容不是支持的音频')
}

export async function readAudio(response,expected) {
  if (response.status!==200 || !response.body) throw Error('读取音频失败')
  const length=Number(response.headers.get('content-length'))
  if (length>maxAudio) {
    await response.body.cancel()
    throw new Unavailable('文件超过 80 MB')
  }
  const chunks=[]
  let size=0
  for await (const chunk of response.body) {
    size+=chunk.length
    if (size>maxAudio) throw new Unavailable('文件超过 80 MB')
    chunks.push(chunk)
  }
  if (!size || length && size!==length || expected>0 && size!==Number(expected))
    throw Error('音频不完整')
  const bytes=Buffer.concat(chunks,size)
  return {bytes,ext:audioType(bytes)}
}

// The upstream CLI normally requests playback URLs. Use only explicit download
// grants here. Feed them to the pinned playlist adapter for trial detection.
export async function downloadOriginal(playlistId,row,signal,services={}) {
  const [{getAdapter},{default:api}]=await Promise.all([
    import('yun-playlist-downloader'),import('NeteaseCloudMusicApi')
  ])
  signal.throwIfAborted()
  const adapter=getAdapter('https://music.163.com/playlist?id='+playlistId)
  const lookup=services.lookup ?? api.song_download_url
  let body
  try {
    const response=await lookup({id:row.id,br:320000})
    body=response.body
  } catch(e) {
    if ([401,403,404,405].includes(e.status)) throw new Unavailable('平台不允许匿名下载，可补选本地文件')
    throw e
  }
  signal.throwIfAborted()
  const data=body?.code===200 && body.data
  const info=Array.isArray(data)?data.find(item=>String(item?.id)===row.id):data
  const url=checkDownload(info,row.id)
  const [song]=adapter.getSongsFromData([{id:row.id,name:row.title,playUrlInfo:info}])
  if (!song.url || song.isFreeTrial) throw new Unavailable('仅提供试听')
  const response=await (services.request ?? fetch)(url,{signal,redirect:'error',credentials:'omit'})
  return readAudio(response,info.size)
}
