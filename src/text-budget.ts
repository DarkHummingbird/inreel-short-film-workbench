import {check} from './common.ts'
import type {Delivery} from './text-contract.ts'

// Plans are internal safety limits, not instructions to fill a word count.
// Duration is only one input. Repeated reference documents and image bytes
// are not counted as additional actors or shots.
export function textBudget(stage:string,input:any,delivery?:Delivery,thinking=false){
  const name=delivery?.name??stage
  const ruling=name==='director_arbitration'||input?.task==='review_arbitration'
  const control=ruling||['director_links','director_choice'].includes(name)
  const analysis=/^(director|first_view|text_review)/.test(name)||!!input?.review_type
  const kind=control?'decision':analysis?'analysis':'creation'
  const count=ruling?input?.disputes?.length:delivery?.schema?.required?.length
  const items=Math.max(1,Number(count)||1)
  const subject=input?.review_material??input?.documents?.target??input
  const context=subject?.approved_shot??subject?.approved_script??subject
  const brief=input?.brief??input?.project_settings??input?.documents?.brief
  const durationMs=Number(context?.duration_ms||context?.total_duration_ms||brief?.target_duration_ms)||0
  const seconds=Math.ceil(Math.min(3600,durationMs/1000))
  let density=0
  const seen=new Set<object>()
  function weigh(value:any,depth=0){
    if(!value||typeof value!=='object'||seen.has(value)||depth>10)return
    seen.add(value)
    for(const [k,v] of Object.entries(value)){
      if(Array.isArray(v)){
        if(['shots','segments','beats','characters','props','locations','scenes','cast','target_rows','proposed_characters'].includes(k))
          density+=v.length*240
        if(['dialogue','lines','fact_targets','previous_changes','must_keep','references'].includes(k))density+=v.length*100
      }
      if(typeof v==='string'&&['action','start_state','end_state','sound','raw_brief','source_script','premise','text'].includes(k))
        density+=Math.ceil(v.length/3)
      if(typeof v==='object')weigh(v,depth+1)
    }
  }
  if(!control)weigh(input)
  const estimate=control?512+items*896:Math.min(96000,(analysis?6144:8192)+Math.max(0,seconds)*88+density)
  const tokenBudget=estimate+(thinking?4096:0)
  // A short ruling can always be bounded. Long form output remains under
  // the provider's own default unless a per-model output window is configured.
  const maxChars=control?1024+items*2048:Math.max(65536,estimate*5)
  const totalMs=control?Math.min(600000,90000+items*30000+(thinking?120000:0)):
    Math.min(3600000,Math.max(600000,120000+tokenBudget*48))
  return {kind,items:control?items:undefined,tokenBudget,maxChars,totalMs,
    firstMs:control?60000:150000,idleMs:control?40000:90000}
}
type Budget=ReturnType<typeof textBudget>

export function outputLimit(model:string):number|null{
  let limits
  try{limits=JSON.parse(process.env.INREEL_TEXT_OUTPUT_LIMITS||'{}')}catch{}
  check(limits&&typeof limits==='object'&&!Array.isArray(limits),'请检查文字模型输出上限配置','budget',422,'provider_config')
  const limit=Object.hasOwn(limits,model)?limits[model]:undefined
  check(limit===undefined||Number.isSafeInteger(limit)&&limit>0,'文字模型输出上限必须是正整数','budget',422,'provider_config')
  return limit??null
}

export function tokenParameter(model:string,budget?:Budget){
  const limit=outputLimit(model)
  // Vision uses the configured model window, without the text-only density heuristic.
  if(!budget)return limit===null?{}:{max_tokens:limit}
  if(limit===null&&budget.kind!=='decision')return {}
  return {max_tokens:Math.min(limit??Infinity,budget.tokenBudget)}
}

export const stopMessages={
  first:'等待首段有效输出超时',idle:'模型长时间没有输出新内容',total:'已到本次文字任务的总时限',
  repeat:'模型连续输出相同内容',size:'回复超出本次任务的处理范围',frame:'流式数据包异常过长'
}
type Stop=keyof typeof stopMessages

// Compare an exact contiguous suffix, never counts of field names, actors
// or shot labels. A new shot number or different action breaks the run.
function cycling(text:string,short:boolean){
  const threshold=short?384:4096
  if(text.length<threshold)return false
  const tail=text.slice(-12288)
  const end=tail.length-24,anchor=tail.slice(end)
  let examined=0
  for(let p=tail.lastIndexOf(anchor,end-1);p>=0&&end-p<=1536&&examined++<90;p=tail.lastIndexOf(anchor,p-1)){
    const size=end-p
    const span=Math.max(threshold,size*(short?5:8))
    if(span<=tail.length&&tail.slice(-span,-size)===tail.slice(-span+size))return true
    if(!p)break
  }
  return false
}

export class OutputGuard {
  controller=new AbortController()
  reason?:Stop
  private wait?:ReturnType<typeof setTimeout>
  private wall:ReturnType<typeof setTimeout>
  private inspected=0
  private streaming:boolean
  firstContentMs?:number
  length=0
  constructor(readonly budget:Budget,private started:number,streaming:boolean){
    this.streaming=streaming
    this.wall=this.timer(budget.totalMs,'total')
    if(streaming)this.wait=this.timer(budget.firstMs,'first')
  }
  private timer(ms:number,why:Stop){
    const t=setTimeout(()=>this.stop(why),ms)
    t.unref?.()
    return t
  }
  stop(why:Stop){
    if(this.reason)return
    this.reason=why
    this.controller.abort()
  }
  progress(text:string,delta:string){
    if(this.reason)return
    this.length=text.length
    if(this.streaming&&delta.trim()){
      this.firstContentMs??=Date.now()-this.started
      clearTimeout(this.wait)
      this.wait=this.timer(this.budget.idleMs,'idle')
    }
    if(text.length>this.budget.maxChars)return this.stop('size')
    const short=this.budget.kind==='decision'
    const step=short?96:512
    for(;this.inspected+step<=text.length;){
      this.inspected+=step
      if(cycling(text.slice(Math.max(0,this.inspected-12288),this.inspected),short))return this.stop('repeat')
    }
  }
  close(){
    clearTimeout(this.wait)
    clearTimeout(this.wall)
  }
}
