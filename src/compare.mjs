// 已对齐的短句。pitch 是半音单位的相对或绝对音高，duration 使用同一时间单位。
// 仅比较特征，调用方负责从录音分段、剔除静音和标记低置信度。
function check(phrase) {
  if (!Array.isArray(phrase) || phrase.length < 4) return 'too-short'
  for (const note of phrase) {
    if (!Number.isFinite(note?.pitch) || !Number.isFinite(note?.duration) || note.duration <= 0)
      return 'invalid-note'
    if (note.reliable === false) return 'unreliable'
  }
  if (phrase.every(n => n.pitch === phrase[0].pitch)) return 'no-contour'
  return null
}

function describe(phrase) {
  const total = phrase.reduce((sum, n) => sum + n.duration, 0)
  const intervals = phrase.slice(1).map((n, i) => n.pitch - phrase[i].pitch)
  if (!Number.isFinite(total) || !intervals.every(Number.isFinite)) return null
  return { intervals, fractions: phrase.map(n => n.duration / total) }
}

function distance(a, b) {
  return a.reduce((sum, x, i) => sum + Math.abs(x - b[i]), 0)
}

// 分开报告音程误差与节奏误差。试听校准前不把它们合成“合拍百分比”。
export function comparePhrases(left, right) {
  const reason = check(left) ?? check(right)
  if (reason) return { comparable: false, reason }
  if (left.length !== right.length) return { comparable: false, reason: 'unaligned' }
  const a = describe(left)
  const b = describe(right)
  if (!a || !b) return { comparable: false, reason: 'out-of-range' }
  const pitchError = distance(a.intervals, b.intervals) / a.intervals.length
  if (!Number.isFinite(pitchError)) return { comparable: false, reason: 'out-of-range' }
  return {
    comparable: true,
    count: left.length,
    meanIntervalErrorSemitones: pitchError,
    rhythmDistance: distance(a.fractions, b.fractions) / 2
  }
}
