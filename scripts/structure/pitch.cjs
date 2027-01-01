// Binary pipe for track-local 12kHz vocal measurements.
const {readFileSync}=require('node:fs')
const {analyzePitch}=require('../../src/pitch.js')
const data=readFileSync(0)
const samples=new Float32Array(data.buffer,data.byteOffset,data.byteLength/4)
const {freq}=analyzePitch(samples,undefined,true)
process.stdout.write(Buffer.from(freq.buffer))
