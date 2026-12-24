// Standalone, stdout for results and optional stderr for the collector. Reject an unrestricted process before loading jobs.
import {registerHooks} from 'node:module'
try{
  if(!process.permission||['net','child','worker','fs.write'].some(scope=>process.permission.has(scope as any)))
    throw new Error('permissions')
  if(process.execArgv.some(a=>/^--allow-(?:net|fs-write|child-process|worker|addons|wasi)/.test(a)))throw new Error('permissions')
  const format=process.argv[2]??'both'
  if(format==='verify'?process.argv.length!==5:!['json','markdown','both','collect'].includes(format)||process.argv.length>3)throw new Error('format')
  process.env={MODEL_MODE:'mock',WORKBENCH_TEXT_ONLY:'1',DATA_DIR:'/__inreel_offline_only__'}
  let mediaAttempt=false
  const media=new URL('../src/media.ts',import.meta.url).href
  // All production media entry points are replaced before importing the worker.
  // Any new named import fails closed until included here.
  const functions=['mediaPath','probe','referenceJpeg','locationPropReference','persist','mockImage','mockVideo',
    'renderSceneLayout','mockSpeech','mockMusic','cropVideoRight','render','upload','importProviderMedia']
  globalThis[Symbol.for('inreel.offline.deny')]=()=>{mediaAttempt=true;throw new Error('media_denied')}
  registerHooks({load(url,ctx,next){
    if(url!==media)return next(url,ctx)
    return {format:'module',shortCircuit:true,source:functions.map(fn=>
      "export const "+fn+"=globalThis[Symbol.for('inreel.offline.deny')]").join('\n')}
  }})
  const {evaluate,render,receipt,verifyExport}=await import('./agent-eval/runner.ts')
  if(format==='verify'){
    const {readFileSync}=await import('node:fs')
    const read=(i:number)=>JSON.parse(readFileSync(process.argv[i],'utf8'))
    const ok=verifyExport(read(3),read(4))
    process.stdout.write(JSON.stringify({engineering:ok?'passed':'blocked',production:ok?'not_authorized':'blocked'})+'\n')
    if(!ok)process.exitCode=1
  }else{
    const result=await evaluate()
    if(mediaAttempt)throw new Error('media_denied')
    if(format==='collect')process.stderr.write(JSON.stringify(receipt(result))+'\n')
    process.stdout.write(render(result,format==='collect'?'json':format))
    if(result.gate.engineering!=='passed')process.exitCode=1
  }
}catch(error){
  const reason=['permissions','format','media_denied'].includes(error?.message)?error.message:'invalid_suite'
  process.stdout.write(JSON.stringify({engineering:'blocked',reason})+'\n')
  process.exitCode=1
}
export {}
