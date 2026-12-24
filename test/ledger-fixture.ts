import {createProject,openStore} from '../src/store.ts'
import {newOperation} from '../src/operations.ts'
import {actor,op} from './task-fixture.ts'
export function accounting(t:any,filename=':memory:'){
  const store=openStore(filename)
  t.after(()=>store.close())
  const p=createProject('测试',op)
  const operation=newOperation(p,actor,actor,'producer',null,['producer'],'text')
  store.save(p)
  const update=(f:any)=>store.update(p.id,f).result
  const get=()=>store.get(p.id)
  const report=()=>store.book.report(get())
  function reserve(call:string,bound:number|null=1,options:any={}){
    return update(q=>{
      const {job=call,stage='agent',query=false,currency='CNY',limits,op=operation.id}=options
      const j=q.jobs[job]??={id:job,plan:{task:'producer'},actor,operation_id:op,call_history:[],config:{adapter:'remote'},state:'running'}
      j.execution={call_id:call,attempt_id:'attempt'}
      const result=store.book.reserve(q,j,{stage,attempt:0,query,provider:'fake',model:'mock'},
        {currency,rates:{input_tokens:1},bound,estimate:bound},limits)
      j.call_history.push({wire:true,call_id:call,query})
      return result
    })
  }
  function receipt(call:string,n:number,version=1,extra:any={}){
    update(q=>{
      const job=store.book.calls(q.id).find(c=>c.call===call).job
      const j=q.jobs[job]
      store.book.receive(q.id,call,{version,usage:[{unit:'input_tokens',quantity:n}],...extra})
      const amount=store.book.calls(q.id).filter(c=>c.job===job&&c.kind==='submit').reduce((a,c)=>a+(c.units.input_tokens??0),0)
      j.usage=[{unit:'input_tokens',quantity:amount}]
      if(extra.task_id)j.provider_job_id=extra.task_id
      if(extra.state)j.state=extra.state
    })
  }
  return {store,get,update,report,reserve,receipt,operation}
}
