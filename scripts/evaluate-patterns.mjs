// Local robustness check. Redo the search after shuffling note pitches within
// each qualifying phrase. Report against the best result of each whole search.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {localRecordings,distinctRecordings} from './local-recordings.mjs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {profileTrack} from '../src/profile.js'
import {shuffleCheck} from '../src/patterns.js'

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const source=resolve(process.argv[2]||'private/netease/audio')
  const rows=[],seen=new Set()
  for(const {file,work} of distinctRecordings(await localRecordings(source,process.argv[4]))){
    const key=createHash('sha256').update(await readFile(join(source,file))).digest('hex')
    if(seen.has(key))continue
    seen.add(key)
    const raw=await readFile(join('private/phrase-features',key+'.json'),'utf8')
    rows.push({index:rows.length,key,work,track:profileTrack(JSON.parse(raw))})
  }
  if(!rows.length) throw Error('请先提取本机歌曲特征')
  const report=shuffleCheck(rows,Number(process.argv[3]||99))
  console.log(rows.length,report.considered,report.trials,report.unchanged)
  console.table(report.groups)
  await mkdir('private/phrase-a',{recursive:true})
  await writeFile('private/phrase-a/patterns.json',JSON.stringify(report,null,2))
}
