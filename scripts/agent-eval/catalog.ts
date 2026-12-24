import assert from 'node:assert/strict'
import {readFileSync,existsSync,readdirSync} from 'node:fs'
import {hash} from '../../src/common.ts'
import {catalogSnapshot} from '../../src/task-spec.ts'
import {audienceInput} from '../../src/promo-audience.ts'
import {digest} from './replay.ts'

const root=new URL('../../',import.meta.url)
const read=(file:string)=>readFileSync(new URL(file,root),'utf8')
export function loadCorpus(){
  const json=(file:string)=>JSON.parse(read('test/fixtures/agent-eval/'+file+'.json'))
  return {cases:json('cases'),stories:json('stories'),answers:json('answers'),partitions:json('partitions'),
    tape:json('responses/offline-v1'),comparison:json('responses/comparison-v1')}
}
export const caseIDs=[...Array.from({length:20},(_,i)=>'E'+String(i+1).padStart(2,'0')),'D01']
export function release(){
  const files=['src/','scripts/agent-eval/'].flatMap(dir=>readdirSync(new URL(dir,root))
    .filter(f=>f.endsWith('.ts')).map(f=>dir+f))
  files.push('test/fixtures/dependency-v2/replay.json','package.json','public/video-groups.js','scripts/agent-eval.ts','test/task-fixture.ts','test/control-fixture.ts',
    'test/fixtures/e10-routing.json','contracts/fixtures/last-train.json')
  return digest({catalog:catalogSnapshot(),files:files.sort().map(path=>[path,hash(read(path))])})
}
export function viewing(story:any){
  return audienceInput({beats:[{beat_id:'B1',action:story.text,dialogue:[]}]})
}
export function validateCorpus(c:ReturnType<typeof loadCorpus>){
  assert.deepEqual(c.cases.map(v=>v.case_id),caseIDs)
  const partitions=new Map()
  for(const [group,list] of Object.entries<string[]>(c.partitions)){
    for(const family of list){
      assert.ok(!partitions.has(family),'partition_leak')
      partitions.set(family,group)
    }
  }
  for(const name of ['最后一场','改小一寸','promotion-replay'])assert.equal(partitions.get(name),'development')
  const seen=new Set(),tags=new Set()
  assert.equal(c.stories.length,12)
  assert.equal(Object.keys(c.answers).length,12)
  for(const s of c.stories){
    assert.ok(!seen.has(s.family)&&!tags.has(s.tag)&&s.text.trim()&&s.version===1)
    seen.add(s.family)
    tags.add(s.tag)
    assert.equal(s.license,'synthetic-local')
    assert.equal(partitions.get(s.family),'pilot')
    assert.equal(s.partition,'pilot')
    const answer=c.answers[s.family]
    assert.ok(typeof answer==='string'&&answer.trim()&&!JSON.stringify(viewing(s)).includes(answer))
    assert.ok(!Object.hasOwn(s,'answer')&&!Object.hasOwn(s,'truth'))
    if(s.tag==='长附件')assert.ok(s.attachment.length>2560)
  }
  const allRoles=new Set<string>()
  const keys:string[]=[],observations:string[]=[]
  for(const row of c.cases){
    assert.equal(row.license,'synthetic-local')
    assert.equal(row.partition,'reproduction')
    assert.equal(partitions.get(row.family),row.partition)
    assert.ok(row.owner&&row.expected&&row.forbidden&&row.title&&row.roles.length&&row.variants.length&&
      row.input_version&&row.rubric&&row.level&&Array.isArray(row.allowed))
    assert.ok(/^test\/[a-z-]+\.test\.ts$/.test(row.reference)&&existsSync(new URL(row.reference,root)))
    row.roles.forEach(r=>allRoles.add(r))
    if(row.observation)observations.push(row.observation)
    for(const v of row.variants){
      assert.match(v,/^[a-z_0-9]+$/)
      const key=row.case_id+'/'+v
      keys.push(key)
      const steps=c.tape.sequences[key]
      assert.ok(Array.isArray(steps))
      for(const step of steps){
        assert.match(step.request,/^[a-f0-9]{64}$/)
        assert.match(step.stage,/^[a-z_:0-9]+$/)
        if(step.fault)assert.ok(step.fault==='disconnect'&&step.answer===null)
        else assert.equal(digest(c.tape.answers[step.answer]),step.answer)
      }
    }
  }
  assert.deepEqual(new Set(observations),new Set([...('ABCDEFG'),'D01']))
  assert.deepEqual(allRoles,new Set([...catalogSnapshot().map(a=>a.agent),'controller']))
  assert.deepEqual(keys.sort(),Object.keys(c.tape.sequences).sort())
  assert.doesNotMatch(JSON.stringify(c.tape),/api[_-]?key|bearer\s|sk-[a-z0-9]{12}|authorization|https?:\/\/|\/Users\//i)
  assert.equal(digest(c),read('test/fixtures/agent-eval/frozen.sha256').trim(),'freeze_mismatch')
}
