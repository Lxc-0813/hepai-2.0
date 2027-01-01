// Only these aggregate features may cross the local playlist boundary.
const preferenceAxes = {
  melody:{title:'旋律跨度',labels:['同音','1–2 半音','3–4 半音','5 半音及以上'],get:t=>t.bins},
  rhythm:{title:'起音间隔',labels:['不到 0.2 秒','0.2–0.3 秒','0.3–0.5 秒','至少 0.5 秒'],get:t=>t.timing},
  motion:{title:'和声根音变化',labels:['根音不变','移动 1–2 半音','移动 3–4 半音','四度或五度','三全音'],get:t=>t.band?.motion},
  degrees:{title:'和弦根音级数',labels:['主音','升一','二级','降三','三级','四级','升四','五级','降六','六级','降七','七级'],get:t=>t.band?.functions},
  accents:{title:'伴奏重音位置',labels:['靠近拍点','两拍中间','其他位置'],get:t=>t.band?.accents},
  density:{title:'伴奏起音密度',labels:['每秒少于 1.5 次','每秒 1.5–3 次','每秒至少 3 次'],get:t=>{
    const v=t.band?.pulseRate
    return v==null ? null : [v<1.5,v>=1.5 && v<3,v>=3].map(Number)
  }},
  energy:{title:'后段与前段能量',labels:['降低超过 3 dB','变化在 3 dB 内','升高超过 3 dB'],get:t=>{
    const v=t.band?.energy
    return v==null ? null : [v< -3,Math.abs(v)<=3,v>3].map(Number)
  }}
}
function preferenceSummary(profile) {
  const axes={}
  for(const [id,axis] of Object.entries(preferenceAxes)) {
    const data=profile.valid.map(r=>axis.get(r.track)).filter(Boolean)
    const distribution=data.length<3 ? null : axis.labels.map((_,i)=>
      Number((data.reduce((sum,x)=>sum+x[i],0)/data.length).toFixed(6)))
    axes[id]={count:data.length,distribution}
  }
  return {format:'hepai-preferences',version:1,selected:profile.selected.length,valid:profile.valid.length,axes}
}

function parseSummary(text) {
  let value
  try {value=JSON.parse(text)} catch {throw Error('请选择合拍导出的偏好摘要 JSON。')}
  const fail = ()=>{throw Error('摘要格式或统计值异常，请重新导出。')}
  const exact=(obj,keys)=>{
    if (!obj || Array.isArray(obj) || typeof obj!=='object' || Object.keys(obj).length!==keys.length ||
        keys.some(k=>!Object.hasOwn(obj,k))) fail()
  }
  exact(value,['format','version','selected','valid','axes'])
  if (value.format!=='hepai-preferences' || value.version!==1) throw Error('摘要版本不兼容，请使用同版合拍。')
  if (!Number.isSafeInteger(value.selected) || !Number.isSafeInteger(value.valid) ||
      value.valid<0 || value.selected<value.valid) fail()
  exact(value.axes,Object.keys(preferenceAxes))
  for(const [id,axis] of Object.entries(preferenceAxes)) {
    const stat=value.axes[id]
    exact(stat,['count','distribution'])
    const {count,distribution:p}=stat
    if (!Number.isSafeInteger(count) || count<0 || count>value.valid) fail()
    if (['melody','rhythm'].includes(id) && count!==value.valid) fail()
    if (count<3) {
      if (p!==null) fail()
    } else if (!Array.isArray(p) || p.length!==axis.labels.length ||
      p.some(x=>!Number.isFinite(x) || x<0 || x>1) || Math.abs(p.reduce((a,b)=>a+b,0)-1)>.00001) fail()
  }
  return value
}

function comparePreferences(own,other) {
  return Object.entries(preferenceAxes).map(([id,axis])=>{
    const a=own.axes[id],b=other.axes[id]
    const info={id,title:axis.title,counts:[a.count,b.count]}
    if (!a.distribution || !b.distribution) return {...info,unknown:true}
    const items=axis.labels.map((label,i)=>{
      const left=a.distribution[i],right=b.distribution[i]
      return {label,left,right,delta:left-right,common:Math.min(left,right)}
    })
    const shared=items.reduce((x,y)=>x.common>=y.common ? x : y)
    const difference=items.reduce((x,y)=>Math.abs(x.delta)>=Math.abs(y.delta) ? x : y)
    return {...info,shared,difference,items}
  })
}

// No song identity or audio is available from the other listener. Rank
// candidates on dimensions measured on both sides of the comparison.
function recommendTracks(profile,other) {
  if (profile.valid.length<3 || other.valid<3) return []
  const ids=['melody','rhythm']
  const harmonic=profile.valid.filter(r=>r.track.band?.motion)
  if (other.axes.motion.distribution && harmonic.length>=3) ids.push('motion')
  const weights={melody:.5,rhythm:.3,motion:.2}
  return profile.valid.map(row=>{
    const parts=[]
    let distance=0
    for(const id of ids) {
      const local=preferenceAxes[id].get(row.track), target=other.axes[id].distribution
      if (!local || !target) {
        // Missing harmony cannot be treated as an exact fit.
        distance+=weights[id]*.5
        continue
      }
      const error=local.reduce((s,x,i)=>s+Math.abs(x-target[i]),0)/2
      parts.push({id,error})
      distance+=weights[id]*error
    }
    return {row,distance,parts}
  }).filter(x=>x.row.track.example?.notes.length>=2).sort((a,b)=>a.distance-b.distance)
}

// Verify the displayed feature on the exact local phrase before offering it.
function preferenceExample(profile,axis,context) {
  const target=axis.items.indexOf(axis.shared)
  let best=0, example
  for (const row of profile.valid) {
    if (axis.id==='motion') {
      const notes=row.track.band?.clip
      if (!notes?.length) continue
      const found=notes.some((n,i)=>{
        if (!target) return n.end-n.start>=1
        if (!i) return false
        const delta=Math.abs(n.root-notes[i-1].root), d=Math.min(delta,12-delta)
        return (d===0?0:d<=2?1:d<=4?2:d===5?3:4)===target
      })
      if (found) return {row,clip:{start:notes[0].start,end:notes.at(-1).end,notes,chords:true}}
      continue
    }
    for(const clip of row.track.phrases) {
      if(context && !context(row.track,clip)) continue
      const hits=[]
      for (const [i,step] of clip.steps.entries()) {
        const jump=Math.abs(step), s=clip.notes[i+1].start-clip.notes[i].start
        const bin=axis.id==='melody' ? (jump===0?0:jump<=2?1:jump<=4?2:3) : (s<.2?0:s<.3?1:s<.5?2:3)
        if(bin===target) hits.push(i)
      }
      if(hits.length/clip.steps.length>best) {
        best=hits.length/clip.steps.length
        example={row,clip:{...clip,focus:hits[0],focusLength:2}}
      }
    }
  }
  return example
}

if (typeof module!=='undefined') module.exports={preferenceAxes,preferenceSummary,parseSummary,comparePreferences,recommendTracks,preferenceExample}
