import test from 'node:test'
import assert from 'node:assert/strict'
import {worker,queue,confirmedDispatch} from '../src/jobs.ts'
import {actor,op,sample,masterFixture} from './task-fixture.ts'
import {apply,verifyLanguageApproval,verifyDownload,requireChineseMaster,productionLanguages,validateLines} from '../src/workflow.ts'
import {fixture,clone} from '../src/common.ts'
import {createProject,openStore,current,active} from '../src/store.ts'
import {impact} from '../src/dependency-impact.ts'

test('5.1 中文内部母版不能下载，换文件须重新核对',()=>{
 const {p}=sample()
 p.languages=['th']
 assert.deepEqual(productionLanguages(p),['zh-CN','th'])
 assert.throws(()=>requireChineseMaster(p,'th'))
 const m=masterFixture(p)
 assert.equal(requireChineseMaster(p,'th').ref,m.ref)
 const item=p.artifacts[m.artifact_ref]
 assert.throws(()=>verifyDownload(p,op,item),{code:'internal_master'})
 p.languages.push('zh-CN')
 assert.throws(()=>verifyDownload(p,op,item),{code:'internal_master'})
 assert.throws(()=>apply(p,actor,'delivery.grant',{ref:item.ref,file_ref:'master'}))
 apply(p,op,'delivery.grant',{ref:item.ref,file_ref:'master'})
 assert.throws(()=>verifyDownload(p,actor,item))
 assert.equal(verifyDownload(p,op,item).historical,false)
 p.assets.master.sha256='different'
 assert.throws(()=>requireChineseMaster(p,'th'))
 assert.throws(()=>verifyDownload(p,op,item))
})
test('5.2 5.4 说话人、字幕时窗、音轨单独验证',()=>{
 const {p}=sample()
 const cut=[{shot_id:'s',start_ms:0,duration_ms:3000,video_ref:'v',dialogue:[{text:'来',speaker_id:'p',line_id:'L'}]}]
 p.assets.v={audio:true,language:'en'}
 const row={shot_id:'s',line_id:'L',source_text:'来',target_text:'Come',speaker_id:'p',subtitle_start_ms:0,subtitle_end_ms:2000}
 validateLines(p,'en',cut,[row])
 for(const change of [{speaker_id:'x'},{subtitle_end_ms:4000},{line_id:'other'},{source_text:'走'},{audio_ref:'bad'}])
   assert.throws(()=>validateLines(p,'en',cut,[{...row,...change}]))
 assert.throws(()=>validateLines(p,'en',cut,[row,row]))
 assert.throws(()=>validateLines(p,'en',cut,[]))
})
for(const mode of ['manual','fixed','director'])test('6.2 4.7 5.3 5.5 5.6 5.7 双语六次确认 '+mode,async t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const p=createProject('双语合成验证',op)
 apply(p,op,'brief.submit',{data:{goal:'original_validation',raw:'《末班车之后》阿哲和小林在车站分别。',target_languages:['zh-CN','en']}})
 let renders=0
 const fake=async cut=>({kind:'delivery',sha256:'metadata-'+(++renders),duration_ms:cut.reduce((n,s)=>n+s.duration_ms,0),bytes:10})
 const bg=worker(store,undefined,async()=>assert.fail('network'),fake as any)
 if(mode==='manual')apply(p,actor,'characters',{data:clone(fixture.script.characters)})
 else confirmedDispatch(p,actor,{task:'dispatch',dispatch_policy:mode,auto_dispatch:true})
 store.save(p)
 const get=()=>store.get(p.id)
 const act=(action,data,who=actor)=>store.update(p.id,q=>apply(q,who,action,data)).result
 async function run(task,language?,options={}){
   const id=store.update(p.id,q=>queue(q,actor,{task,language,...options})).result.id
   await bg.start(p.id,id)
   await bg.idle()
   const job=get().jobs[id]
   assert.equal(job.state,'succeeded',task+JSON.stringify(job.error))
   return job
 }
 if(mode==='manual')await run('creative')
 else {await bg.startBriefDispatch(p.id);await bg.idle();assert.equal(get().brief_dispatch.status,'completed',get().brief_dispatch.error)}
 const idea=current(get(),'concept')
 act('submit',{ref:idea.ref})
 act('decide',{ref:idea.ref,decision:'approve',candidate:idea.data.concepts[0].concept_key},op)
 const script=(await run('writer')).result.artifact_ref
 {
 const copy=get()
 const author=Object.values(copy.jobs).find(j=>j.result?.artifact_ref===script)
 author.release_id='blocked-writer'
 const saved=apply(copy,actor,'artifact',{type:'script',data:clone(copy.artifacts[script].data)})
 assert.equal(saved.parent_ref,script)
 assert.ok(saved.basis.origin.includes(author.id))
 const previous=process.env.INREEL_FROZEN_RELEASES
 try{
   process.env.INREEL_FROZEN_RELEASES='blocked-writer'
   assert.throws(()=>apply(copy,actor,'submit',{ref:saved.ref}),/来源版本已失效/)
 }finally{if(previous)process.env.INREEL_FROZEN_RELEASES=previous;else delete process.env.INREEL_FROZEN_RELEASES}
 }
 act('submit',{ref:script})
 act('decide',{ref:script,decision:'approve'},op)
 await run('storyboard')
 const draft=current(get(),'storyboard')
 const board=act('artifact',{type:'storyboard',data:{...draft.data,production:{},join_checks:true}})
 act('decide',{ref:board.ref,decision:'approve'})
 assert.equal(Object.values(get().jobs).some(j=>j.plan.prompt_only),false)
 function select(language){
   for(const s of board.data.shots){
     const ref=language+'_'+s.shot_id+'@v1'
     const lines=current(get(),'language',language)?.data.lines
     const spoken_dialogue=s.dialogue.map(l=>({...l,text:lines?.find(r=>r.line_id===l.line_id).target_text??l.text}))
     store.update(p.id,q=>q.assets[ref]={kind:'video',board_ref:board.ref,ref,language,localized:language!=='zh-CN',
       sha256:ref,duration_ms:s.duration_ms,shot_id:s.shot_id,audio:true,spoken_dialogue})
     act('select',{ref,shot_id:s.shot_id,decision:'accept',note:'合成元数据',language:language==='zh-CN'?null:language})
   }
 }
 select('zh-CN')
 const item=act('artifact',{type:'cut',data:{}})
 const rough=await run('rough')
 assert.deepEqual(rough.plan.input_snapshot.manifest.timeline.map(s=>[s.ref,s.in_ms,s.duration_ms]),
   item.data.cut.map(s=>[s.video_ref,s.in_ms??0,s.duration_ms]))
 const cut=item.data.cut
 assert.throws(()=>act('decide',{ref:item.ref,decision:'approve'}))
 for(const [i,s] of cut.slice(0,-1).entries()){
   const right=cut[i+1]
   act('join.review',{cut_ref:item.ref,shot_id:s.shot_id,next_shot_id:right.shot_id,left_ref:s.video_ref,right_ref:right.video_ref,
     left_out_ms:s.duration_ms,right_in_ms:0,decision:'accept',note:'仅元数据'})
 }
 act('decide',{ref:item.ref,decision:'approve'})
 for(const language of ['zh-CN','en']){
   await run('translate',language)
   const lines=current(get(),'language',language).data.lines.map(l=>{
     const s=cut.find(s=>s.shot_id===l.shot_id)
     return {...l,subtitle_start_ms:s.start_ms,subtitle_end_ms:s.start_ms+s.duration_ms}
   })
   act('artifact',{type:'language',language,data:{lines,reviewed:true}})
   if(language==='en'){
     assert.throws(()=>queue(get(),actor,{task:'preview',language}))
     select(language)
     const stale=get()
     stale.assets[stale.localized_selected.en.S01].sha256='changed'
     assert.throws(()=>queue(stale,actor,{task:'preview',language}),{code:'review_changed'})
   }
   const withMusic=language==='en'&&mode==='fixed'
   if(withMusic)store.update(p.id,q=>q.assets['bgm@v1']={kind:'audio',ref:'bgm@v1',purpose:'music',sha256:'music-1',duration_ms:30000})
   await run('preview',language,withMusic?{music_ref:'bgm@v1'}:{})
   const lang=current(get(),'language',language)
   const fifth=act('decide',{ref:lang.ref,decision:'approve',preview_ref:lang.data.preview_ref})
   const changed=get()
   changed.assets[lang.data.preview_ref].sha256='different'
   assert.throws(()=>verifyLanguageApproval(changed,language,fifth))
   if(withMusic){
     const different=get()
     different.assets['bgm@v1'].sha256='music-2'
     assert.throws(()=>verifyLanguageApproval(different,language,fifth))
     assert.throws(()=>queue(get(),actor,{task:'assemble',language,music_ref:null}))
   }
   const output=(await run('assemble',language)).result.artifact_ref
   act('submit',{ref:output})
   const file_ref=get().artifacts[output].data.file_ref
   const request={ref:output,decision:'approve',file_ref,content_checked:true}
   assert.throws(()=>act('decide',{...request,content_checked:false},op))
   assert.throws(()=>act('decide',{...request,file_ref:'other'},op))
   const returned=get()
   apply(returned,op,'decide',{...request,decision:'return',note:'核对配音',start_ms:0,end_ms:1})
   assert.throws(()=>apply(returned,op,'decide',request))
   assert.throws(()=>verifyDownload(returned,op,returned.artifacts[output]))
   act('decide',request,op)
   assert.equal(verifyDownload(get(),op,get().artifacts[output]).file.ref,file_ref)
 }
 assert.equal(renders,5)
 const unchanged=get()
 const approvals=clone(unchanged.active)
 apply(unchanged,actor,'artifact',{type:'language',language:'zh-CN',data:clone(current(unchanged,'language','zh-CN').data)})
 apply(unchanged,actor,'decide',{ref:board.ref,decision:'approve'})
 assert.deepEqual(unchanged.active,approvals)
 const broken=get()
 delete broken.confirmations[broken.active[4]]
 const delivery=broken.artifacts[active(broken,6,'en').artifact_ref]
 assert.throws(()=>verifyDownload(broken,op,delivery),{code:'delivery_changed'})
 const z=get()
 const affected=(ref:string)=>impact(z,[{ref}]).map(row=>row.ref)
 const zh=active(z,6,'zh-CN'),en=active(z,6,'en')
 const chain=Object.values(z.confirmations).map(c=>({ref:c.ref,step:c.step,version:c.artifact_ref,language:c.language,
   approval:c.upstream,manifest:c.manifest,sources:z.dependencies.manifests[c.manifest].sources}))
 assert.deepEqual(chain.map(c=>c.step),[1,2,3,4,5,6,5,6])
 t.diagnostic('evidence '+JSON.stringify({test:'6.2',mode,chain,metadataOnly:true,renders,
   jobs:Object.values(z.jobs).map(j=>({task:j.plan.task,state:j.state,artifact:j.result?.artifact_ref}))}))
 assert.ok(affected(zh.file_ref).includes(en.ref))
 assert.ok(affected(active(z,5,'en').preview_ref).includes(en.ref))
 assert.ok(!affected(en.file_ref).includes(zh.ref))
 const lines=current(z,'language','en').data.lines
 lines[0].subtitle_text='Subtitle'
 act('artifact',{type:'language',language:'en',data:{lines,reviewed:true}})
 assert.equal(active(get(),6,'zh-CN').ref,active(z,6,'zh-CN').ref)
 assert.ok(!active(get(),5,'en'))
 assert.deepEqual(get().localized_selected,z.localized_selected)
 assert.equal(verifyDownload(get(),op,z.artifacts[active(z,6,'en').artifact_ref]).historical,true)
 const previous=get().localized_selected.en
 lines[0].target_text='Different'
 const changedLine=act('artifact',{type:'language',language:'en',data:{lines,reviewed:true}})
 assert.equal(changedLine.data.reviewed,false)
 assert.deepEqual(changedLine.data.changed_lines,[lines[0].line_id])
 delete previous[lines[0].shot_id]
 assert.deepEqual(get().localized_selected.en,previous)
 assert.equal(active(get(),6,'zh-CN').ref,active(z,6,'zh-CN').ref)
 await bg.recover();await bg.idle()
 assert.equal(renders,5)
})
