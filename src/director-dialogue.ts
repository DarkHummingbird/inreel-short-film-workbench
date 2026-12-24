// Use only attested line IDs, speaker and sound source. Repeated speech alone
// is not a fault. An edit must explicitly require a single audible occurrence.
type Line={line_id:string,speaker_id:string,audio_source:string,text:string}
const words=(s:string)=>s.replace(/[\s，。！？、,.!?；;：:“”「」"…]/gu,'')
const identity=(l:Line)=>JSON.stringify([l.speaker_id,l.audio_source,words(l.text)])
const linesIn=(beats:any[]):Line[]=>beats.flatMap(b=>b.dialogue??[]).filter(l=>l.line_id&&l.speaker_id&&l.text)
const tokens=(s:string)=>s.match(/[A-Za-z][\w-]*/g)??[]

// The director sometimes zero-pads simple numbers (L01 for L1). Never
// reinterpret a real ID, a compound line number or text inside dialogue.
export function lineAliases(beats:any[]){
  const known=new Set(linesIn(beats).map(l=>l.line_id))
  const aliases=new Map<string,string[]>()
  const key=(s:string)=>s.replace(/^L0+(?=\d)/,'L')
  for(const id of known)if(/^L\d+$/.test(id)){
    const k=key(id)
    aliases.set(k,[...(aliases.get(k)??[]),id])
  }
  return (id:string)=>known.has(id)?[id]:aliases.get(key(id))??[]
}

function requirements(beats:any[],targets:string[],acceptance:string){
  const grouped=new Map<string,Line[]>()
  for(const line of linesIn(beats.filter(b=>targets.includes(b.beat_id)))){
    const key=identity(line)
    if(!grouped.has(key))grouped.set(key,[])
    grouped.get(key)!.push(line)
  }
  const groups=[...grouped.values()].filter(g=>g.length>1&&words(g[0].text))
  const required=new Set<Line[]>()
  const clauses=acceptance.replace(/[“「"][^”」"]+[”」"]/g,q=>q.replace(/[。；，]/g,'')).split(/[；;。，,\n]/)
  for(const clause of clauses){
    if(!/(?:只|仅)(?:能|可|有|保留|出现|听到|问答|说|响起|出声|播放|说出|完整出现|完整问答){0,3}一(?:次|处|遍|组)/u.test(clause))continue
    const ids=new Set(tokens(clause))
    const quotes=[...clause.matchAll(/[“「"]([^”」"]+)[”」"]/g)].flatMap(m=>m[1].split(/[/／]/).map(words))
    const named=groups.filter(g=>g.some(l=>ids.has(l.line_id))||quotes.includes(words(g[0].text)))
    if(named.length)named.forEach(g=>required.add(g))
    else if(!quotes.length&&!ids.size&&/(?:对白|台词|问答|原句|这句话|这句)/.test(clause)&&
      (groups.length===1||groups.length===2&&clause.includes('问答')))groups.forEach(g=>required.add(g))
  }
  return [...required]
}

// Parse explicit instructions only. A reference in a quote, comparison or
// parenthesis is not an instruction to keep or drop the referenced line.
export function lineOrders(change:string,known:Set<string>){
  const keep=new Set<string>(),drop=new Set<string>()
  const plain=change.replace(/“[^”]*”|「[^」]*」|"[^"]*"|（[^）]*）/g,'')
  for(const clause of plain.split(/[。；;\n]/)){
    const parts=clause.split(/[，,]/)
    parts.forEach((part,i)=>{
      if(/(?:或|任选|二选一|停顿|前后|之前|之后)/.test(part))return
      const action=/(?:保留|保住|不删|删除|删去|删掉|移除|去掉)/g
      const verbs=[...part.matchAll(action)]
      if(!verbs.length&&/^\s*(?:均|都)?保留\s*$/.test(parts[i+1]??'')){
        for(const id of tokens(part))if(known.has(id))keep.add(id)
      }
      verbs.forEach((m,k)=>{
        const pos=m.index!
        if(/(?:不要|不必|不得|禁止|无需|不再|不)$/.test(part.slice(0,pos)))return
        const tail=part.slice(pos+m[0].length,verbs[k+1]?.index).trim()
        const list=tail||(!k?part.slice(0,pos):'')
        if(/改为|改成|替换|对照|参照|而非|只留动作/.test(list))return
        const set=['保留','保住','不删'].includes(m[0])?keep:drop
        for(const id of tokens(list))if(known.has(id))set.add(id)
      })
    })
  }
  return {keep,drop}
}

export function dialogueConflict(beats:any[],targets:string[],change:string,acceptance=''){
  const lines=linesIn(beats.filter(b=>targets.includes(b.beat_id)))
  const {keep,drop}=lineOrders(change,new Set(lines.map(l=>l.line_id)))
  const errors=[...keep].filter(id=>drop.has(id)).map(id=>id+' 同时要求保留和删除')
  for(const group of requirements(beats,targets,acceptance)){
    const ids=group.map(l=>l.line_id)
    if(ids.filter(id=>keep.has(id)).length>1||ids.every(id=>drop.has(id))){
      errors.push(ids.join('、')+' 是同一句“'+group[0].text.slice(0,48)+'”，验收只允许出声一次，请明确保留一处，其余改成反应或承接')
    }
  }
  return errors.join('。')
}

export function repeatedAfterEdit(material:any,edit:any){
  if(!material.beats||!material.revision_diff||!edit.acceptance)return ''
  const previous=new Map(material.beats.map(b=>[b.beat_id,b]))
  for(const d of material.revision_diff){
    if(d.before)previous.set(d.id,d.before)
    else previous.delete(d.id)
  }
  const targets=edit.target_ids??[edit.id]
  const lines=linesIn(material.beats.filter(b=>targets.includes(b.beat_id)))
  const errors:string[]=[]
  const prior=linesIn([...previous.values()].filter(b=>targets.includes(b.beat_id)))
  const orders=lineOrders(edit.change,new Set(prior.map(l=>l.line_id)))
  for(const line of prior){
    if(!orders.keep.has(line.line_id))continue
    const current=lines.find(l=>l.line_id===line.line_id)
    if(!current||identity(current)!==identity(line))errors.push(line.line_id+' 指定保留的发言缺失或说话人、声源、台词已变化')
  }
  for(const group of requirements([...previous.values()],targets,edit.acceptance)){
    const same=lines.filter(l=>identity(l)===identity(group[0]))
    if(same.length>1)errors.push(same.map(l=>l.line_id).join('、')+' 仍重复出声')
    const {keep}=lineOrders(edit.change,new Set(group.map(l=>l.line_id)))
    if(!same.length&&keep.size&&!lines.some(l=>keep.has(l.line_id)))errors.push([...keep].join('、')+' 指定保留的发言已全部缺失')
  }
  return errors.join('。')
}
