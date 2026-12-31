// node scripts/contour.mjs /path/to/case [--limit 6] [--seed 20270101] [--cache-only]
import fs from 'node:fs'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {loadTracks,excerpt} from './contour-audio.mjs'
import {experiment} from '../src/contour-trials.mjs'

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  limit:{type:'string',default:'6'},seed:{type:'string',default:'20270101'},
  'cache-only':{type:'boolean'}
}})
const limit=Number(values.limit),seed=Number(values.seed)
if (positionals.length!==1 || !Number.isSafeInteger(limit) || limit<2 || seed!==(seed>>>0))
  throw Error('用法：node scripts/contour.mjs 测试目录 [--limit 首数] [--seed 无符号整数] [--cache-only]')
const folder=resolve(positionals[0])
const input=await loadTracks(folder,limit,values['cache-only'])
const result=experiment(input,seed)
const output=fileURLToPath(new URL('../private/',import.meta.url))
console.log('输入',result.total,'缓存可用',result.songs.length,'盲听题',result.trials.length,result.counts)
const json=JSON.stringify(result)
if (!result.trials.length) {
  fs.writeFileSync(join(output,'branch-d-empty.json'),json)
  console.error('没有可盲听的配对，记录见 private/branch-d-empty.json，已有报告保留。')
  process.exitCode=1
} else {
  for (const t of result.trials) {
    for (const c of [...t.clips,t.control])
      c.audio=excerpt(join(folder,'audio',result.songs[c.track].file),c)
  }
  const template=fs.readFileSync(new URL('contour-review.html',import.meta.url),'utf8')
  const html=template.replace('/*RESULTS*/null',()=>JSON.stringify(result).replaceAll('<','\\u003c'))
  fs.writeFileSync(join(output,'branch-d.json'),json)
  fs.writeFileSync(join(output,'branch-d.html'),html)
  console.log('离线回放',join(output,'branch-d.html'))
}
