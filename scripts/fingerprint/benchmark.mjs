// Generated, non-song event geometry. Each trial has a known index mapping.
// A successful localization must recover at least 75% of the planted pairs
// with no spurious aligned note, not just return any candidate.
import {buildFingerprints,searchPair} from '../../src/fingerprint.mjs'
import {shortlist} from './search.mjs'

const seed = Number(process.argv[2] || 71037), trials = 200
let state = seed
const random = () => (state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296
function sample() {
  let start = 0
  return Array.from({length:10},(_,id) => {
    start += .39+.22*random()
    return {start,end:start+.18+.08*random(),pitch:55+Math.floor(random()*11),id}
  })
}
function transform(notes) {
  const shift = Math.floor(random()*15)-7, scale = .8+.5*random()
  return notes.map(n => ({...n,start:4+scale*n.start,end:4+scale*n.end,pitch:n.pitch+shift}))
}
function perturb(notes) {
  const changed = notes.map(n => {
    const jitter = .08*(random()-.5)
    return {...n,start:n.start+jitter,end:n.end+jitter}
  })
  const k = 2+Math.floor(5*random())
  changed[k].end = Math.min(changed[k].end,changed[k+1].start-.15)
  changed.splice(k+1,0,{pitch:76,start:changed[k+1].start-.14,end:changed[k+1].start-.02,id:null})
  return changed
}
function count() { return {found:0,above:0,localized:0,localizedAbove:0} }
const results = {exact:count(),ornament:count(),wrongPitch:count(),drift:count(),inverse:count(),unrelated:count()}
for (let t=0;t<trials;t++) {
  const notes = sample(), a = buildFingerprints({duration:20,events:notes})
  const exact = transform(notes), ornament = perturb(exact)
  const wrongPitch = ornament.map(n => n.id === 5 ? {...n,id:null,pitch:n.pitch+1} : n)
  const drift = wrongPitch.map(n => {
    const offset = Math.max(0,n.start-exact[4].start)*.2
    return {...n,start:n.start+offset,end:n.end+offset}
  })
  const inverse = notes.map(n => ({...n,pitch:120-n.pitch}))
  for (const [name,events] of Object.entries({exact,ornament,wrongPitch,drift,inverse,unrelated:sample()})) {
    const result = results[name]
    const m = searchPair(a,buildFingerprints({duration:20,events})).matches[0]
    if (!m) continue
    result.found++
    if (m.score >= shortlist) result.above++
    if (name === 'inverse' || name === 'unrelated') continue
    const truth = events.filter(n => n.id !== null).length
    if (m.path.length >= .75*truth && m.path.every(([i,j]) => i===events[j].id)) {
      result.localized++
      if (m.score >= shortlist) result.localizedAbove++
    }
  }
}
console.log({seed,trials,shortlist})
console.table(results)
