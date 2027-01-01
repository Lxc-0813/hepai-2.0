// Optional browser integration test for a locally generated C report.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({channel:process.argv[2]||'chrome',headless:true})
const folder='private/structure-c/'
const {summary,songs}=JSON.parse(await readFile(folder+'analysis.json','utf8'))
try{
  const page=await browser.newPage({viewport:{width:1240,height:920}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('unexpected remote request')})
  await page.goto(pathToFileURL(resolve(folder+'index.html')).href)
  await page.waitForSelector('#strip button',{timeout:4000})
  assert.equal(await page.locator('#song option').count(),summary.tracks)
  if(process.env.C_PREVIEW)await page.screenshot({path:'output/structure-check.png'})
  const links=await page.evaluate(async()=>{
    const counts=[0,0,0]
    for(let i=0;i<songs.length;i++){
      load(i)
      await new Promise((ok,bad)=>{
        const timer=setTimeout(()=>bad(Error('metadata timeout '+i)),5000)
        audio.onloadedmetadata=()=>{clearTimeout(timer);ok()}
        audio.onerror=()=>{clearTimeout(timer);bad(Error('audio error '+i))}
      })
      counts[0]+=document.querySelectorAll('#strip button').length
      counts[1]+=document.querySelectorAll('#choices button').length
      if(Math.abs(audio.duration-song.duration)>.45)counts[2]++
    }
    return counts
  })
  assert.deepEqual(links,[summary.sections,summary.candidates,0])
  await page.fill('#search','__no_results__')
  assert.ok(await page.isVisible('#empty'))
  await page.fill('#search','')
  await page.selectOption('#song','0')
  await page.selectOption('#speed','.8')
  await page.click('#context')
  await page.waitForFunction(()=>!audio.paused && !audio.seeking)
  const offset=await page.evaluate(()=>audio.currentTime-Math.max(0,song.sections[active].start-3))
  assert.ok(Math.abs(offset)<1)
  assert.equal(await page.evaluate(()=>audio.playbackRate),.8)
  await page.click('#play')
  if(songs[0].orders.independent.length>1){
    await page.click('#chain')
    await page.waitForFunction(()=>!audio.paused && !audio.seeking)
    await page.evaluate(()=>{audio.currentTime=end-.15})
    await page.waitForFunction(()=>active===song.orders.independent[1]&&!audio.paused&&!audio.seeking)
    await page.click('#play')
  }
  await page.click('#wave')
  await page.waitForFunction(()=>!audio.paused)
  await page.click('#next')
  assert.ok(await page.evaluate(()=>audio.paused))
  await page.click('[data-mode="level"]')
  assert.equal(await page.locator('[data-mode="level"]').getAttribute('aria-pressed'),'true')
  if(summary.changed){
    await page.locator('#filters button').nth(2).click()
    assert.equal(await page.locator('#song option').count(),summary.changed)
    assert.match(await page.innerText('#compare'),/首选/)
  }
  await page.locator('#filters button').first().click()
  await page.selectOption('#song','0')
  await page.setViewportSize({width:390,height:844})
  await page.click('#allLabel')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  if(process.env.C_PREVIEW)await page.screenshot({path:'output/structure-mobile.png',fullPage:true})
  assert.deepEqual(errors,[])
  console.log('结构试听通过',summary.tracks,links)
}finally{await browser.close()}
