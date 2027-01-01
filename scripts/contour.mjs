// node scripts/contour.mjs /path/to/case [--limit 6] [--seed 20270101] [--cache-only] [--full]
import fs from 'node:fs'
import {resolve,join,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {loadTracks,excerpt} from './contour-audio.mjs'
import {experiment} from '../src/contour-trials.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  limit:{type:'string',default:'6'},seed:{type:'string',default:'20270101'},
  'cache-only':{type:'boolean'},full:{type:'boolean'}
}})
const limit=Number(values.limit),seed=Number(values.seed)
if (positionals.length!==1 || !Number.isSafeInteger(limit) || limit<2 || seed!==(seed>>>0))
  throw Error('用法：node scripts/contour.mjs 测试目录 [--limit 首数] [--seed 无符号整数] [--cache-only] [--full]')
const folder=resolve(positionals[0])
const input=await loadTracks(folder,limit,values['cache-only'])
const {matches,excluded,groups,groupSettings,...result}=experiment(input,seed,{full:values.full})
const output=fileURLToPath(new URL(values.full?'../private/d'+limit+'/':'../private/',import.meta.url))
fs.mkdirSync(output,{recursive:true})
console.log('输入',result.total,'缓存可用',result.songs.length,'盲听题',result.trials.length,result.counts)
function render(name,data) {
  const template=fs.readFileSync(new URL(name,import.meta.url),'utf8')
  return template.replace('/*RESULTS*/null',()=>JSON.stringify(data).replaceAll('<','\\u003c'))
}
if (values.full) {
  const {trials,...summary}=result
  const all={...summary,matches,excluded,groupCount:groups.length,trialCount:trials.length}
  const families={...summary,groupSettings,groups,trialCount:trials.length}
  fs.writeFileSync(join(output,'groups.json'),JSON.stringify(families))
  fs.writeFileSync(join(output,'matches.json'),JSON.stringify(all))
  const audioDir=relative(output,join(folder,'audio')).split(sep).map(encodeURIComponent).join('/')
  const html=render('contour-catalog.html',{...all,audioDir})
  fs.writeFileSync(join(output,'index.html'),html)
  fs.writeFileSync(join(output,'groups.html'),render('contour-catalog.html',{...families,audioDir}))
  console.log('全量配对',matches.length,'组，多曲共同起伏',groups.length,'组',join(output,'index.html'))
}
const json=JSON.stringify(result)
if (!result.trials.length) {
  fs.writeFileSync(join(output,'branch-d-empty.json'),json)
  console.error('没有可盲听的配对，已有盲听页保留。记录见',join(output,'branch-d-empty.json'))
  process.exitCode=1
} else {
  for (const t of result.trials) {
    for (const c of [...t.clips,t.control])
      c.audio=excerpt(join(folder,'audio',result.songs[c.track].file),c)
  }
  const html=render('contour-review.html',result)
  fs.writeFileSync(join(output,'branch-d.json'),json)
  fs.writeFileSync(join(output,'branch-d.html'),html)
  console.log('离线回放',join(output,'branch-d.html'))
}
