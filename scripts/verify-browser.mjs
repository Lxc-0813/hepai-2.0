// Optional development smoke test. Uses only synthetic local PCM.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,copyFile,mkdtemp,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {pcmWav} from '../src/separate.js'

const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:process.argv[2] || 'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1100,height:900}})
const folder=await mkdtemp(join(tmpdir(),'hepai-check-'))
const exported=join(folder,'report.html')
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('request',r=>{if(/^https?:/.test(r.url())) errors.push('unexpected network request')})
const input=(name,buffer,mimeType='audio/wav')=>({name,mimeType,buffer:Buffer.from(buffer)})
const sample=(base,name)=>{
  // A single triangular test sweep at three frequencies. The old repeated
  // 5-note bursts are unsuitable as evidence for a whole-phrase comparison.
  const data=Float32Array.from({length:44100*8},(_,i)=>{
    const time=i/44100, phase=time%.5, step=Math.floor(time/.5)
    if(phase>=.47)return 0
    return .26*Math.sin(2*Math.PI*base*2**(-Math.abs(step-8)/12)*phase)
  })
  return input(name,pcmWav(data))
}
async function save(selector) {
  const [download]=await Promise.all([page.waitForEvent('download'),page.click(selector)])
  return download.path()
}
try {
  const url=new URL('../dist/合拍2.0.html',import.meta.url).href
  await page.goto(url)
  assert.ok(await page.isEnabled('input[value=mix]'))
  await page.check('input[value=solo]')
  const first=sample(220,'item-a.wav')
  await page.setInputFiles('#many',[first,sample(330,'item-b.wav'),sample(440,'item-c.wav'),
    first,input('invalid.wav','bad')])
  await page.waitForSelector('#profileSheet tbody tr',{state:'attached'})
  assert.equal(await page.locator('#profileSheet tbody tr').count(),3)
  const context=await page.locator('#profileSheet .comparison .excerpt').evaluateAll(items=>items.map(item=>{
    const button=item.querySelector('[data-preview]')
    return {span:button.dataset.to-button.dataset.from,featured:item.querySelectorAll('.featured').length,
      count:item.querySelectorAll('.tone').length}
  }))
  assert.equal(context.length,3)
  assert.ok(context.every(x=>x.span>=3.5 && x.featured>=1 && x.featured<x.count && x.count>=7))
  assert.equal(await page.locator('.trackDetails[open]').count(),0)
  await page.waitForFunction(()=>document.querySelector('.strength')?.textContent!=='候选')
  assert.match(await page.textContent('.controlResult'),/随机重排 99 次/)
  assert.equal(await page.locator('.family .featured').first().evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(255, 234, 0)')
  await page.click('#editExamples>summary')
  assert.match(await page.innerText('#choiceState'),/音符覆盖/)
  await page.click('#pinPhrase')
  assert.match(await page.textContent('#profileSheet tbody tr:first-child'),/我的选择/)
  await page.click('#editExamples>summary')
  assert.ok(await page.isVisible('#retryBatch'))
  await page.click('#matchPanel>summary')
  const summary=await readFile(await save('#saveSummary'),'utf8')
  assert.doesNotMatch(summary,/item-|\.wav|file|name|pitch|start/)
  assert.equal(JSON.parse(summary).valid,3)
  await page.setInputFiles('#summaryFile',input('preferences.json',summary,'application/json'))
  await page.waitForSelector('#matchResult')
  await page.locator('#blindPool input').nth(0).check()
  await page.locator('#blindPool input').nth(1).check()
  await page.click('#drawPair')
  assert.doesNotMatch(await page.innerText('#blindAudio'),/item-|\.wav/)
  await page.click('[data-vote="2"]')
  assert.match(await page.innerText('#blindResult'),/无明显偏好/)
  const plain=await readFile(await save('#saveReport'),'utf8')
  assert.doesNotMatch(plain,/data:audio/)
  assert.match(plain,/class="notation"/)
  assert.match(plain,/class="comparison"/)
  const file=await save('#saveClips')
  await copyFile(file,exported)
  await page.goto(pathToFileURL(exported).href)
  await page.locator('.comparison [data-sequence]').first().click()
  await page.waitForSelector('.comparison .aligned')
  assert.equal(await page.locator('.comparison .aligned').count(),2)
  await page.locator('.comparison [data-sequence]').first().click()
  assert.equal(await page.locator('.comparison .sounding').count(),0)
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  await page.goto(url)
  await page.click('#openQuick')
  for(const s of ['leftSummary','rightSummary'])
    await page.setInputFiles('#'+s,input(s+'.json',summary,'application/json'))
  await page.waitForSelector('#quickTable')
  assert.equal(await page.locator('#quickRows tr').count(),7)
  await page.click('#closeQuick')
  await page.setInputFiles('#file',first)
  await page.waitForSelector('#stems')
  await page.click('[data-track=voice]')
  await page.click('#clear')
  assert.equal(await page.isVisible('#start'),true)
  assert.deepEqual(errors,[])
  console.log('离线验收通过：单曲、批量、简谱、摘要、双人、盲听、导出及窄屏。')
} finally {
  await browser.close()
  await unlink(exported).catch(e=>{if(e.code!=='ENOENT') throw e})
  await rmdir(folder)
}
