import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {config} from '../../src/fingerprint.mjs'
import {library} from './library.mjs'
import {search,shufflePitch,thresholds,shortlist} from './search.mjs'

const {values:args} = parseArgs({options:{
  cache:{type:'string',default:'private'},audio:{type:'string'},manifest:{type:'string'},
  limit:{type:'string'},seed:{type:'string',default:'71037'},controls:{type:'string',default:'3'},
  render:{type:'boolean'}
}})
const dest = resolve('private/phrase-g')
const jsonFile = join(dest,'results.json')
async function run() {
  const root = resolve(args.cache), audio = resolve(args.audio || join(root,'netease/audio'))
  const limit = args.limit === undefined ? Infinity : Number(args.limit)
  const seed = Number(args.seed), count = Number(args.controls)
  if ((args.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isSafeInteger(count) || count < 0)
    throw Error('limit 必须为正整数，seed 为 32 位无符号整数，controls 为非负整数')
  const start = performance.now()
  const {tracks,...input} = await library({root,audio,manifest:args.manifest,dest,limit})
  console.log('本机录音',input.processed,'可用',tracks.length,'作品',new Set(tracks.map(t => t.work)).size)
  if (new Set(tracks.map(t => t.work)).size < 2)
    throw Error('不足两首不同作品，请检查清单、本机音频和 v1 缓存。保留上次结果。')
  const loaded = performance.now()
  const result = search(tracks), searched = performance.now()
  console.log('实测',result.stats)
  const controls = []
  for (const blockSize of [1,3]) for (let round=0; round<count; round++) {
    let state = (seed+round)>>>0
    const random = () => (state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296
    const shuffled = tracks.map(t => shufflePitch(t,blockSize,random))
    const {stats} = search(shuffled)
    controls.push({blockSize,seed:(seed+round)>>>0,...stats})
    console.log('打乱块长',blockSize,'轮次',round+1,'候选',stats.hitPairs,'各档',stats.thresholds,'三曲',stats.groups)
  }
  const runtime = {node:process.version,platform:process.platform,loadMs:Math.round(loaded-start),
    searchMs:Math.round(searched-loaded),totalMs:Math.round(performance.now()-start),peakKiB:process.resourceUsage().maxRSS}
  console.log(runtime)
  const data = {version:'G1',config,thresholds,shortlist,seed,input,runtime,controls,
    tracks:tracks.map(({fp,...meta}) => meta),...result}
  await mkdir(dest,{recursive:true})
  await writeFile(jsonFile,JSON.stringify(data))
  return data
}

const data = args.render ? JSON.parse(await readFile(jsonFile,'utf8')) : await run()
const template = await readFile(new URL('./report.html',import.meta.url),'utf8')
const html = template.replace('/*REPORT_DATA*/',() => JSON.stringify(data).replaceAll('<','\\u003c'))
await writeFile(join(dest,'index.html'),html)
console.log('本机报告',join(dest,'index.html'))
