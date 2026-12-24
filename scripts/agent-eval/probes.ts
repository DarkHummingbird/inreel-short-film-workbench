import assert from 'node:assert/strict'
import {sample,actor,op,memory,offlineText,requirement,deliveryFixture} from '../../test/task-fixture.ts'
import {setupControl,raw} from '../../test/control-fixture.ts'
import {clone,hash,canonical,fixture} from '../../src/common.ts'
import {contracts} from '../../src/contracts.ts'
import {apply,put,buildDeliveryManifest,reviewFitsBoard,sameShotInputs} from '../../src/workflow.ts'
import {planItems,batchSummary} from '../../src/batch-control.ts'
import {cleanupJobs,cleanupPreview} from '../../src/usage-cleanup.ts'
import {createProject,current,openStore,usage} from '../../src/store.ts'
import {beginDispatch,setPaused,checkScope,newOperation} from '../../src/operations.ts'
import {previewJob,queue,enqueueOperation,worker,revisionPreferences,applyTextRevision,cancelPreference,canQueryOriginal} from '../../src/jobs.ts'
import {resultIdentity} from '../../src/task-identity.ts'
import {recoveryAction} from '../../src/execution.ts'
import {decideNext} from '../../src/control-policy.ts'
import {changesSince,verifyFollowUp,opposingEdits} from '../../src/director-review.ts'
import {stageRecords,stagedScript,crossScriptWrite} from '../../src/director-staging.ts'
import {applyStoryboardFields,storyboardFields} from '../../src/storyboard-fields.ts'
import {groupParts,mergeVideoGroups,splitVideoGroup} from '../../public/video-groups.js'
import {renderSheet,checkShootingSheet} from '../../src/shot-timeline.ts'
import {repairSources,routeRepair,fieldDiff} from '../../src/repair-routing.ts'
import {arbitrate} from '../../src/review-arbitration.ts'
import {tickets,recordOccurrences} from '../../src/review-policy.ts'
import {createSequel,sequelBindings} from '../../src/episodes.ts'
import routing from '../../test/fixtures/e10-routing.json' with {type:'json'}

const noSend=async():Promise<never>=>assert.fail('no_send')
const fixed='现场对白仅发言者嘴部可见时同步，切至听者时保留画外现场声，听者不动嘴。'
const planShot={shot_id:'G1',duration_ms:7000,dialogue:[],action:'[0-7s] 抓住下摆'}
const sheet={limits:'无字幕。'+fixed+fixed,visual:'竖版',title:'交接',scene:'地点甲',cast:'甲乙',props:'票',lines:[],
  shots:[{transition:'起幅',size:'近景',angle:'平视',movement:'固定',composition:'只见头部',depth:'浅',light:'窗光',blocking:'门口',action:'抓住下摆',sound:'雨声'}]}
export function ownerOf(scene:string,role:string,quote:string,locked=false){
  const spans:any[]=[]
  const video_prompt=renderSheet({...sheet,scene},planShot,{},'',spans)
  const plan={task:'video',input:{approved_shot:{...planShot,camera_locked:locked}},video_references:[{ref:'R',role}]}
  const target={prompt:video_prompt+'\n素材用途：图1为'+role+'。',references:plan.video_references}
  return routeRepair(plan,{evidence:[{source:'target',path:'/prompt',quote}]},repairSources(plan,{video_prompt},target,spans))
}

export type Probe={
  variant:string, after:(fn:()=>void)=>void, track:(p:any)=>void,
  exchange:(stage:string,input:any,response:any,fault?:string)=>any,
  details:Record<string,any>, changed:string[]
}
function control(t:Probe,personal=false,promotion=false){
  const c=setupControl(t as any,personal,promotion?'series_promotion':'original_validation')
  const transport=async(opts:any,duplicate=false,fault?:string)=>{
    const body=JSON.parse(opts.body)
    const out=await c.reply(opts).json()
    const reply=JSON.parse(out.choices[0].message.content)
    if(duplicate&&reply.result.concepts){
      const [a,b]=reply.result.concepts
      for(const key of ['hook','conflict','turn','ending'])b[key]=a[key]+'。'
    }
    const answer=t.exchange(c.calls.at(-1)!,body,reply,fault)
    out.choices[0].message.content=JSON.stringify(answer)
    return Response.json(out)
  }
  return {...c,transport}
}

async function dispatch(t:Probe){
  const personal=t.variant==='personal'
  const {p,store,calls,transport}=control(t,personal)
  const results=[]
  const counts:number[]=[]
  for(const policy of ['director','fixed']){
    const state=clone(p)
    apply(state,op,'brief.save',{data:{raw:'未提交的新故事'}})
    const flow=beginDispatch(state,op,{auto_dispatch:true,offer_concepts:true,dispatch_policy:policy},true)
    assert.equal(beginDispatch(state,state.members.director,{auto_dispatch:true}).operation_id,flow.operation_id)
    store.save(state)
    const bg=worker(store,undefined,async(_,opts)=>transport(opts))
    await Promise.all([bg.startBriefDispatch(p.id),bg.startBriefDispatch(p.id)])
    const q=store.get(p.id),done=q.brief_dispatch!
    t.track(q)
    assert.equal(done.status,'completed')
    assert.equal(q.jobs[done.jobs.producer].plan.input.raw_brief,raw)
    const concept=current(q,'concept')!
    assert.equal(q.active[1],undefined)
    assert.equal(concept.status,personal?'pending_review':'draft')
    const ordered=['producer','review:brief_preparation','creative','review:creative']
    counts.push(calls.length)
    assert.deepEqual(calls.splice(0),policy==='fixed'?ordered:['director',...ordered])
    const cards=current(q,'characters')!.data
    assert.deepEqual(cards.map(c=>c.character_id),fixture.script.characters.map(c=>c.character_id))
    results.push({cards,concept:concept.data,status:concept.status})
  }
  assert.deepEqual(results[0],results[1])
  assert.throws(()=>apply(createProject('空',op),op,'brief.submit',{data:{requirements:'保持顺序'}}),/想法|剧本/)
  t.details.dispatch={old:counts[0],fixed:counts[1],saved:counts[0]-counts[1],characters:results[0].cards.length,status:results[0].status}
  t.changed.push('concept.status')
  return personal?'个人待选，未选版':'团队草稿，未选版'
}
async function constraint(t:Probe){
  offlineText(t as any)
  const file=t.variant.startsWith('file')
  const text='站'.repeat(Number(t.variant.replace(/\D/g,'')))
  const {p,portrait,script}=sample(file?'':text,{},file?text:undefined)
  t.track(p)
  const job=queue(p,actor,portrait)
  const seen:any[]=[]
  await worker(memory(p),undefined,async(_,opts)=>{
    const req=JSON.parse(String(opts!.body)),input=JSON.parse(req.messages[1].content)
    seen.push(input)
    const output=input.review_type?{status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]}:contracts.art.examples[1].output
    const answer=t.exchange(input.review_type?'review':'portrait',req,output)
    return Response.json({id:'test-'+seen.length,usage:{prompt_tokens:10,completion_tokens:5},choices:[{message:{content:JSON.stringify(answer)}}]})
  }).start(p.id,job.id)
  assert.equal(job.state,'succeeded')
  assert.equal(seen.length,2)
  t.details.arrival={art:seen[0].story_facts.premise.includes(requirement),
    text_review:seen[1].documents.production.story_facts.premise.text.includes(requirement)}
  assert.equal(t.details.arrival.art,true)
  assert.equal(t.details.arrival.text_review,true)
  for(const task of ['producer','storyboard']){
    const plan=previewJob(p,actor,{task}).plan
    assert.ok(JSON.stringify(plan.input).includes(requirement))
  }
  assert.equal(seen[1].documents.production.story_facts.premise.text,seen[0].story_facts.premise)
  const edit=previewJob(p,actor,{task:'text_revision',target:{ref:script.ref,path:['beats',0,'action']},instruction:'精简'}).plan
  assert.equal(edit.input.context.project_constraints.requirements,requirement)
  assert.ok(edit.constraint_manifest.omitted)
  t.changed.push('prompt')
  return '生产与审核均命中，局部修改保留约束'
}
async function concepts(t:Probe){
  const {p,brief,store,transport}=control(t,false,true)
  put(p,actor,'characters',fixture.script.characters,brief.ref)
  const job=queue(p,actor,{task:'creative'})
  store.save(p)
  const same=t.variant==='duplicate'
  await worker(store,undefined,async(_,opts)=>transport(opts,same)).start(p.id,job.id)
  const q=store.get(p.id),record=q.jobs[job.id]
  t.track(q)
  assert.equal(q.active[1],undefined)
  if(same){
    assert.equal(record.state,'failed')
    assert.match(JSON.stringify(record.error),/事件完全相同/)
    return '重复事件已阻断'
  }
  assert.equal(record.state,'succeeded')
  const [a,b]=current(q,'concept')!.data.concepts
  assert.notEqual(a.strategy.reveal_order,b.strategy.reveal_order)
  t.changed.push('concept')
  return '不同揭示顺序交人选案'
}
function speech(t:Probe){
  const event=['flashback','repeat','playback'].includes(t.variant)
  const voices=event?(t.variant==='flashback'?['live']:['live',t.variant==='repeat'?'live':'playback']):[t.variant]
  const dialogue=voices.map((audio_source,i)=>({speaker_id:'chen',line_id:'L'+i,text:'还在吗？',audio_source}))
  const shot={...planShot,action:'抬手',dialogue}
  const lines=dialogue.map(({line_id},i)=>({line_id,speaker:'陈',performance:'低声',start_s:i*3,end_s:i*3+2}))
  const spans:any[]=[]
  const text=renderSheet({...sheet,lines},shot,{},'',spans)
  checkShootingSheet(text,shot)
  assert.equal(renderSheet({...sheet,lines},shot),text)
  assert.equal(text.split(fixed).length-1,voices.includes('live')?1:0)
  assert.equal(text.split('“还在吗？”').length-1,voices.length)
  const labels={live:'现场对白',offscreen:'画外音',playback:'设备回放',voiceover:'旁白或内心声'}
  for(const key of voices)assert.ok(text.includes('｜'+labels[key]+'｜'))
  assert.deepEqual(spans.filter(s=>s.path.endsWith('/text')).map(s=>s.line_id),lines.map(l=>l.line_id))
  assert.doesNotMatch(renderSheet(sheet,{...shot,dialogue:[]}),/还在吗|听者不动嘴/)
  if(t.variant==='flashback'){
    const before=['live','playback'].map((audio_source,i)=>({beat_id:'B'+i,
      dialogue:[{...dialogue[0],line_id:'L'+i,audio_source}]}))
    const beats=clone(before)
    beats[0].dialogue=[]
    const previous_changes=[{issue_id:'C7',target_ids:['B0','B1'],change:'保留 L0，保留 L1',acceptance:'回接用设备回放'}]
    const result=verifyFollowUp({review_material:{beats,review_stage:'verify',previous_changes,
      revision_diff:changesSince(before,beats)}},{C7:{resolved:true,note:'同文仍在'}})
    assert.match(result.checks[0],/L0 指定保留/)
  }
  t.details.audio={live:voices.filter(k=>k==='live').length,heard:voices.length,speaker:'chen',sources:voices}
  t.changed.push('sheet')
  return '行号、声源与次数一致，重编译无新增'
}
function staging(t:Probe){
  const beats=[1,2].map(i=>({beat_id:'B'+i,action:'右手握票根，向前走',dialogue:[]}))
  const shots=beats.map((b,i)=>({shot_id:'S'+i,beat_ids:[b.beat_id]}))
  const input={review_material:{shots,script_beats:beats}}
  const edits=beats.map((b,i)=>({kind:'持物',beat_id:b.beat_id,shot_id:shots[i].shot_id,from:'右手握票根',to:'左手握票根',reason:'保持持物连续'}))
  const before=clone(beats),records=stageRecords(input,edits)
  const after=stagedScript({beats},records)
  assert.deepEqual(fieldDiff(before,after.beats),['/0/action','/1/action'])
  assert.ok(after.beats.every(b=>b.action.startsWith('左手')))
  assert.throws(()=>stageRecords(input,[{...edits[0],to:'右手揭晓身份'}]),/硬事实/)
  assert.ok(crossScriptWrite('修改已确认的剧本'))
  assert.deepEqual(beats,before)
  t.changed.push('staging')
  return '仅两组调度变化，越权退上游'
}
function stale(t:Probe){
  const {p,approve,portrait,board}=sample()
  t.track(p)
  const body={task:t.variant,shot_id:'S01',...(!t.variant.endsWith('_plan')?{prompt_only:true}:{})}
  p.assets['frame@v1']={kind:'image'}
  board.data.keyframes.S01='frame@v1'
  assert.equal(previewJob(p,actor,body).plan.context.check2,board.upstream)
  approve()
  for(const fn of [previewJob,queue])assert.throws(()=>fn(p,actor,body),{code:'stale_board'})
  assert.ok(previewJob(p,actor,portrait))
  assert.equal(Object.keys(p.jobs).length,0)
  return '预览与排队均拒旧版，定妆可预览'
}
function segments(t:Probe){
  const script={beats:[{beat_id:'b1',dialogue:[]},{beat_id:'b2',dialogue:[]}]}
  const raw={status:'ok',result:{shots:script.beats.map((b,i)=>({shot_id:'S'+i,beat_ids:[b.beat_id],scene:'车站',
    segments:[{transition:'起幅',description:'走近',...(i?{end_s:2}:{})},{transition:'切镜',description:'停步',end_s:5}]}))}}
  const repair=storyboardFields(raw,script)!
  assert.deepEqual(repair.input.targets.map(r=>r.field),['end_s'])
  assert.deepEqual(fieldDiff(raw,applyStoryboardFields(repair,{F1:2})),['/result/shots/0/segments/0/end_s'])
  assert.equal(storyboardFields({...raw,result:{shots:raw.result.shots.slice(1)}},script),undefined)
  const shot={shot_id:'S',scene:'车站',scene_group_id:'G',purpose:'交接',beat_ids:['b1'],character_ids:[],continuity:'顺接',duration_ms:6000,
    dialogue:[{line_id:'L1'},{line_id:'L2'}],action:'[0-2s] 起幅 问（L1）\n[2-3s] 延续 听\n[3-6s] 切镜 答（L2）'}
  assert.equal(splitVideoGroup(shot,2000,'T'),null)
  const [a,b]=splitVideoGroup(shot,3000,'T')!
  const merged=mergeVideoGroups(a,b)!
  assert.deepEqual(merged.dialogue,shot.dialogue)
  assert.deepEqual(groupParts(merged),groupParts(shot))
  t.changed.push('end_s')
  return '只补一个切点，缺组拒补，拆合保留起声'
}
function targets(t:Probe){
  const {p}=sample()
  t.track(p)
  const run=(extra={})=>queue(p,actor,{task:'layout_plan',...extra})
  for(const shot_id of ['','expired-id'])assert.throws(()=>run({shot_id}),{code:'target_invalid'})
  assert.equal(run().plan.shot_id,'S01')
  assert.equal(run({shot_id:'S02'}).plan.shot_id,'S02')
  p.assets.main={kind:'image',reference_kind:'location',scene_view_role:'primary',scene_group_id:'other'}
  assert.throws(()=>run({shot_id:'S02',main_ref:'main'}),{code:'target_invalid'})
  return '仅省略时默认，错组与无效目标已拒绝'
}

async function ruling(t:Probe){
  const input={review_type:'script',documents:{target:{turn:'钱归你。'},brief:{premise:'甲承担债务。',goal:'series_promotion'}}}
  const issue={category:'production',severity:'review',message:'责任方向',suggestion:'核对提议',
    evidence:[{source:'target',path:'/turn'},{source:'brief',path:'/premise'}]}
  const report={status:'ok',coverage:{contract:'checked',production:'checked',compliance:'checked'},missing:[],issues:[issue]}
  const noop=()=>{}
  for(const hard of [{...report,fact_checks:[{path:'/turn',origin:'source_check'}]},{...report,issues:[{...issue,category:'compliance'}]}])
    assert.equal(await arbitrate(input,hard,1,noSend,noop,noSend,noop),hard)
  if(t.variant==='conflict'){
    const rows=['删除 L1','保留 L1'].map(change=>({change,target_ids:['B1']}))
    assert.equal(opposingEdits(rows,{beats:[{dialogue:[{line_id:'L1'}]}]}).length,1)
    assert.equal(decideNext({authorized:true,inScope:true},{contradictory:true}).action,'human')
    return '互斥改动转人工，硬事实与合规锁定'
  }
  let calls=0
  const row={id:'R1',reason:'方向不清',decision:t.variant==='change'?'accept':'dismiss',evidence_ids:t.variant==='change'?['E1','E2']:[]}
  await assert.rejects(arbitrate(input,report,1,async(stage,req,hint)=>{
    calls++
    return t.exchange(stage,{req,hint},{decisions:[row]})
  },noop,noSend,noop),{code:'director_invalid_ruling'})
  assert.equal(calls,2)
  return '原答与一次补正均无效，停止自动裁决'
}
function attribution(t:Probe){
  const article=t.variant==='body'
  const example=routing[article?1:0]
  const {owner,writable}=ownerOf(example.scene,example.role,example.quote)
  t.details.wrong_owner=owner!==example.owner
  assert.equal(owner,example.owner)
  assert.deepEqual(writable,example.writable)
  if(article){
    assert.equal(ownerOf('地点甲','地点甲',example.quote).owner,'human')
    assert.doesNotMatch(renderSheet(sheet,planShot),/地点乙/)
    t.changed.push('scene')
  }
  return owner+' · '+(writable.join(',')||'只读')
}
function camera(t:Probe){
  const locked=t.variant==='locked'
  const r=ownerOf('地点甲','地点甲','只见头部',locked)
  t.details.wrong_owner=r.owner!==(locked?'storyboard_director':'vfx')
  assert.equal(r.owner,locked?'storyboard_director':'vfx')
  assert.deepEqual(r.writable,locked?[]:['/video_prompt/shots/0/composition'])
  t.details.link={shot:'G1',start_ms:0,end_ms:7000,media:null}
  return r.owner
}
function findings(){
  const target={shots:[{shot_id:'A',action:'夹克与眼镜'}]}
  const make=(message:string)=>tickets([{category:'production',severity:'review',message,suggestion:'恢复',
    evidence:[{source:'target',path:'/shots/0/action',quote:'夹克与眼镜'}]}],'storyboard',target)[0].id
  assert.equal(new Set(['丢失夹克','缺少眼镜','颜色错误'].map(make)).size,3)
  const seen=new Map(),closed=new Set<string>()
  assert.deepEqual(['缺少眼镜','未佩戴镜框','漏了眼镜'].map(s=>recordOccurrences(seen,[make(s)],closed)),[1,2,3])
  recordOccurrences(seen,[],closed)
  assert.ok(closed.has(make('漏了眼镜')))
  assert.equal(recordOccurrences(seen,[make('漏了眼镜')],closed),1)
  assert.equal(decideNext({authorized:true,inScope:true},{verified:true,suggestionsOnly:true}).action,'deliver')
  return '三类问题，连续三次同根，关闭后复发一次'
}
async function preference(t:Probe){
  const {p}=sample()
  t.track(p)
  const target=()=>({ref:p.current.storyboard,path:['shots',0,'action']})
  async function draft(instruction:string,parent_id?:string){
    const job=queue(p,actor,{task:'text_revision',instruction,target:target(),parent_id})
    await worker(memory(p),(_,input)=>t.exchange('revision',input,{value:instruction,note:'试改',requirement:{key:'pace',value:'快'}}),noSend).start(p.id,job.id)
    assert.equal(job.state,'succeeded')
    return job
  }
  const a=await draft('迈出一步。'),b=await draft('迈出两步。',a.id)
  assert.deepEqual(b.plan.input.requirements,{pace:'快'})
  const peek=()=>revisionPreferences(p,actor,target())
  assert.deepEqual(peek().values,{})
  assert.throws(()=>applyTextRevision(p,op,b.id),{status:403})
  applyTextRevision(p,actor,b.id)
  const state=peek()
  assert.deepEqual(state.values,{pace:'快'})
  cancelPreference(p,actor,{target:target(),key:'pace',token:state.token})
  assert.deepEqual(peek().values,{})
  const original=clone(p.artifacts)
  assert.throws(()=>applyTextRevision(p,actor,a.id))
  assert.deepEqual(p.artifacts,original)
  put(p,actor,'brief',{raw:'另一故事'},null)
  assert.deepEqual(peek().candidates,[])
  t.changed.push('action','preference')
  return '采用后继承，取消有效，越权和过期写入拒绝'
}
function language(t:Probe){
  const {p}=sample()
  t.track(p)
  const cut=put(p,actor,'cut',{cut:[{shot_id:'S01',dialogue:[{line_id:'L1',speaker_id:'C',text:'等我'}],duration_ms:3000}]},null)
  p.active[4]='check4'
  p.confirmations.check4={ref:'check4',artifact_ref:cut.ref,step:4}
  const delivery=deliveryFixture(p)('final@v1')
  const zh=current(p,'language','zh-CN')!
  const snapshot=delivery.data.delivery_manifest
  assert.equal(snapshot.audio_modes.S01,'native')
  assert.throws(()=>buildDeliveryManifest(p,zh,'missing'),/音乐/)
  const submit=()=>apply(p,actor,'submit',{ref:delivery.ref})
  const preview=p.assets[zh.data.preview_ref]
  preview.language='th'
  assert.throws(submit,/重新确认/)
  preview.language='zh-CN'
  zh.data.lines[0].subtitle_text='请等我'
  assert.throws(submit,/重新确认/)
  const after=buildDeliveryManifest(p,zh,null)
  assert.deepEqual(after.dependencies.pictures,snapshot.dependencies.pictures)
  assert.notEqual(after.dependencies.subtitles,snapshot.dependencies.subtitles)
  t.details.link={shot:'S01',start_ms:0,end_ms:3000,file_version:hash(snapshot.cut[0].video_ref),media:null}
  t.changed.push('subtitle')
  return '原声可用，跨语种和字幕变更拦截'
}
function dependency(t:Probe){
  const {p,board,shots}=sample()
  t.track(p)
  const shot_id=shots[1].shot_id
  const next=put(p,actor,'storyboard',clone(board.data),board.upstream)
  const asset={kind:'video',board_ref:board.ref,shot_id,human_review:{decision:'accept',board_ref:board.ref}}
  const review=()=>reviewFitsBoard(p,asset,next.ref,shot_id)
  assert.ok(review())
  next.data.shots[0].camera+='推进'
  assert.equal(sameShotInputs(p,board.ref,next.ref,shot_id),false)
  next.data.shots[0].camera=shots[0].camera
  next.data.shots[0].end_state+='收手'
  assert.equal(review(),false)
  next.data.shots[0].end_state=shots[0].end_state
  next.data.shots.at(-1).camera+='其他场景'
  assert.ok(review())
  t.details.link={shot:shot_id,start_ms:0,end_ms:shots[1].duration_ms,board:board.ref,media:null}
  t.changed.push('camera')
  return '主镜及落幅触发复核，无关场景保留'
}
async function rules(t:Probe){
  const {p}=sample()
  t.track(p)
  const run=()=>queue(p,actor,{task:'producer'})
  const first=run()
  await worker(memory(p),undefined,noSend).start(p.id,first.id)
  assert.equal(first.state,'succeeded')
  assert.equal(run().id,first.id)
  const prev=contracts.producer,prompt=prev.prompt+'\n核对称谓'
  try{
    contracts.producer={...prev,prompt,fingerprint:hash(prompt)}
    assert.notEqual(run().id,first.id)
    assert.equal(p.jobs[first.id].state,'succeeded')
  }finally{contracts.producer=prev}
  const id=(r:any)=>resultIdentity({},first.plan,r)
  const base=first.rule_manifest
  for(const k of ['contract','skill','policy'])assert.notEqual(id(base),id({...base,[k]:'changed'}))
  t.changed.push('rules')
  return '原稿保留，同版去重，四类变化隔离'
}
async function recovery(t:Probe){
  if(t.variant==='task_id'){
    const job={state:'awaiting_query',config:{adapter:'remote'},plan:{task:'video'},provider_job_id:'existing'}
    assert.equal(recoveryAction(job,canQueryOriginal(job)),'query')
    assert.equal(recoveryAction({...job,provider_job_id:null},false),'reconcile')
    return '有原任务号仅回查，无编号转核对'
  }
  const {p,store,calls,transport}=control(t)
  if(t.variant==='budget')process.env.INREEL_TEXT_JOB_MAX_CNY='1'
  const j=queue(p,actor,{task:'producer'})
  if(t.variant==='budget')j.price_snapshot.by_model={}
  store.save(p)
  const pause=(flag:boolean)=>store.update(p.id,q=>setPaused(q,actor,j.operation_id,flag))
  const bg=worker(store,undefined,async(_,opts)=>{
    if(t.variant==='receipt'&&!calls.length)pause(true)
    const fault=t.variant==='disconnect'||(t.variant==='review'&&calls.length===1)
    return transport(opts,false,fault?'disconnect':undefined)
  })
  await bg.start(p.id,j.id)
  let q=store.get(p.id)
  if(t.variant==='receipt'){
    assert.equal(q.jobs[j.id].state,'queued')
    assert.equal(calls.length,1)
    pause(false)
    bg.wake(p.id,j.operation_id)
    bg.wake(p.id,j.operation_id)
    await bg.idle()
    q=store.get(p.id)
    assert.equal(q.jobs[j.id].state,'succeeded')
    assert.equal(usage(q).totals.input_tokens,14)
    assert.equal(calls.length,2)
  }else if(t.variant==='budget'){
    t.details.pricing='missing'
    assert.equal(q.jobs[j.id].error.code,'text_budget_limit')
    assert.equal(calls.length,0)
  }else{
    const record=q.jobs[j.id]
    assert.equal(record.state,'awaiting_query')
    const count=calls.length
    await bg.recover()
    await bg.idle()
    assert.equal(calls.length,count)
    assert.equal(queue(q,actor,{task:'producer'}).id,j.id)
    assert.equal(Object.keys(q.jobs).length,1)
    t.details.unknown=1
  }
  t.track(q)
  t.changed.push('execution')
  return {receipt:'续跑只补审核，计量一次',budget:'缺价时发送前停止',review:'审核中断未重发',disconnect:'首请求未知未重发'}[t.variant]
}

// Run the production accounting and cleanup code on an isolated SQLite database.
function batch(t:Probe){
  const {p,portrait}=sample()
  const request=(i:number)=>({...portrait,task_request:'文本检查 '+i,...(i===3||i===4?{character_id:'missing'}:{})})
  for(let i=0;i<3;i++)queue(p,actor,request(i)).state='succeeded'
  const operation=newOperation(p,actor,actor,'prepare_prompts','board',['reference'],'text')
  planItems(operation,'board',Array.from({length:10},(_,i)=>({task:'reference',character_id:'item'+i})))
  const items:string[]=[],ledger=new Map<string,number>()
  const send=(i:number)=>{
    checkScope(p,operation,actor,'reference',false)
    const receipt=t.exchange('prompt',{item:i},{id:'call-'+i,tokens:10})
    ledger.set(receipt.id,receipt.tokens)
    return receipt
  }
  for(let i=0;i<10;i++){
    if(i===7){
      setPaused(p,actor,operation.id,true)
      assert.throws(()=>enqueueOperation(p,actor,request(i),operation),{code:'operation_paused'})
      assert.throws(()=>send(i),{code:'operation_paused'})
      assert.equal(ledger.size,2)
      setPaused(p,actor,operation.id,false)
    }
    if(i===3||i===4){
      assert.throws(()=>enqueueOperation(p,actor,request(i),operation),/角色或镜头/)
      operation.items![i].state='creation_failed'
      items.push('repair_input')
      continue
    }
    const {job,reused}=enqueueOperation(p,actor,request(i),operation)
    assert.equal(reused,i<3)
    Object.assign(operation.items![i],{state:reused?'reused':'owned',job:job.id})
    items.push(reused?'reuse':'execute')
    if(!reused){
      assert.ok(job.plan.prompt_only)
      const receipt=send(i)
      ledger.set(receipt.id,receipt.tokens)
      assert.equal(receipt.tokens,10)
    }
  }
  const store=openStore(':memory:')
  try{
    store.save(p)
    for(let i=5;i<10;i++){
      const call_id='call-'+i
      const jobId=operation.items![i].job!
      store.update(p.id,q=>{
        const j=q.jobs[jobId]
        j.execution={call_id,attempt_id:'simulated'}
        store.book.reserve(q,j,{stage:'agent',attempt:0,model:'mock',provider:'mock',query:false})
        j.call_history=[{call_id,wire:true}]
      })
      store.update(p.id,q=>{
        const j=q.jobs[jobId]
        j.state=i===9?'failed':'succeeded'
        j.usage=[{unit:'input_tokens',quantity:ledger.get(call_id)}]
        store.book.receive(q.id,call_id,{usage:j.usage})
      })
    }
    const q=store.get(p.id)
    t.track(q)
    assert.equal(operation.links.length,8)
    assert.equal(usage(q,store.book).totals.input_tokens,50)
    const cleaned=store.update(p.id,p=>cleanupJobs(p,op,store.book,undefined,cleanupPreview(p,op,store.book).token)).result
    assert.equal(cleaned.count,1)
    const after=store.get(p.id)
    assert.equal(batchSummary(after,after.operations![operation.id]).total,10)
    t.details.after_cleanup={job_only:usage(after,null).totals.input_tokens,accounted:usage(after,store.book).totals.input_tokens,
      receipts:[...ledger.values()].reduce((a,b)=>a+b,0)}
    assert.deepEqual(t.details.after_cleanup,{job_only:40,accounted:50,receipts:50})
  }finally{store.close()}
  const counts=['reuse','repair_input','execute'].map(k=>items.filter(x=>x===k).length)
  assert.deepEqual(counts,[3,2,5])
  const active=items.filter(x=>x!=='repair_input')
  assert.equal(active.length,8)
  assert.equal([...ledger.values()].reduce((a,b)=>a+b,0),50)
  t.details.batch={items,planned:items.length,reused:counts[0],creation_failed:counts[1],simulated:counts[2],retained:ledger.size,persistent_ledger:'sqlite_memory'}
  t.changed.push('batch')
  return '3 复用、2 拒绝、5 模拟请求含 1 次失败'
}
async function source(t:Probe){
  const p=createProject('来源',op)
  const draft=apply(p,op,'brief.save',{data:{raw:'草稿 A'}})
  const brief=apply(p,op,'brief.submit',{data:{raw:'提交 B'}})
  const read=(body={})=>queue(p,actor,{task:'producer',...body})
  const a=read({brief_source:{kind:'draft',ref:draft.ref}})
  assert.equal(a.plan.input.raw_brief,'草稿 A')
  const b=read()
  assert.equal(b.plan.input.raw_brief,'提交 B')
  assert.equal(b.plan.context.brief,brief.ref)
  assert.equal(read().id,b.id)
  const latest=apply(p,op,'brief.submit',{data:{raw:'提交 C'}})
  await worker(memory(p),undefined,noSend).start(p.id,b.id)
  assert.equal(p.jobs[b.id].state,'superseded')
  assert.equal(p.current.brief,latest.ref)
  t.track(p)
  t.changed.push('brief')
  return '草稿显式取用，重复派工去重，过期隔离'
}
function sequel(t:Probe){
  const {p,board,shots,script}=sample()
  p.active[3]='C3'
  p.confirmations.C3={ref:'C3',artifact_ref:board.ref}
  const ref='ticket@v1'
  p.assets[ref]={ref,kind:'image',file:'virtual',reference_kind:'prop',prop_id:'ticket'}
  const view={ref,prop_id:'ticket',view:'正面',start_ms:0,end_ms:1000}
  board.data.production[shots[0].shot_id]={[t.variant]:t.variant==='prop'?ref:t.variant==='props'?{ticket:ref}:[view]}
  const original=canonical(p)
  const child=createSequel(p,op,'第二集',2,()=>null)
  assert.equal(child.episode!.import_summary!.candidates.length,1)
  const next=sequelBindings(child,shots,script.data.characters)!
  assert.ok(Object.values(next.production).every(row=>Object.keys(row).join()==='wardrobe'))
  assert.equal(canonical(p),original)
  t.track(p)
  t.changed.push('episode')
  return '一个候选，自动道具绑定为零'
}

export const probes:Record<string,(t:Probe)=>string|undefined|Promise<string|undefined>>={
  E01:dispatch,E02:constraint,E03:concepts,E04:speech,E05:staging,E06:stale,E07:segments,E08:targets,E09:ruling,
  E10:attribution,E11:camera,E12:speech,E13:findings,E14:preference,E15:language,E16:dependency,E17:rules,
  E18:recovery,E19:batch,E20:source,D01:sequel
}
