// Real loopback server, synthetic PCM and isolated provider. No external audio.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,writeFile,mkdtemp,readdir,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {serve} from './serve.mjs'
import {parsePlaylist} from '../src/playlist.js'
import {pcmWav} from '../src/separate.js'
import {downloadOriginal} from './netease/source.mjs'

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:process.argv[2] || 'chrome',headless:true})
const folder=await mkdtemp(join(tmpdir(),'hepai-synthetic-'))
const sample=base=>Buffer.from(pcmWav(Float32Array.from({length:44100*9},(_,i)=>{
  const t=i/44100%1.5,k=Math.floor(t/.25)
  return k<5 && t%.25<.22 ? .26*Math.sin(2*Math.PI*base*2**(k/12)*(t%.25)) : 0
})))
const manifest={playlistId:'100',...parsePlaylist({name:'模拟歌单',trackCount:8,
  tracks:[1,2,3,4,1,5,6].map(id=>({id,name:'测试曲目 '+id,duration:9000}))})}
const calls=[]
// The browser flow is independent of installed GPU models.
const batches=[]
function launch(tracks,signal,emit){
  batches.push(tracks.map(t=>t.index))
  emit('C',{result:{songs:tracks.map(t=>({row:t.index,sections:[{start:0,end:8,label:'主歌',reasons:['测试片段']}],picks:[0]}))}})
  const compared=tracks.length*(tracks.length-1)/2
  const points=tracks.map((t,i)=>({row:t.index,start:1,end:5,x:i,y:i%2}))
  const examples=points.flatMap((p,i)=>points.slice(i+1).map(q=>({
    clips:[p,q],score:.92,curves:[[0,1,0],[0,1,0]]
  })))
  const coverage=tracks.map(t=>({row:t.index,compared:tracks.length-1,matched:tracks.length-1}))
  const groups=tracks.length>=3?[{score:.81,clips:points.map(p=>({...p,start:5,end:5.55})),
    curves:points.map(()=>[0,1,0])}]:[]
  emit('D',{result:{coverage,searched:compared,matched:examples.length,examples,groups,groupCount:groups.length}})
  const view={points,pairs:compared?[{a:0,b:1,similarity:.95}]:[],count:tracks.length,compared}
  const section={...view,points:points.map(p=>({...p,start:6,end:6.65}))}
  emit('F',{result:{tracks:tracks.length,groups:[],views:{full:view,sections:section,phrases:view}}})
}
const {server,origin}=await serve({folder,launch,reportDirs:[{dir:folder,label:'Downloads'}],resolve:async (input,signal)=>{
  if(input==='versions')return {manifest:parsePlaylist({name:'同名合并',tracks:[
    {id:1,name:'天光',ar:[{name:'甲'}]},{id:2,name:'天光（现场）',ar:[{name:'乙'}]},
    {id:5,name:'另一首',ar:[{name:'甲'}]}]}),permitted:new Set()}
  if(input==='fallback')return {manifest:parsePlaylist({name:'版本回退',tracks:[
    {id:6,name:'天光',duration:9000},{id:2,name:'天光',duration:9000}]}),permitted:new Set()}
  if (input==='wait') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))
  if (input==='error') throw Error()
  return {manifest,permitted:new Set(['1','2','3','5','6'])}
},download:async(id,row,signal)=>{
  calls.push(row.id)
  if (row.id==='5' && calls.filter(n=>n==='5').length===1) throw Error('temporary')
  const bytes=row.id==='6'?sample(660).subarray(0,44100):sample(190+Number(row.id)*40)
  return downloadOriginal(id,row,signal,{
    lookup:async args=>({body:{code:200,data:{id:Number(args.id),code:200,size:bytes.length,
      freeTrialInfo:args.id==='3'?{}:null,url:'http://fixture.music.126.net/'+args.id+'.wav'}}}),
    request:async (url,options)=>{
      assert.equal(url.href,'https://fixture.music.126.net/'+row.id+'.wav')
      assert.equal(options.redirect,'error')
      return new Response(bytes)
    }
  })
}})
try{
  const page=await browser.newPage({viewport:{width:1160,height:900}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error' && !m.text().includes('Failed to load resource')) errors.push(m.text().slice(0,240))})
  page.on('request',r=>{if(/^https?:/.test(r.url()) && !r.url().startsWith(origin+'/')) errors.push('external network request')})
  page.setDefaultTimeout(30000)
  const begin=async value=>{
    await page.fill('#cloudInput',value)
    await page.click('#cloudRun')
  }
  const outcome=async()=>page.waitForSelector('#listOutcome').catch(async e=>{
    console.error({errors,calls,status:await page.textContent('#batchStatus'),cloud:await page.textContent('#cloudState')})
    throw e
  })
  const save=async selector=>{
    const [download]=await Promise.all([page.waitForEvent('download'),page.click(selector)])
    return readFile(await download.path(),'utf8')
  }
  await page.goto(origin)
  assert.ok(await page.isVisible('#cloudControls'))
  await page.check('input[value=solo]')
  await begin('error')
  await page.getByText(/歌单读取失败/).waitFor()
  await begin('wait')
  await page.click('#cloudCancel')
  await page.getByText(/已取消读取/).waitFor()
  await begin('100')
  await outcome()
  assert.equal(calls.length,0)
  assert.equal(await page.isVisible('#saveReport'),false)
  assert.equal(await page.isVisible('#profileSheet'),false)
  assert.match(await page.innerText('#cloudSummary'),/暂无可分析/)
  assert.ok(await page.isVisible('#supplement'))
  await page.click('#leaveBatch')
  await page.check('#cloudAllow')
  await begin('100')
  await outcome()
  assert.deepEqual(calls,['1','2','3','5','6'])
  await page.click('#queueBox summary')
  assert.match(await page.innerText('#queue'),/仅提供试听/)
  assert.match(await page.innerText('#queue'),/平台限制/)
  assert.match(await page.innerText('#queue'),/疑似片段/)
  assert.match(await page.innerText('#listMetrics'),/3\/8/)
  assert.equal(await page.locator('#profileSheet tbody tr').count(),2)
  assert.ok(await page.isVisible('#retryBatch'))
  await page.click('#retryBatch')
  await outcome()
  assert.deepEqual(calls,['1','2','3','5','6','5'])
  assert.equal(await page.locator('#profileSheet tbody tr').count(),3)
  assert.match(await page.innerText('#listMetrics'),/4\/8/)
  await page.click('#supplement')
  await page.click('#closeList')
  assert.ok(await page.isVisible('#listOutcome'))
  await page.click('#supplement')
  await page.setInputFiles('#listAudio',{name:'4.wav',mimeType:'audio/wav',buffer:sample(420)})
  assert.equal(await page.getByLabel('第 4 项音频',{exact:true}).inputValue(),'0')
  await page.check('#confirmed')
  await page.click('#analyzeList')
  await outcome()
  assert.equal(await page.locator('#profileSheet tbody tr').count(),4)
  await page.waitForSelector('#saveReport')
  assert.deepEqual(batches.at(-1),[0,1,3,5])
  assert.equal(await page.locator('.analysisNav a').count(),4)
  assert.match(await page.innerText('#algorithm-C'),/高潮筛选/)
  assert.deepEqual(await page.locator('#algorithm-D [data-view]').allTextContents(),['两曲匹配','多曲共同起伏'])
  assert.match(await page.innerText('#algorithm-F'),/看看你的哪两首歌最像/)
  await page.selectOption('#algorithm-C select','3')
  await page.locator('#algorithm-D .algoPager button').last().click()
  await page.click('#algorithm-F [data-view=phrases]')
  const report=await save('#saveReport')
  assert.doesNotMatch(report,/实验|模拟双人|双人匹配功能测试/)
  assert.doesNotMatch(report,/对照盲听|哪段更像参考旋律/)
  assert.match(report,/测试曲目 4/)
  assert.doesNotMatch(report,/data:audio|127\.0\.0\.1|\/api\/audio/)
  const audioReport=await save('#saveClips')
  assert.match(audioReport,/data:audio\/wav/)
  const saved=join(folder,'合拍-我的听歌偏好（含试听） (1).html')
  await writeFile(saved,audioReport)
  const offline=await browser.newPage()
  offline.on('pageerror',e=>errors.push(e.message))
  offline.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('offline network request')})
  await offline.goto(pathToFileURL(saved).href)
  assert.equal(await offline.inputValue('#algorithm-C select'),'3')
  assert.equal(await offline.inputValue('#algorithm-D .algoPager input'),'2')
  assert.equal(await offline.getAttribute('#algorithm-F [data-view=phrases]','aria-pressed'),'true')
  for(const part of ['C','D','F'])assert.ok(await offline.locator('#algorithm-'+part+' button[data-preview]').count())
  for(const tab of [offline,page]){
    await tab.click('#algorithm-D [data-view=groups]')
    const block=tab.locator('#algorithm-D .matchSet').first()
    const group=block.locator('button[data-sequence]')
    assert.match(await group.innerText(),/整组连听.*4 首/)
    await group.click()
    await block.locator('button[data-preview]').nth(1).and(tab.locator('[aria-pressed=true]')).waitFor()
    await group.click()
    assert.equal(await group.getAttribute('aria-pressed'),'false')
    await tab.click('#algorithm-F [data-view=sections]')
    await tab.locator('#algorithm-F circle').last().click()
    const playing=tab.locator('#algorithm-F .pointDetail button[aria-pressed=true]')
    await playing.waitFor()
    assert.equal(await playing.getAttribute('data-from'),'6')
    await tab.locator('#algorithm-F .vectorView button[data-sequence]').first().click()
    await tab.locator('#algorithm-F .matchSet button[data-preview][data-row="1"][aria-pressed=true]').first().waitFor()
    assert.equal(await playing.count(),0)
    await tab.click('#algorithm-F [data-view=full]')
    assert.equal(await tab.locator('#algorithm-F button[data-preview][aria-pressed=true]').count(),0)
  }
  await offline.close()
  const results=JSON.parse(await save('#saveOutcome'))
  assert.equal(results.metrics.usable,5)
  assert.deepEqual(results.rows.map(r=>r.id),['1','2','3','4','1','5','6'])
  assert.equal(results.rows[3].audioSource,'local')
  assert.equal(results.rows[4].audioSource,'duplicate')
  assert.doesNotMatch(JSON.stringify(results),/\/api\/|127\.0\.0\.1|\.wav|job|cookie/)
  await page.click('#leaveBatch')
  await begin('100')
  await outcome()
  assert.equal(calls.length,6)
  assert.match(await page.innerText('#cloudSummary'),/读取缓存 4 项/)
  assert.equal(await page.locator('#profileSheet tbody tr').count(),3)
  await page.click('#leaveBatch')
  await begin('versions')
  await page.waitForSelector('.analysisNav[data-complete]')
  assert.deepEqual(batches.at(-1),[0,2])
  assert.equal(JSON.parse(await page.textContent('#summaryPreview')).valid,2)
  await page.click('#versions summary')
  await page.selectOption('#versions select','1')
  await page.waitForSelector('.analysisNav[data-complete]')
  assert.deepEqual(batches.at(-1),[1,2])
  await page.click('#profileSheet .trackDetails > summary')
  assert.match(await page.innerText('#profileSheet tbody'),/天光（现场）/)
  assert.equal(await page.locator('#profileSheet tbody tr').count(),2)
  assert.equal(await page.inputValue('#algorithm-C .trackSelect'),'1')
  assert.equal(await page.inputValue('#versions select'),'1')
  for(const part of ['D','F']){
    const rows=await page.locator('#algorithm-'+part+' button[data-preview]').evaluateAll(b=>b.map(x=>x.dataset.row))
    assert.deepEqual(rows,['1','2'])
  }
  assert.equal(JSON.parse(await page.textContent('#summaryPreview')).valid,2)
  assert.equal(JSON.parse(await page.textContent('#summaryPreview')).selected,2)
  await page.click('#inclusion summary')
  await page.locator('#includedSongs input').last().uncheck()
  await page.click('#recalculate')
  await page.waitForSelector('.analysisNav[data-complete]')
  assert.deepEqual(batches.at(-1),[1])
  assert.equal(JSON.parse(await page.textContent('#summaryPreview')).valid,1)
  assert.match(await page.innerText('#algorithm-D'),/至少两首/)
  assert.equal(await page.locator('#algorithm-D select option').count(),2)
  await page.click('#leaveBatch')
  await begin('fallback')
  await page.waitForSelector('.analysisNav[data-complete]')
  assert.deepEqual(batches.at(-1),[1])
  await page.click('#leaveBatch')
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await writeFile(join(folder,'合拍-我的听歌偏好.html'),report)
  await writeFile(join(folder,'合拍-我的听歌偏好 (3).html'),'<html>非报告</html>')
  await writeFile(join(folder,'888.wav'),sample(300))
  await page.click('#clearMusic')
  await page.waitForSelector('#confirmClean')
  assert.equal(await page.locator('#cleanFiles li').count(),4)
  await page.click('#cancelClean')
  assert.ok((await readdir(folder)).includes('1.wav'))
  await page.click('#clearReports')
  await page.waitForSelector('#confirmClean')
  assert.equal(await page.locator('#cleanFiles li').count(),2)
  await page.click('#confirmClean')
  await page.waitForSelector('#cleanDialog',{state:'hidden'})
  assert.match(await page.innerText('#storageState'),/已删除 2 个报告文件/)
  assert.ok((await readdir(folder)).includes('1.wav'))
  await page.click('#clearMusic')
  await page.click('#confirmClean')
  await page.waitForSelector('#cleanDialog',{state:'hidden'})
  assert.match(await page.innerText('#storageState'),/已删除 4 个音乐文件/)
  assert.deepEqual((await readdir(folder)).sort(),['888.wav','合拍-我的听歌偏好 (3).html'])
  await page.click('#clearMusic')
  await page.getByText('没有找到可删除的文件。').waitFor()
  assert.equal(await page.isVisible('#confirmClean'),false)
  await page.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  console.log('本机版通过。取消、下载、重试、缓存、补选、同名切换、版本回退、四项报告、离线翻页、窄屏和分类清理。')
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
  for(const item of await readdir(folder)) await unlink(join(folder,item))
  await rmdir(folder)
}
