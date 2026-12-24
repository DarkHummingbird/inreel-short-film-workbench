import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../src/store.ts'
import {projectIndex} from '../src/project-index.ts'
import {apply,buildDeliveryManifest,fileEvidence,put,requireChineseMaster} from '../src/workflow.ts'
import {queue} from '../src/jobs.ts'
import {sample,actor,op} from './task-fixture.ts'

function prepare(){
  const {p}=sample()
  const line={line_id:'L1',speaker_id:'P1',text:'别走'}
  const cut=[{shot_id:'S01',video_ref:'V@v1',start_ms:0,duration_ms:3000,dialogue:[line]}]
  p.assets['V@v1']={kind:'video',ref:'V@v1',audio:true,language:'zh-CN',spoken_dialogue:[line],duration_ms:3000,sha256:'V'}
  const item=put(p,actor,'cut',{cut},null)
  p.active['4']='check4@v1'
  p.confirmations[p.active['4']]={ref:p.active['4'],step:4,artifact_ref:item.ref}
  const lines=[{shot_id:'S01',line_id:'L1',speaker_id:'P1',source_text:'别走',target_text:'别走',
    audio_ref:null,audio_start_ms:null,audio_duration_ms:null,subtitle_text:'别走',subtitle_start_ms:0,subtitle_end_ms:1500}]
  const lang=put(p,actor,'language',{reviewed:true,lines},p.active['4'],'zh-CN')
  const preview='sync@v1'
  p.assets[preview]={kind:'delivery',language:'zh-CN',sha256:'preview1'}
  lang.data.preview_ref=preview
  lang.data.preview_file=fileEvidence(p,preview)
  lang.data.preview_manifest=buildDeliveryManifest(p,lang,null)
  const approve=()=>apply(p,actor,'decide',{step:5,ref:lang.ref,preview_ref:preview,decision:'approve'})
  const assemble=()=>queue(p,actor,{task:'assemble',language:'zh-CN'})
  return {p,lines,preview,lang,approve,assemble}
}
for(const kind of ['subtitle','file','video','language','audio'])test('E15 过期预览不得确认 '+kind,()=>{
  const {p,preview,lines,approve}=prepare()
  if(kind==='subtitle')lines[0].subtitle_text='请留下'
  if(kind==='file')p.assets[preview].sha256='preview2'
  if(kind==='video')p.assets['V@v1'].sha256='new'
  if(kind==='language')p.assets[preview].language='th'
  if(kind==='audio')p.assets['V@v1'].audio=false
  assert.throws(approve)
  assert.equal(p.active['5:zh-CN'],undefined)
})
test('E15 只改字幕时保留画面、拒绝沿用旧审批，其他语种独立',()=>{
  const {p,lang,lines,approve,assemble}=prepare()
  const approval=approve()
  const manifest=approval.delivery_manifest
  assert.equal(manifest.audio_modes.S01,'native')
  p.localized_selected={th:{S01:'new@v1'}}
  assert.deepEqual(assemble().plan.delivery_manifest,manifest)
  lines[0].subtitle_text='留步'
  const next=buildDeliveryManifest(p,lang,null)
  assert.deepEqual(next.dependencies.pictures,manifest.dependencies.pictures)
  assert.notEqual(next.dependencies.subtitles,manifest.dependencies.subtitles)
  assert.throws(assemble,/语种/)
})
test('E15 正式文件在提交和签署间被替换不能通过，母版失效须先重验',()=>{
  const {p,approve}=prepare()
  const approval=approve()
  const ref='delivery@v1'
  p.assets[ref]={kind:'delivery',language:'zh-CN',sha256:'approved',duration_ms:3000}
  const item=put(p,actor,'delivery',{file_ref:ref,file_evidence:fileEvidence(p,ref),
    delivery_manifest:approval.delivery_manifest,language_confirmation_ref:approval.ref},approval.ref,'zh-CN')
  apply(p,actor,'submit',{ref:item.ref})
  const sign=()=>apply(p,op,'decide',{ref:item.ref,step:6,file_ref:ref,content_checked:true,decision:'approve'})
  p.assets[ref].sha256='changed'
  assert.throws(sign,/文件摘要/)
  p.assets[ref].sha256='approved'
  sign()
  assert.ok(requireChineseMaster(p,'en'))
  p.assets[ref].sha256='edited'
  assert.throws(()=>requireChineseMaster(p,'en'),/母版/)
  delete p.active['5:zh-CN']
  assert.throws(()=>requireChineseMaster(p,'th'),/母版/)
})
test('旧项目副本两遍重建，缺摘要不回填、孤立项保留，读取开关和权限独立',t=>{
  const previous=process.env
  process.env={...previous,INREEL_PROJECT_INDEX:'0'}
  const db=openStore(':memory:')
  t.after(()=>{db.close();process.env=previous})
  const {p}=prepare()
  const other=sample().p
  p.selected.S01='unresolved@v1'
  p.jobs.legacy={plan:{task:'writer'},state:'succeeded'}
  p.assets['old@v1']={kind:'image',file:'missing.png'}
  for(const project of [p,other])db.save(project)
  const before=db.all()
  assert.equal(db.rebuildIndexes(),2)
  assert.equal(db.rebuildIndexes(),0)
  process.env.INREEL_PROJECT_INDEX='1'
  const index=db.projectIndex(p.id,actor)
  assert.deepEqual(index,projectIndex(p))
  assert.ok(index.counts.confirmed>0&&index.counts.missing>0&&index.counts.orphan>0)
  assert.equal(index.rows.find(r=>r.source==='old@v1').reason,'asset_digest')
  assert.throws(()=>db.projectIndex(p.id,'guest'),{status:403})
  assert.deepEqual(db.all(),before)
  db.update(p.id,q=>{q.selected.S01='V@v1'})
  assert.equal(db.rebuildIndexes(),0)
  process.env.INREEL_PROJECT_INDEX='0'
  assert.deepEqual(db.projectIndex(p.id,actor),projectIndex(db.get(p.id)))
  assert.equal(db.get(p.id).assets['old@v1'].sha256,undefined)
})
test('E15 旧语言批准缺预览快照时不可开启新版合成',()=>{
  const {approve,assemble}=prepare()
  const item=approve()
  delete item.preview_file
  assert.throws(assemble,/重新确认/)
})
test('E15 缺少语言稿及批准快照，即使标记退回也不能绕过提交核对',()=>{
  const {p,approve}=prepare()
  const approval=approve()
  const ref='old@v1'
  p.assets[ref]={kind:'delivery'}
  p.confirmations[approval.ref]={ref:approval.ref}
  delete p.current['language:zh-CN']
  const item=put(p,actor,'delivery',{file_ref:ref,language_confirmation_ref:approval.ref},approval.ref,'zh-CN')
  assert.throws(()=>apply(p,actor,'submit',{ref:item.ref,decision:'return'}),/重新确认/)
  assert.equal(item.status,'draft')
})
test('旁路写入独立开关，停读后取消事件仍保留，缺证据不会被旁路覆盖',t=>{
  const before=process.env
  process.env={...before,INREEL_PROJECT_INDEX:'shadow'}
  const db=openStore(':memory:')
  t.after(()=>{db.close();process.env=before})
  const {p}=prepare()
  p.preference_events=[{id:'cancel',source:'S',output:'S',at:'',previous:null,values:{},cancelled:['pace'],job_id:null,
    scope:{actor,project:p.id,branch:null,entity:'S',field:'action',language:null}}]
  db.save(p)
  assert.equal(db.rebuildIndexes(),0)
  process.env.INREEL_PROJECT_INDEX='1'
  assert.deepEqual(db.projectIndex(p.id,actor),projectIndex(p))
  process.env.INREEL_PROJECT_INDEX='shadow'
  assert.deepEqual(db.get(p.id).preference_events,p.preference_events)
  assert.throws(()=>db.projectIndex(p.id,'guest'),{status:403})
})
test('E15 英语链沿用通过的中文母版，泰语变化不影响，母版或英语配音变化会阻止合成',()=>{
  const {p,lines,approve}=prepare()
  const zh=approve(),ref='delivery_zh@v1'
  p.assets[ref]={kind:'delivery',language:'zh-CN',sha256:'zh',duration_ms:3000}
  const delivery=put(p,actor,'delivery',{file_ref:ref,file_evidence:fileEvidence(p,ref),
    delivery_manifest:zh.delivery_manifest,language_confirmation_ref:zh.ref},zh.ref,'zh-CN')
  apply(p,actor,'submit',{ref:delivery.ref})
  apply(p,op,'decide',{ref:delivery.ref,step:6,file_ref:ref,content_checked:true,decision:'approve'})
  p.languages=['zh-CN','en','th']
  const board=p.artifacts[p.current.storyboard]
  p.active[3]='C3'
  p.confirmations.C3={ref:'C3',artifact_ref:board.ref}
  p.assets['EN@v1']={ref:'EN@v1',kind:'video',sha256:'en1',language:'en',localized:true,shot_id:'S01',duration_ms:3000,
    board_ref:board.ref,spoken_dialogue:[{line_id:'L1',speaker_id:'P1',text:'Stay'}]}
  p.localized_selected={en:{S01:'EN@v1'}}
  p.assets['EN@v1'].human_review={decision:'accept',board_ref:board.ref}
  p.assets['A@v1']={ref:'A@v1',kind:'audio',language:'en',sha256:'voice',duration_ms:1500,text:'Stay'}
  const translated={...lines[0],target_text:'Stay',subtitle_text:'Stay',audio_ref:'A@v1',audio_start_ms:0,audio_duration_ms:1500}
  const en=put(p,actor,'language',{reviewed:true,lines:[translated]},p.active[4],'en')
  p.assets.sync={kind:'delivery',language:'en',sha256:'en_sync'}
  en.data.preview_ref='sync'
  en.data.preview_file=fileEvidence(p,'sync')
  en.data.preview_manifest=buildDeliveryManifest(p,en,null)
  const record=apply(p,actor,'decide',{ref:en.ref,step:5,decision:'approve',preview_ref:'sync'})
  assert.equal(record.delivery_manifest.dependencies.master.file.sha256,'zh')
  const assemble=()=>queue(p,actor,{task:'assemble',language:'en'})
  p.localized_selected.th={S01:'other'}
  assert.equal(assemble().plan.delivery_manifest.dependencies.audio[0].sha256,'voice')
  p.assets['A@v1'].sha256='changed'
  assert.throws(assemble,/重新确认/)
  p.assets['A@v1'].sha256='voice'
  p.assets[ref].sha256='changed'
  assert.throws(assemble,/中文母版/)
})
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {dataDir} from '../src/common.ts'

test('SQLite 临时库关闭重开与回退，保留选版、待查询任务、费用和审批，失效索引不覆盖业务',t=>{
  const before=process.env
  const root=mkdtempSync(join(dataDir,'migration-')),file=join(root,'sample.sqlite')
  process.env={...before,INREEL_PROJECT_INDEX:'shadow'}
  let db=openStore(file)
  t.after(()=>{db.close();process.env=before;rmSync(root,{recursive:true,force:true})})
  const {p,approve}=prepare()
  approve()
  p.jobs.old={plan:{task:'video'},state:'awaiting_query',provider_job_id:'fake'}
  p.billing=[{amount:10}]
  p.selected.S01='V@v1'
  db.save(p)
  const saved=db.get(p.id)
  db.close()
  process.env.INREEL_PROJECT_INDEX='1'
  db=openStore(file)
  assert.deepEqual(db.get(p.id),saved)
  assert.equal(db.rebuildIndexes(),0)
  assert.deepEqual(db.projectIndex(p.id,actor),projectIndex(saved))
  process.env.INREEL_PROJECT_INDEX='0'
  db.update(p.id,q=>{q.selected.S01='gone@v1'})
  const changed=db.get(p.id)
  process.env.INREEL_PROJECT_INDEX='1'
  assert.deepEqual(db.projectIndex(p.id,actor),projectIndex(changed))
  assert.ok(db.projectIndex(p.id,actor).counts.orphan)
  assert.equal(db.rebuildIndexes(),1)
  assert.equal(db.rebuildIndexes(),0)
  assert.deepEqual(db.get(p.id).jobs,saved.jobs)
  assert.deepEqual(db.get(p.id).billing,saved.billing)
  assert.deepEqual(db.get(p.id).confirmations,saved.confirmations)
})
