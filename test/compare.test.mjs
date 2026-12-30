import test from 'node:test'
import assert from 'node:assert/strict'
import { comparePhrases } from '../src/compare.mjs'

// 人工构造的非乐曲特征，不读取音频或个人数据。
const fixture = [0, 1.3, -2.1, 4.7, 0.2].map((pitch, i) =>
  ({ pitch, duration: [2, 1, 1, 2, 4][i] }))
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10)
const shift = (offset, speed) => fixture.map(n =>
  ({ pitch: n.pitch + offset, duration: n.duration / speed }))

test('移调整体音高和改变演奏速度不改变两个距离', () => {
  for (const offset of [-12, 0, 5, 9]) for (const speed of [0.7, 1, 1.25]) {
    const result = comparePhrases(fixture, shift(offset, speed))
    assert.equal(result.comparable, true)
    close(result.meanIntervalErrorSemitones, 0)
    close(result.rhythmDistance, 0)
  }
})
test('相同节奏、相反走向只影响音程误差', () => {
  const opposite = fixture.map(n => ({ ...n, pitch: -n.pitch }))
  const result = comparePhrases(fixture, opposite)
  close(result.meanIntervalErrorSemitones, 8)
  close(result.rhythmDistance, 0)
})
test('相同旋律、局部时长互换只影响节奏距离', () => {
  const different = fixture.map((n, i) => ({ ...n, duration: [4, 1, 1, 2, 2][i] }))
  const result = comparePhrases(fixture, different)
  close(result.rhythmDistance, 0.2)
  close(result.meanIntervalErrorSemitones, 0)
  assert.deepEqual(comparePhrases(different, fixture), result)
})
test('静音、缺音、低置信和未对齐的短句不能强行对比', () => {
  const change = patch => [{ ...fixture[0], ...patch }, ...fixture.slice(1)]
  for (const [input, reason] of [
    [null, 'too-short'], [[], 'too-short'], [fixture.slice(0, 3), 'too-short'],
    [fixture.slice(1), 'unaligned'], [change({pitch: NaN}), 'invalid-note'],
    [change({pitch: null}), 'invalid-note'], [change({duration: 0}), 'invalid-note'],
    [change({reliable: false}), 'unreliable'],
    [fixture.map(n => ({ ...n, pitch: 0 })), 'no-contour'],
    [fixture.map(n => ({ ...n, duration: Number.MAX_VALUE })), 'out-of-range']
  ]) {
    for (const args of [[input, fixture], [fixture, input]])
      assert.deepEqual(comparePhrases(...args), { comparable: false, reason })
  }
})
