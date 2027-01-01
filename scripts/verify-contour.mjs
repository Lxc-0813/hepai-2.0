// Check both local catalogs against their real, local source recordings.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const {chromium}=createRequire(import.meta.url)('playwright')
const dir=new URL('../private/'+(process.argv[3]||'d-all')+'/',import.meta.url)
const browser=await chromium.launch({channel:process.argv[2]||'chrome',headless:true,args:['--mute-audio']})
try {
  const page=await browser.newPage({viewport:{width:1100,height:900}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(r.url().startsWith('http'))errors.push('unexpected network request')})
  for(const [file,kind] of [['index','matches'],['groups','groups']]){
    const data=JSON.parse(await readFile(new URL(kind+'.json',dir),'utf8'))
    await page.goto(new URL(file+'.html',dir).href)
    assert.equal(await page.locator('#blind').count(),0)
    assert.equal(await page.locator('#song option').count(),data.songs.length+1)
    assert.equal(await page.evaluate(()=>rows.length),data[kind].length)
    if(!data[kind].length)continue
    const group=kind==='groups'
    assert.ok(await page.locator('#clips button').count()>=(group?3:2))
    await page.selectOption('#rate','1.25')
    await page.click('#both')
    await page.waitForFunction(()=>playing===players[0]&&!playing.audio.paused&&!playing.audio.seeking&&playing.audio.currentTime>playing.start+.05)
    assert.equal(await page.evaluate(()=>playing.audio.playbackRate),1.25)
    await page.evaluate(()=>{playing.audio.currentTime=playing.end-.12})
    await page.waitForFunction(()=>playing===players[1]&&!playing.audio.paused&&!playing.audio.seeking)
    await page.click('#stop')
    assert.ok(await page.evaluate(()=>players.every(p=>p.audio.paused)))
    await page.locator('#clips button').last().click()
    await page.waitForFunction(()=>playing===players.at(-1)&&!playing.audio.paused&&!playing.audio.seeking)
    await page.click('#stop')
    await page.setViewportSize({width:390,height:844})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
    console.log(group?'多曲共同起伏':'两曲匹配',data[kind].length,'项，单曲回听与连听通过')
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
