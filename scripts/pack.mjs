// No external resources. Pin inline scripts so the portable HTML also works offline.
import './prepare.mjs'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')
let html = await read('index.html')
const sources = []
for (const name of ['local/engine.js', 'src/pitch.js', 'src/score.js', 'src/rhythm.js',
  'src/evaluate.js', 'src/separate.js', 'src/arrangement.js', 'src/phrase-rules.js', 'src/profile.js', 'src/playlist.js',
  'src/patterns.js', 'src/app.js', 'src/profile-view.js', 'src/batch.js', 'src/mapping.js',
  'src/preferences.js', 'src/preference-panel.js', 'src/playlist-report.js', 'src/cloud.js']) {
  const code = (await read(name)).replace(/\r\n?/g, '\n')
  const tag = '<script src="' + name + '"></script>'
  if (!html.includes(tag) || /<\/script/i.test(code)) throw new Error('无法内嵌 ' + name)
  html = html.replace(tag, () => '<script>' + code + '</script>')
  sources.push("'sha256-" + createHash('sha256').update(code).digest('base64') + "'")
}
html = html.replace("script-src 'self' file:", 'script-src ' + sources.join(' '))
await mkdir(new URL('dist/', root), {recursive:true})
await writeFile(new URL('dist/合拍2.0.html', root), html)
