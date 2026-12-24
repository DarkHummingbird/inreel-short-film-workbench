// Run against a consistent SQLite copy (including any WAL). No data from
// session, draft or credentials tables is queried or included in the report.
import {basename,join} from 'node:path'
import {lstatSync,createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {canonical,hash,check} from '../src/common.ts'
import {openStore} from '../src/store.ts'
import {projectIndex} from '../src/project-index.ts'

// Optional media root is read-only. Report counts only, not filenames or material.
async function auditFile(root:string,asset:any){
  if(typeof asset.file!=='string'||!asset.file||basename(asset.file)!==asset.file)return 'invalid'
  const file=join(root,asset.file)
  try{
    const info=lstatSync(file)
    if(!info.isFile())return 'invalid'
    if(!asset.sha256)return 'unknown'
    const h=createHash('sha256')
    for await(const chunk of createReadStream(file))h.update(chunk)
    if(h.digest('hex')!==asset.sha256||asset.bytes!=null&&asset.bytes!==info.size)return 'changed'
    return 'matched'
  }catch(error){return error.code==='ENOENT'?'missing':'unreadable'}
}
const [input,media]=process.argv.slice(2)
const files={matched:0,missing:0,changed:0,invalid:0,unknown:0,unreadable:0}
check(input,'请指定隔离的项目库副本')
const db=new DatabaseSync(input,{readOnly:true})
process.env.INREEL_PROJECT_INDEX='0'
const copy=openStore(':memory:')
try{
  const originals=db.prepare('SELECT state FROM project ORDER BY id').all().map(row=>JSON.parse(String(row.state)))
  for(const p of originals)copy.save(p)
  const snapshot=()=>copy.all().map(p=>[p.id,hash(canonical(p)),projectIndex(p).business])
  const before=snapshot()
  const first=copy.rebuildIndexes(),again=copy.rebuildIndexes()
  const unchanged=canonical(before)===canonical(snapshot())
  check(unchanged&&first===originals.length&&again===0,'副本校验未通过')
  process.env.INREEL_PROJECT_INDEX='1'
  const dependencies={verified:0,conflict:0,incomplete:0}
  const totals={confirmed:0,missing:0,orphan:0}
  const issues:Record<string,number>={}
  let assets=0,approvals=0,artifacts=0,selections=0
  for(const p of originals){
    const inventory=copy.projectIndex(p.id,p.members.operations)
    check(canonical(inventory)===canonical(projectIndex(p)),'旁路与重建索引不一致')
    if(media)for(const asset of Object.values(p.assets))files[await auditFile(media,asset)]++
    assets+=Object.keys(p.assets).length
    approvals+=Object.keys(p.confirmations).length
    artifacts+=Object.keys(p.artifacts).length
    for(const row of inventory.dependencies.jobs)dependencies[row.evidence]++
    for(const row of inventory.rows){
      totals[row.status]++
      if(row.kind==='selection')selections++
      const reason=row.reason==='unresolved_ref'?row.kind+'_orphan':row.reason
      if(reason)issues[reason]=(issues[reason]??0)+1
    }
  }
  console.log(JSON.stringify({projects:first,artifacts,approvals,assets,selections,first,again,unchanged,totals,issues,dependencies,files:media?files:undefined}))
}finally{copy.close();db.close()}
