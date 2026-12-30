// Optional public metadata importer. The offline player makes no network requests.
import {writeFile, mkdir} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {parsePlaylist} from '../src/playlist.js'

const hosts = ['music.163.com','y.music.163.com','163cn.tv','163cn.cn']
export async function publicPlaylistId(value,request=fetch) {
  if (/^\d+$/.test(value)) return value
  const share = value.match(/https?:\/\/[^\s，。；【】]+/)?.[0]
  if (!share) throw Error('请提供网易云公开歌单 ID、链接或分享文本。')
  let url = new URL(share)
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
  throw Error('无法确认公开歌单地址，请检查链接或直接提供歌单 ID。')
}

export async function fetchManifest(value,request=fetch) {
  const id = await publicPlaylistId(value,request)
  const res = await request('https://music.163.com/api/playlist/detail?id='+id,
    {redirect:'error',signal:AbortSignal.timeout(20000)})
  if (!res.ok) throw Error('公开曲目清单读取失败，HTTP '+res.status)
  const body = await res.json()
  if (body.code!==200 || !body.result && !body.playlist)
    throw Error('歌单不存在或不对外公开，请使用自己导出的 CSV / JSON。')
  return {playlistId:id,...parsePlaylist(body)}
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
