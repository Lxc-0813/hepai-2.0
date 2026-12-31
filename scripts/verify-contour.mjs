// Optional offline smoke test against a generated private report. Synthetic
// button presses are confined to an ephemeral browser and never saved as ratings.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const {chromium}=createRequire(import.meta.url)('playwright')
const report=new URL('../private/'+(process.argv[3]?process.argv[3]+'/':'')+'branch-d.html',import.meta.url)
const {songs,trials}=JSON.parse(await readFile(new URL('branch-d.json',report),'utf8'))
const browser=await chromium.launch({channel:process.argv[2]||'chrome',headless:true,args:['--mute-audio']})
try {
  const page=await browser.newPage({viewport:{width:1000,height:900}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text())})
  page.on('request',r=>{if(r.url().startsWith('http')) errors.push('unexpected network request')})
  async function feedback() {
    const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save')])
    return JSON.parse(await readFile(await download.path(),'utf8')).records
  }
  await page.goto(report.href)
  assert.equal(await page.locator('svg').count(),0)
  const blindText=await page.locator('body').innerText()
  for (const song of songs) assert.ok(!blindText.includes(song.title))
  assert.ok((await feedback()).every(r=>!r.candidate))
  await page.click('#sequence')
  await page.selectOption('#rate','1.25')
  await page.waitForFunction(()=>Number(document.querySelectorAll('input')[1].value)>.1)
  await page.click('#stop')
  for (let i=0;i<trials.length;i++) {
    for (let k=0;k<3;k++) await page.locator('#clips select').nth(k).selectOption({index:1+k})
    await page.locator('#vote button').nth(i%5).click()
    await page.click('#next')
  }
  assert.equal(await page.locator('svg').count(),2)
  await page.selectOption('#rate','.75')
  await page.locator('#clips button').first().click()
  const moved=x=>[...document.querySelectorAll('svg line')].every(c=>
    c.style.display!=='none' && Number(c.getAttribute('x1'))>x)
  await page.waitForFunction(moved,130)
  await page.click('#stop')
  await page.locator('input').nth(trials[0].answer+1).click()
  await page.waitForFunction(moved,280)
  await page.click('#stop')
  const records=await feedback()
  assert.equal(records.length,trials.length)
  assert.ok(records.every((r,i)=>r.candidate==='AB'[trials[i].answer] && r.complete && r.boundaries[1]==='跨句'))
  assert.ok(!JSON.stringify(records).includes('base64'))
  await page.setViewportSize({width:360,height:770})
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),360)
  assert.deepEqual(errors,[])
  console.log('实验 D 离线验收通过',trials.length,'题')
} finally {
  await browser.close()
}
