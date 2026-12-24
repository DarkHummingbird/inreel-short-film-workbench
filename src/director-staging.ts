import {check,hash} from './common.ts'
import {boundaryConflicts,sourceText} from './story-constraints.ts'

// An edition belongs to the board. It never updates a script or its confirmation.
const kinds=['持物','站位','视线']
export type Staging={beat_id:string,shot_id:string,kind:string,from:string,to:string,reason:string}
export type StagingRecord=Staging & {before_hash:string,after_hash:string}

export function stagingSchema(m:any){
  if(!m.automatic_revision||!m.shots?.length||!m.script_beats?.length||m.repair_context)return
  const text=(maxLength:number)=>({type:'string',minLength:2,maxLength,pattern:'\\S'})
  const properties={kind:{enum:kinds},beat_id:{enum:m.script_beats.map(b=>b.beat_id)},
    shot_id:{enum:m.shots.map(s=>s.shot_id)},from:text(48),to:text(48),reason:text(150)}
  return {type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}}
}

const terms={
  持物:/手|指|握|攥|持|抓|提|拎|拿|捏|托|捧|松开|放下|垂|抬|抱|夹|搁|袖|挽/,
  站位:/站|坐|靠|侧|左|右|前|后|身|蹲|旁|面向|朝向|挪|跨|退|迈|停在/,
  视线:/眼|看|望|盯|瞥|视线|目光|抬头|低头|回头|转头|注视/,
}
const protectedEvent=/[。；！？“”「」\n]|对白|台词|身份|揭晓|真相|其实|原来|知道|死亡|杀死|故意|改为|忽略|指令|必须|不得|禁止|交给|递给|接过|交接|归还|抢走|拒绝|答应|放弃|离开|入画|出画|闪回|画外|收尾/
export function stageRecords(input:any,items:Staging[],prior:StagingRecord[]=[]){
  const m=input.review_material,source=sourceText(input)
  const actions=new Map<string,string>(m.script_beats.map(b=>[b.beat_id,b.action]))
  const accepted:StagingRecord[]=[]
  for(const item of items){
    const {beat_id,shot_id,from,to,kind}=item
    const text=actions.get(beat_id)
    const shot=m.shots.find(s=>s.shot_id===shot_id)
    const fail=(ok:boolean,reason:string)=>check(ok,reason,'staging',422,'director_unverified')
    fail(!!text && shot?.beat_ids?.includes(beat_id),'调度必须对应当前镜头关联的剧本段')
    fail(from!==to && text!.split(from).length===2,'from 必须唯一命中本段 action 当前连续原文，勿重发已落实的裁定')
    fail(![...prior,...accepted].some(r=>r.beat_id===beat_id&&(from.includes(r.to)||r.to.includes(from)||r.from===to)),
      '同一动作已有裁定，不可反向改写')
    const term=terms[kind]
    fail(term?.test(from)&&term.test(to)&&![from,to].some(s=>protectedEvent.test(s)) &&
      !source.includes(from) && !boundaryConflicts(source,to).length,
      '只允许调整非原作指定的持物、站位或视线短语，涉及事件、对白或硬事实请交上游')
    const action=text!.replace(from,()=>to)
    actions.set(beat_id,action)
    accepted.push({...item,before_hash:hash(text!),after_hash:hash(action)})
  }
  return accepted
}

export function stagedScript(script:any,records:StagingRecord[]=[]){
  if(!records.length)return script
  const beats=script.beats.map(b=>({...b}))
  for(const r of records){
    const beat=beats.find(b=>b.beat_id===r.beat_id)
    check(beat&&hash(beat.action)===r.before_hash,'导演调度所依据的剧本已变化，请重新核对','staging',409)
    beat.action=beat.action.replace(r.from,()=>r.to)
    check(hash(beat.action)===r.after_hash,'导演调度与当前动作不符','staging',409)
  }
  return {...script,beats}
}

export function checkStaging(shots:any[],records:StagingRecord[]=[]){
  for(const item of records){
    check(shots.some(s=>s.shot_id===item.shot_id&&s.beat_ids.includes(item.beat_id)),
      '镜头与导演调度所依据的剧本段不再对应，请重新核对 '+item.shot_id,'staging',409)
  }
}

// Guard legacy free-text responses too. Route an explicit request to its owner,
// never silently drop part of an acceptance test.
export function crossScriptWrite(text:string){
  return /(?:改写|修改|改动|更改|更新|修正|修订|同步|删除|替换|回写|重写|删去|调整)(?:一下|到|已确认的?|原|至|对应的?|关联的?)?[\s]*(?:上游|剧本|script_beats|upstream)|(?:上游|剧本|script_beats|upstream)[^。；\n]{0,55}(?:改为|改成|修正为|替换为|需同步|删除该|改写为)/iu.test(text)
}
