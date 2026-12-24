import test from 'node:test'
import assert from 'node:assert/strict'
import {sample,actor,op} from './task-fixture.ts'
import {createSequel,sequelBindings,checkImageFile} from '../src/episodes.ts'
import {shotAssets} from '../src/shot-assets.ts'
import {openStore,role} from '../src/store.ts'
import {canonical} from '../src/common.ts'

function setup(){
  const {p,shots,board,script}=sample()
  p.active['3']='approved'
  p.confirmations.approved={ref:'approved',artifact_ref:board.ref}
  for(const ref of ['front@v1','back@v1','old@v1'])p.assets[ref]={ref,kind:'image',file:ref+'.png',reference_kind:'prop',prop_id:'ticket'}
  const first={prop_id:'ticket',view:'正面',start_ms:0,end_ms:1000,ref:'front@v1'}
  const second={...first,view:'反面',start_ms:1000,end_ms:2000,ref:'back@v1'}
  const bind=board.data.production
  const make=()=>createSequel(p,op,'下一集',2,()=>null)
  return {p,board,shots,script,bind,make,first,second}
}
for(const kind of ['prop','props','prop_views'])test('D01 '+kind+' 独立绑定可作候选，自动绑定零个道具',()=>{
  const {p,bind,shots,script,make,first}=setup()
  bind[shots[0].shot_id]={[kind]:kind==='prop'?first.ref:kind==='props'?{ticket:first.ref}:[first]}
  const old=canonical(p),child=make()
  assert.equal(Object.keys(child.assets).length,1)
  assert.equal(child.episode.import_summary.candidates[0].version,first.ref)
  const inherited=sequelBindings(child,shots,script.data.characters)
  assert.ok(Object.values(inherited.production).every(row=>Object.keys(row).join()==='wardrobe'))
  assert.equal(canonical(p),old)
})
test('D01 混合来源按有效时段覆盖，正反面保留，多镜同版本只导一次',()=>{
  const {p,board,shots,bind,make,first,second}=setup()
  bind[shots[0].shot_id]={prop:'old@v1',props:{ticket:'old@v1'},prop_views:[first,second]}
  bind[shots[1].shot_id]={prop:first.ref}
  assert.deepEqual(shotAssets(p,board,shots[0],true).props,[first.ref])
  assert.deepEqual(shotAssets(p,board,shots[0]).props,[first.ref,second.ref])
  const child=make()
  assert.equal(Object.keys(child.assets).length,2)
  const [a,b]=child.episode.import_summary.candidates
  assert.equal(a.occurrences.length,2)
  assert.equal(b.occurrences[0].view,'反面')
  assert.equal(b.occurrences[0].start_ms,1000)
  assert.deepEqual(child.episode.import_summary,make().episode.import_summary)
})
test('D01 文件缺失、同名异人、不可读项目均不可静默继承',()=>{
  const {p,board,shots,bind,script,first,make}=setup()
  bind[shots[0].shot_id]={prop:first.ref}
  assert.equal(checkImageFile(p.assets[first.ref]),'文件不可用')
  const failed=createSequel(p,op,'下一集',2)
  assert.equal(failed.episode.import_summary.issues.length,1)
  assert.equal(Object.keys(failed.assets).length,0)
  assert.throws(()=>createSequel(p,actor,'越权',2),{status:403})
  const [person]=script.data.characters
  const ref='cast@v1'
  p.assets[ref]={kind:'image',file:'virtual.png',character_id:person.character_id}
  board.data.references[person.character_id]=ref
  const child=make()
  assert.deepEqual(sequelBindings(child,shots,[{...person,name:'同号新人'}]).references,{})
  assert.deepEqual(sequelBindings(child,shots,[{...person,character_id:'other'}]).references,{})
  p.assets[ref].character_id='other'
  assert.deepEqual(make().episode.references,{})
})
test('D01 共享文件只按本集授权，重放不重复导入，清理来源作业不破坏新集引用',t=>{
  const {p,shots,bind,first}=setup()
  bind[shots[0].shot_id]={prop:first.ref}
  const db=openStore(':memory:')
  t.after(()=>db.close())
  db.save(p)
  const run=()=>db.sequel(p.id,op,{expected_version:p.version},'create',(source,n)=>createSequel(source,op,'第二集',n,()=>null))
  const result=run().result
  assert.equal(run().result.id,result.id)
  assert.equal(result.import_summary.candidates.length,1)
  db.update(p.id,q=>{q.members.director='new';q.jobs={}})
  assert.throws(()=>role(db.get(p.id),actor),{status:403})
  const child=db.get(result.id)
  assert.equal(role(child,actor),'director')
  assert.equal(Object.values(child.assets)[0].file,p.assets[first.ref].file)
  assert.equal(Object.keys(child.artifacts).length,0)
})
import {mkdirSync,writeFileSync,unlinkSync} from 'node:fs'
import {dirname} from 'node:path'
import {mediaPath} from '../src/media.ts'
import {hash,id} from '../src/common.ts'

test('D01 仅用临时文本校验字节、摘要、缺失摘要与路径约束',t=>{
  const file=id()+'.txt'
  const path=mediaPath(file)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,'abc',{flag:'wx'})
  t.after(()=>unlinkSync(path))
  const asset={file,bytes:3,sha256:hash('abc')}
  assert.equal(checkImageFile(asset),null)
  assert.equal(checkImageFile({file}),'缺少文件摘要')
  assert.equal(checkImageFile({...asset,bytes:2}),'文件摘要已变化')
  assert.equal(checkImageFile({...asset,file:'../'+file}),'文件不可用')
  writeFileSync(path,'def')
  assert.equal(checkImageFile(asset),'文件摘要已变化')
})
test('D01 两套服装均可追溯，不代选。身份变化后单套也不沿用',()=>{
  const {p,script,bind,shots,make}=setup()
  const {character_id}=script.data.characters[0]
  p.wardrobes={}
  for(const [i,shot] of shots.slice(0,2).entries()){
    if(!shot.character_ids.includes(character_id))shot.character_ids.push(character_id)
    const ref='wardrobe@v'+(i+1)
    p.wardrobes[ref]={ref,character_id,description:'服装'+i}
    bind[shot.shot_id]={wardrobe:{[character_id]:ref}}
  }
  const child=make()
  assert.equal(child.episode.import_summary.candidates.filter(c=>c.kind==='wardrobe'&&c.confirm).length,2)
  assert.equal(child.episode.wardrobe[character_id],undefined)
  delete bind[shots[1].shot_id]
  const one=make()
  assert.ok(one.episode.wardrobe[character_id])
  const changed=structuredClone(script.data.characters)
  changed[0].description+='另一人'
  assert.deepEqual(sequelBindings(one,shots,changed).production[shots[0].shot_id].wardrobe,{})
})
test('D01 老版角色图从原任务确认身份，错绑或任务缺失不自动沿用',()=>{
  const {p,board,make,script}=setup()
  const {character_id}=script.data.characters[0]
  const ref='face@v1'
  board.data.references[character_id]=ref
  p.assets[ref]={kind:'image',file:'virtual',job_id:'origin'}
  p.jobs.origin={plan:{task:'reference',character_id}}
  assert.match(make().episode.import_summary.issues[0].reason,/缺少来源/)
  Object.assign(p.jobs.origin,{release_id:'historical',state:'succeeded'})
  assert.ok(make().episode.references[character_id])
  p.jobs.origin.plan.character_id='other'
  assert.deepEqual(make().episode.references,{})
  delete p.jobs.origin
  assert.equal(make().episode.import_summary.issues[0].reason,'角色身份待核对')
})
