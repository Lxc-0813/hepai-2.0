// node scripts/contour.mjs /path/to/case [--manifest playlist.json] [--limit N] [--cache-only]
import fs from 'node:fs'
import {resolve,join,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {loadTracks} from './contour-audio.mjs'
import {analyzeContours} from '../src/contour-catalog.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  limit:{type:'string'},
  'cache-only':{type:'boolean'},full:{type:'boolean'},manifest:{type:'string'}
}})
const limit=values.limit===undefined?Number.MAX_SAFE_INTEGER:Number(values.limit)
if (positionals.length!==1 || !Number.isSafeInteger(limit) || limit<2)
  throw Error('用法：node scripts/contour.mjs 录音目录 [--manifest 歌单.json] [--limit 首数] [--cache-only]')
const folder=resolve(positionals[0])
const input=await loadTracks(folder,limit,values['cache-only'],values.manifest)
// --full remains accepted for older invocations. Every run writes the complete catalog.
const {matches,excluded,groups,groupSettings,...summary}=analyzeContours(input)
const output=fileURLToPath(new URL('../private/d'+(values.limit===undefined?'-all':limit)+'/',import.meta.url))
fs.mkdirSync(output,{recursive:true})
console.log('输入',summary.total,'缓存可用',summary.songs.length,summary.counts)
function render(name,data) {
  const template=fs.readFileSync(new URL(name,import.meta.url),'utf8')
  return template.replace('/*RESULTS*/null',()=>JSON.stringify(data).replaceAll('<','\\u003c'))
}
const all={...summary,matches,excluded,groupCount:groups.length}
const families={...summary,groupSettings,groups}
fs.writeFileSync(join(output,'groups.json'),JSON.stringify(families))
fs.writeFileSync(join(output,'matches.json'),JSON.stringify(all))
const audioDir=relative(output,join(folder,'audio')).split(sep).map(encodeURIComponent).join('/')
const html=render('contour-catalog.html',{...all,audioDir})
fs.writeFileSync(join(output,'index.html'),html)
fs.writeFileSync(join(output,'groups.html'),render('contour-catalog.html',{...families,audioDir}))
console.log('全量配对',matches.length,'组，多曲共同起伏',groups.length,'组',join(output,'index.html'))
if(!summary.songs.length)process.exitCode=1
