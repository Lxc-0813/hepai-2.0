// Optional offline smoke test for an existing personal report.
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

const {chromium} = createRequire(import.meta.url)('playwright')
const dir = new URL('../../private/phrase-g/',import.meta.url)
const data = JSON.parse(await readFile(new URL('results.json',dir),'utf8'))
const checked = new Map()
for (const m of [...data.pairs,...data.groups]) {
  assert.equal(new Set(m.ids.map(i=>data.tracks[i].work)).size,m.ids.length)
  assert.ok(m.score>=0 && m.score<=1 && m.path.length>=data.config.minNotes)
  assert.equal(m.clips.length,m.ids.length)
  for (const [side,c] of m.clips.entries()) {
    assert.ok(0<=c.from && c.from<=c.start && c.start<c.end && c.end<=c.to && c.to<=data.tracks[m.ids[side]].duration)
    assert.equal(c.onsets.length,m.path.length)
    assert.equal(c.skipped.length,c.onsets.length ? m.path.at(-1)[side]-m.path[0][side]+1-m.path.length : 0)
    assert.ok(c.onsets.every((t,i)=>t>=c.start && t<c.end && (!i || t>c.onsets[i-1])))
    assert.ok(c.skipped.every(t=>t>c.start && t<c.end))
  }
  const key = m.ids.join()
  checked.set(key,(checked.get(key)||0)+1)
  assert.ok(checked.get(key) <= (m.edges ? 1 : data.config.topPerPair))
}
assert.equal(checked.size,data.stats.hitPairs+data.stats.groups)
const browser = await chromium.launch({channel:process.argv[2] || 'chrome',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1280,height:900}})
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  await page.route(/^https?:/,route=>{errors.push('外部请求');return route.abort()})
  await page.goto(new URL('index.html',dir).href)
  assert.deepEqual(errors,[])
  const count = async () => Number((await page.textContent('#count')).replaceAll(/\D/g,''))
  assert.equal(await count(),data.stats.shortlisted)
  await page.click('summary')
  assert.equal(await page.locator('#audit tbody tr').count(),data.thresholds.length)
  await page.click('summary')
  await page.selectOption('#minimum','0')
  assert.equal(await count(),data.stats.hitPairs)
  await page.uncheck('#best')
  assert.equal(await count(),data.pairs.length)
  await page.check('#unique')
  assert.ok(await count()<=data.pairs.length)
  await page.uncheck('#unique')
  if (data.pairs.length) {
    await page.fill('#query',data.tracks[data.pairs[0].ids[0]].title)
    assert.ok(await count()>0)
    await page.fill('#query','')
    await page.selectOption('#rate','1.25')
    await page.click('#play')
    const playing = index => page.waitForFunction(index=>
      document.querySelectorAll('.clip')[index].classList.contains('active') &&
      !document.querySelector('#seek').disabled &&
      Number(document.querySelector('#seek').value)>Number(document.querySelector('#seek').min)+.05,
      index,{timeout:6000})
    await playing(0)
    await page.locator('#seek').evaluate(s=>{
      s.value = Number(s.max)-.2
      s.dispatchEvent(new Event('input'))
    })
    await playing(1)
    await page.click('#stop')
    assert.ok(await page.isDisabled('#seek'))
    assert.equal(await page.locator('.active').count(),0)
    const score = await page.textContent('#score')
    await page.uncheck('#context')
    assert.equal(await page.textContent('#score'),score)
    await page.click('.one')
    await playing(0)
    assert.equal(Number(await page.getAttribute('#seek','min')),data.pairs[0].clips[0].start)
    assert.equal(await page.locator('.lit').count(),2)
    await page.click('#stop')
    await page.click('#choices button')
    const [download] = await Promise.all([page.waitForEvent('download'),page.click('#export')])
    const record = JSON.parse(await readFile(await download.path(),'utf8'))
    assert.equal(record.answers.length,1)
    assert.equal(record.answers[0].rate,1.25)
    assert.equal(record.blind,false)
    await page.click('#choices button')
    await page.selectOption('#rate','1')
    assert.ok(await page.isDisabled('#export'))
  }
  await page.click('#groups')
  assert.equal(await count(),data.stats.groups)
  if (data.stats.groups) {
    assert.equal(await page.locator('.clip').count(),3)
    await page.selectOption('#minimum','0.75')
    assert.equal(await count(),data.groups.filter(m=>m.score>=.75).length)
  }
  await page.click('#pairs')
  await page.check('#context')
  await page.check('#best')
  for (const width of [1280,375]) {
    await page.setViewportSize({width,height:900})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if (process.env.SCREENSHOTS) await page.screenshot({path:'private/phrase-g/review-'+width+'.png',fullPage:true})
  }
  assert.deepEqual(errors,[])
  console.log('本机浏览器验证通过')
} finally {
  await browser.close()
}
