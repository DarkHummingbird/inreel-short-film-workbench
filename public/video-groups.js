// Time is integer milliseconds internally. Only a cut creates a new camera shot.
export function groupParts(shot) {
  const rows = [...String(shot.action).matchAll(/\[(\d+(?:\.\d)?)-(\d+(?:\.\d)?)s\]\s*(起幅|切镜|延续)\s*([^[]+)/g)]
  let end=0, number=0
  const parts=[]
  for(const [,a,b,mode,detail] of rows) {
    if(Math.round(+a*1000)!==end || +b<=+a || (mode==='起幅')!==!parts.length || !detail.trim())return []
    if(mode!=='延续')number++
    const start=end
    end=Math.round(+b*1000)
    parts.push({start,end,mode,number,detail:detail.trim()})
  }
  return end===shot.duration_ms && rows.map(r=>r[0]).join('').trim()===String(shot.action).trim()?parts:[]
}
function render(parts,base=0){
  return parts.map((p,i)=>'['+((p.start-base)/1000)+'-'+((p.end-base)/1000)+'s] '+(i?p.mode:'起幅')+' '+p.detail).join('\n')
}
export function mergeVideoGroups(a,b){
  const left=groupParts(a),right=groupParts(b)
  if(!left.length||!right.length||!compatible(a,b)||a.duration_ms+b.duration_ms>45000)return null
  const join=k=>[...new Set([...a[k],...b[k]])]
  const merged={...a,duration_ms:a.duration_ms+b.duration_ms,beat_ids:join('beat_ids'),character_ids:join('character_ids'),
    purpose:[...new Set([a.purpose,b.purpose])].join('。'),end_state:b.end_state,
    continuity:[a.continuity,b.continuity].join('。'),dialogue:[...a.dialogue,...b.dialogue],
    action:render([...left,...right.map((p,i)=>({...p,mode:i?p.mode:'切镜',start:p.start+a.duration_ms,end:p.end+a.duration_ms}))])}
  if([merged.action,merged.purpose,merged.continuity].some(x=>x.length>4000))return null
  return merged
}
export function splitVideoGroup(shot,at,id){
  const parts=groupParts(shot), i=parts.findIndex(p=>p.start===at && p.mode==='切镜')
  if(i<1||at%1000||at<2000||shot.duration_ms-at<2000)return null
  const a=render(parts.slice(0,i)),b=render(parts.slice(i),at)
  const lines=[[],[]]
  for(const line of shot.dialogue){
    const cue=text=>text.split(/[^a-zA-Z0-9_-]+/).includes(line.line_id)
    if(cue(a)===cue(b))return null
    lines[cue(a)?0:1].push(line)
  }
  if(lines.flat().some((l,n)=>l!==shot.dialogue[n]))return null
  return [{...shot,action:a,duration_ms:at,dialogue:lines[0],end_state:parts[i-1].detail},
    {...shot,shot_id:id,action:b,duration_ms:shot.duration_ms-at,dialogue:lines[1],
      start_state:parts[i].detail,framing:parts[i].detail,camera:'承接前组，按本组起幅重新取景',continuity:'从前组切入。'+shot.continuity}]
}

// Edited rows can span the same beat. A unique explicit cue takes priority
// over the former owner. Preserve legacy untimed boards without cue tags.
export function cueOwners(shots,beats){
  const owners=new Map()
  for(const s of shots){
    if(!groupParts(s).length)continue
    const tokens=new Set(s.action.split(/[^a-zA-Z0-9_-]+/))
    for(const id of s.beat_ids)for(const l of beats.get(id)?.dialogue??[]){
      if(tokens.has(l.line_id))owners.set(l.line_id,owners.has(l.line_id)?null:s.shot_id)
    }
  }
  return owners
}

export function continuousPlace(a,b){
  if(a.scene_group_id && b.scene_group_id && a.scene_group_id!==b.scene_group_id)return false
  const place=(scene)=>{
    const text=String(scene??'').replace(/\s+/g,'')
    const time=text.match(/(?:^|[，,·])((?:白天|日间|日|夜晚|深夜|夜|清晨|凌晨|傍晚|黄昏|早晨|上午|下午|正午))(?=[，,·]|$)/)?.[1]
    // Compare the place, not a following camera, actor or light note.
    const location=text.replace(/^(?:同一夜|同一晚|当晚|同日|当日|同一时间|同一时刻)[，,·]/,'')
      .replace(/[，,·](?:停业当夜|散场后|[^，,·]*(?:方向|站位|机位|仍亮|亮着|光线|光源|不变|接前|视角)).*$/,'')
      .replace(/[。.]$/,'')
    const key=location.replace(/[（(](?:正叙起点|接上|承接|连续|同一|延续|反打|近景|特写|全景|侧拍|正面|侧面|俯拍|仰拍|过肩)[^）)]*[）)]/g,'')
      .replace(/^(?:白天|日间|日|夜晚|深夜|夜|清晨|凌晨|傍晚|黄昏|早晨|上午|下午|正午)[，,·]/,'')
      .replace(/[，,·](?:近景|特写|全景|侧拍|反打|正面|侧面|俯拍|仰拍|过肩)$/,'')
    const spots=key.split(/与相连的|及相连的|连通的|与|及/).map(s=>s.replace(/(?:窗边|桌边|桌旁|门边|门旁|过道旁|(?:中段|前段|后段)?过道|走道)$/,'')||s)
    return {text,time,key,spots}
  }
  const x=place(a.scene),y=place(b.scene)
  if(!x.key||!y.key||x.time&&y.time&&x.time!==y.time)return false
  if(x.text!==y.text && /预叙|闪回|倒叙|次日|翌日|正叙起点|回到现实|[年月天时分秒]后|更早|时空跳转/.test(y.text))return false
  if(x.text!==y.text && /预叙|闪回|倒叙/.test(x.text) && !/接上|承接|延续/.test(y.text))return false
  if(x.key===y.key || a.scene_group_id && a.scene_group_id===b.scene_group_id)return true
  return x.spots.some(s=>s.length>=2 && y.spots.includes(s))
}

export function compatible(a,b){
  return a.scene_group_id && a.scene_group_id===b.scene_group_id && continuousPlace(a,b) && !/独立生成|时空跳转|造型重置|主光重置|闪回|回接|次日|翌日/.test(b.continuity) &&
    !/回接/.test(a.continuity)
}
