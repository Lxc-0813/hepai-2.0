import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzePitch } from '../src/pitch.js'

const tone = (fn, seconds = 1) => Float32Array.from({length: seconds * 12000},
  (_, i) => .25 * Math.sin(2 * Math.PI * fn(i / 12000)))
test('单频测量误差低于 1%，覆盖率高于 95%', () => {
  for (const hz of [80, 110, 220, 440, 880, 990]) {
    const result = analyzePitch(tone(t => hz * t))
    assert.ok(result.coverage > .95, String(hz))
    assert.ok(Math.abs(result.low / hz - 1) < .01 && Math.abs(result.high / hz - 1) < .01)
    assert.equal(result.highlights.length, 0)
  }
})
test('上扫和下扫能标出不同变化方向', () => {
  for (const direction of [-1,1]) {
    const report = analyzePitch(tone(t => 370*t + direction*90*t*t))
    assert.ok(report.highlights.length > 0)
    assert.equal(Math.sign(report.highlights[0].change), direction)
    assert.ok(report.high > report.low)
  }
})
test('分离人声中弱低八度残留不会压过主音，独奏仍保留基频', () => {
  const samples = Float32Array.from({length:12000}, (_,i) =>
    .3*Math.sin(2*Math.PI*220*i/12000)+.096*Math.sin(2*Math.PI*110*i/12000))
  const vocal = analyzePitch(samples,undefined,true)
  assert.ok(vocal.coverage>.95 && vocal.low>215 && vocal.high<225)
  const solo = analyzePitch(samples)
  assert.ok(solo.low>109 && solo.high<111)
})
test('短输入、静音、直流、白噪声不输出旋律', () => {
  let seed = 29
  const noise = Float32Array.from({length:12000}, () => ((seed = seed * 16807 % 2147483647) / 2147483647) - .5)
  for (const input of [new Float32Array(30), new Float32Array(12000),
      new Float32Array(12000).fill(.6), noise]) {
    const result = analyzePitch(input)
    assert.equal(result.coverage, 0)
    assert.deepEqual(result.highlights, [])
  }
})
test('不跨越长静音区拼接音高变化', () => {
  const data = new Float32Array(36000)
  data.set(tone(t=>250*t))
  data.set(tone(t=>500*t),24000)
  const report = analyzePitch(data)
  assert.ok(report.coverage > .60 && report.coverage < .7)
  assert.equal(report.highlights.length, 0)
})
