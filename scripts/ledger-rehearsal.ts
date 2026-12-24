// Rehearse on a fresh SQLite backup. The input connection is always read-only.
// The reviewer supplies proof from independent records. No proof export path.
import {backup,DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openStore} from '../src/store.ts'
import {check,dataDir} from '../src/common.ts'

export async function rehearse(filename:string,actor:string,proof:any,root:string){
  check(actor&&actor===process.env.INREEL_LEDGER_REVIEWER,'需要核账权限','actor',403,'forbidden')
  const dir=mkdtempSync(join(root,'ledger-check-'))
  const copy=join(dir,'copy.sqlite')
  try{
    const original=new DatabaseSync(filename,{readOnly:true})
    try{await backup(original,copy)}finally{original.close()}
    const db=openStore(copy)
    try{
      const p=db.get(proof.project)
      const before=db.book.report(p)
      const checkup=db.book.preflightLegacy(p,actor,proof)
      const patch=()=>db.atomic(()=>db.book.upgradeLegacy(p,actor,proof))
      const first=patch(),second=patch()
      const after=db.book.report(p)
      check(!after.inconsistent&&!second.changed&&before.unknown===after.unknown,'升级后需要人工核对','ledger',409,'ledger_mismatch')
      return {copy_only:true,before:before.migration_state,after:after.migration_state,changed:first.changed,
        repeated:second.changed,unknown:after.unknown,batch:checkup.batch}
    }finally{db.close()}
  }finally{rmSync(dir,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [filename,actor,file]=process.argv.slice(2)
    const proof=JSON.parse(readFileSync(file,'utf8'))
    process.stdout.write(JSON.stringify(await rehearse(filename,actor,proof,dataDir))+'\n')
  }catch(e){
    process.stdout.write(JSON.stringify({blocked:true,code:e.code??'invalid_proof'})+'\n')
    process.exitCode=1
  }
}
