import {groupParts,mergeVideoGroups,splitVideoGroup} from '../public/video-groups.js'
import {compatible} from '../public/video-groups.js'
import {boardFeedback} from './contracts.ts'

function replace(board:any,shots:any[],input:any){
  const next={...board,result:{...board.result,shots:shots.map((s,i)=>({...s,order:i+1}))}}
  return boardFeedback(next,input,true).length?board:next
}

// Estimate the number of requests with the script budget, enforce limits using
// the compiled clock. Never change a cut, a spoken line or the total duration.
export function packBoard(board:any,input:any){
  if(board?.status!=='ok'||!board.result?.shots?.length || boardFeedback(board,input,true).length)return board
  const shots=board.result.shots
  const beats=new Map<string,any>(input.approved_script.beats.map(b=>[b.beat_id,b]))
  const ids=shots.flatMap(s=>s.beat_ids)
  const uses=new Map()
  for(const id of ids)uses.set(id,(uses.get(id)??0)+1)
  const weights=shots.map(s=>s.beat_ids.reduce((n,id)=>n+beats.get(id)?.budget_ms/uses.get(id),0))
  // Minimise requests, then prefer balanced groups and intact performances.
  // Script load is soft. An explicitly chosen per-video length takes precedence.
  const target=input.segment_seconds*1000
  const best=[...Array(shots.length),{cost:0,next:shots.length}]
  for(let i=shots.length-1;i>=0;i--){
    let ms=0,load=0
    for(let j=i;j<shots.length;j++){
      if(j>i&&!compatible(shots[j-1],shots[j]))break
      const s=shots[j]
      ms+=s.duration_ms
      if(ms>45000)break
      load+=weights[j]>0?weights[j]:s.duration_ms
      const last=beats.get(s.beat_ids.at(-1))
      const handoff=/(?:递给|递到|递向|交接|伸手递|易手|交到)/.test(s.action+' '+s.continuity)
      const split=j+1<shots.length&&compatible(s,shots[j+1])
      const penalty=split?(handoff?0.8:/^连续表演/.test(last?.audience_arc?.transition_intent)?0.12:0):0
      const cost=best[j+1].cost+penalty+(target
        ? 0.1+((ms-target)/target)**2
        : 1+(ms/45000)**2/2+Math.max(0,load/45000-1)*4)
      if(!best[i]||cost<best[i].cost)best[i]={cost,next:j+1}
    }
  }
  const packed:any[]=[]
  for(let i=0;i<shots.length;){
    let current=shots[i]
    const end=best[i].next
    while(++i<end){
      const merged=mergeVideoGroups(current,shots[i])
      if(!merged)packed.push(current)
      current=merged??shots[i]
    }
    packed.push(current)
  }
  return packed.length<shots.length?replace(board,packed,input):board
}

// Only expose safe edits of the unpublished timeline, never unrestricted JSON.
export function groupChoices(shots:any[]){
  const keys:string[]=[]
  for(const [i,s] of shots.entries()){
    const b=shots[i+1]
    if(b&&compatible(s,b)&&mergeVideoGroups(s,b))keys.push('合并/'+s.shot_id+'/'+b.shot_id)
    if(/回接/.test(s.continuity))continue
    for(const p of groupParts(s)){
      if(p.mode==='切镜'&&splitVideoGroup(s,p.start,'NEW'))keys.push('拆分/'+s.shot_id+'/'+p.start/1000)
    }
  }
  return keys
}
export function applyGroupChoice(board:any,input:any,key:string){
  const rows=board.result.shots.slice()
  if(!groupChoices(rows).includes(key))return board
  const [op,id,arg]=key.split('/')
  const i=rows.findIndex(s=>s.shot_id===id)
  if(op==='合并')rows.splice(i,2,mergeVideoGroups(rows[i],rows[i+1]))
  else{
    let n=rows.length+1
    while(rows.some(s=>s.shot_id==='G'+n))n++
    const pair=splitVideoGroup(rows[i],Number(arg)*1000,'G'+n)
    if(!pair)return board
    rows.splice(i,1,...pair)
  }
  return replace(board,rows,input)
}
