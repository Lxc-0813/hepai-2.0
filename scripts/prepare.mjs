// Build-time downloads only. No track data or user credentials are involved.
import {createHash} from 'node:crypto'
import {readFile, mkdir, writeFile, rename} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

process.chdir(fileURLToPath(new URL('../',import.meta.url)))
await mkdir('local', {recursive:true})
const model = 'sherpa-onnx-spleeter-2stems-fp16'
const npm = 'onnxruntime-web-1.22.0.tgz'
async function unpack(name, url, checksum) {
  const path = 'local/' + name
  const valid = async file => {
    try { return createHash('sha256').update(await readFile(file)).digest('hex') === checksum }
    catch { return false }
  }
  if (!await valid(path)) {
    console.log('正在获取 ' + name)
    execFileSync('curl', ['-fL', '--retry','3','--connect-timeout','25',url,'-o',path+'.part'],{stdio:'inherit'})
    if (!await valid(path+'.part')) throw Error(name + ' 校验不一致，已停止打包')
    await rename(path+'.part', path)
  }
  execFileSync('tar', ['-xf',path,'-C','local'])
}
await unpack('spleeter.tar.bz2',
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/'+model+'.tar.bz2',
  'd54561979bd2e08a51e7dbd99ac36bb47564e089eefd403636dbca93e811bba2')
await unpack(npm,'https://registry.npmjs.org/onnxruntime-web/-/'+npm,
  'e293551f9d36d003e293d0f2937fee7b3dfdcef76d71d1449b55e2d4157c7aea')
const base64 = path => readFile('local/'+path,'base64')
const pkg = 'package/dist/ort-wasm-simd-threaded.'
const assets = {
  runtime: await base64('package/dist/ort.wasm.min.mjs'),
  loader: await base64(pkg+'mjs'),
  wasm: await base64(pkg+'wasm'),
  vocals: await base64(model+'/vocals.fp16.onnx'),
  backing: await base64(model+'/accompaniment.fp16.onnx')
}
const notices = await Promise.all(['spleeter','onnxruntime'].map(x=>readFile('docs/licenses/'+x+'.txt','utf8')))
await writeFile('local/engine.js','/*\n'+notices.join('\n')+'*/\nwindow.models = '+JSON.stringify(assets)+';\n')
