import {canReuse,canWear,intactBinding,wardrobeLink,inheritReader,sourceLink} from './source-rights.ts'
import {frozen} from './producer-parts.ts'
import {lstatSync,readFileSync} from 'node:fs'
import {basename} from 'node:path'
import {mediaPath} from './media.ts'
import {propBindings} from './prop-bindings.ts'
import { check, clean, clone, hash,canonical } from './common.ts'
import { active, createProject, episodePosition, ref, role, type Project } from './store.ts'

type Occurrence={shot_id:string,field:string,prop_id?:string,view?:string,start_ms?:number,end_ms?:number}
type Imported={kind:string,version:string,local:string,occurrences:Occurrence[],character_id?:string,confirm:boolean}
export type ImportSummary={source:string,board:string,candidates:Imported[],issues:{kind:string,version:string,reason:string}[]}

export function usableCharacterImage(p: Project, asset: any, characterId: string) {
  if (asset?.kind !== 'image') return false
  if (asset.reuse) return canReuse(p,asset)&&!frozen(asset.reuse.generation?.release)&&asset.reuse.kind === 'character' && asset.reuse.character_id === characterId
  if (asset.character_id) return asset.character_id === characterId
  const sourceJob = asset.job_id ? p.jobs[asset.job_id] : null
  return sourceJob?.plan?.task === 'reference' && sourceJob.plan.character_id === characterId
}

export function checkImageFile(asset:any){
  if(!asset?.file||basename(asset.file)!==asset.file)return '文件不可用'
  try{
    const path=mediaPath(asset.file)
    const stat=lstatSync(path)
    if(!stat.isFile()||!stat.size)return '文件不可用'
    if(!asset.sha256)return '缺少文件摘要'
    if(asset.bytes!=null&&asset.bytes!==stat.size||hash(readFileSync(path))!==asset.sha256)return '文件摘要已变化'
    return null
  }catch{return '文件不可用'}
}

export function createSequel(source: Project, actor: string, title: string, number: number,verify=checkImageFile) {
  role(source,actor,'operations')
  const board = source.artifacts[active(source, 3)?.artifact_ref]
  const production = board?.data.production ?? {}
  const script = source.artifacts[active(source, 2)?.artifact_ref]
  check(board && script && board.upstream === active(source, 2)?.ref, '请先确认来源剧集的分镜', 'storyboard')
  const episode = createProject(title, actor, source.members)
  inheritReader(episode,source)
  const previous = { episode_id: source.id, episode_title: source.title }
  const summary:ImportSummary={source:source.id,board:board.ref,candidates:[],issues:[]}
  const imported=new Map<string,Imported>()
  const checks=new Map<string,string|null>()
  function issue(kind:string,version:string,reason:string){
    if(!summary.issues.some(i=>i.kind===kind&&i.version===version&&i.reason===reason))summary.issues.push({kind,version,reason})
    return null
  }
  function image(kind:'character'|'location'|'prop',version:string,occurrence:Occurrence,characterId?:string){
    const asset=source.assets[version]
    if(asset?.kind!=='image'||!asset.file||asset.project_id&&asset.project_id!==source.id)
      return issue(kind,version,'来源不可读取')
    if(!canReuse(source,asset)||!intactBinding(source,active(source,3),version))return issue(kind,version,'原始来源授权无法核对')
    const job=source.jobs[asset.job_id]
    const generation=asset.reuse?.generation??(asset.job_id?{project:source.id,job:asset.job_id,release:job?.release_id}:null)
    const origin=job?.plan
    const purpose=asset.reference_kind??asset.reuse?.kind??(asset.character_id||origin?.task==='reference'?'character':null)
    if(purpose&&purpose!==kind)return issue(kind,version,'素材用途不符')
    if(characterId&&!usableCharacterImage(source,asset,characterId))return issue(kind,version,'角色身份待核对')
    if(generation&&(!generation.release||frozen(generation.release)||asset.job_id&&job?.state!=='succeeded'))
      return issue(kind,version,'素材生成版本已冻结或缺少来源')
    if(!checks.has(version))checks.set(version,verify(asset))
    const error=checks.get(version)
    if(error)return issue(kind,version,error)
    const key=JSON.stringify([source.id,version,kind,characterId])
    const prior=imported.get(key)
    if(prior){
      if(!prior.occurrences.some(row=>JSON.stringify(row)===JSON.stringify(occurrence)))prior.occurrences.push(occurrence)
      return prior.local
    }
    const local = ref(episode, kind + '_reference')
    episode.assets[local] = {
      ref: local, kind: 'image', purpose: 'reference', file: asset.file, sha256: asset.sha256,
      ...(kind==='prop'&&occurrence.prop_id?{prop_id:occurrence.prop_id}:{}),
      bytes: asset.bytes, width: asset.width, height: asset.height, filename: asset.filename,
      reuse: { kind,generation,operator:actor,authority:generation?'generation':'upload',links:[...asset.reuse?.links??[],sourceLink(source,version)],approval:active(source,3)?.ref, character_id: characterId, ...previous, version, original: asset.reuse?.original ?? { episode_id: source.id, version } },
    }
    const item={kind,version,local,occurrences:[occurrence],confirm:kind!=='character',...(characterId?{character_id:characterId}:{})}
    imported.set(key,item)
    summary.candidates.push(item)
    return local
  }
  const characters = clone(script.data.characters) as NonNullable<Project['episode']>['characters']
  const references:Record<string,string>={}
  for(const person of characters){
    const id=person.character_id,version=board.data.references?.[id]
    if(!version)continue
    if(characters.filter(c=>c.character_id===id||c.name===person.name).length!==1){
      issue('character',version,'角色身份不唯一')
      continue
    }
    const local=image('character',version,{shot_id:'',field:'references'},id)
    if(local)references[id]=local
  }
  episode.wardrobes = {}
  const wardrobe: Record<string, string> = {}
  for (const person of characters) {
    if(board.data.references?.[person.character_id]&&!references[person.character_id])continue
    const variants = new Map<string, { description: string, version: string }>()
    const shots = board.data.shots.filter((shot: any) => shot.character_ids.includes(person.character_id))
    for (const shot of shots.length ? shots : [{ shot_id: '' }]) {
      const selected = source.wardrobes?.[production[shot.shot_id]?.wardrobe?.[person.character_id]]
      const requested=production[shot.shot_id]?.wardrobe?.[person.character_id]
      if(requested&&(selected?.character_id!==person.character_id||!canWear(source,selected))){
        issue('wardrobe',requested,'服装版本缺失或身份不符')
        continue
      }
      const version=selected?.ref??(references[person.character_id]?board.data.references[person.character_id]:null)
      if (!version) continue
      variants.set(version, { version, description: selected?.description ?? person.description })
    }
    for (const { description, version } of variants.values()) {
      const local = ref(episode, person.character_id + '_wardrobe')
      const parent=source.wardrobes?.[version]
      const links=parent?[...parent.source?.links??[],wardrobeLink(source,version)]:
        episode.assets[references[person.character_id]].reuse.links
      episode.wardrobes[local] = { ref: local, character_id: person.character_id, description,
        source: { ...previous, version,operator:actor,links,digest:hash(canonical([person.character_id,description])) } }
      summary.candidates.push({kind:'wardrobe',version,local,character_id:person.character_id,occurrences:[],confirm:variants.size!==1})
      if (variants.size === 1) wardrobe[person.character_id] = local
    }
  }
  for(const shot of board.data.shots){
    const shot_id=shot.shot_id,choices=production[shot_id]
    if(!choices)continue
    if(choices.location)image('location',choices.location,{shot_id,field:'location'})
    for(const entry of propBindings(source,choices).entries){
      const {ref:version,field,prop_id,view,start_ms,end_ms}=entry as any
      if(field==='prop_views'&&(!Number.isInteger(start_ms)||!Number.isInteger(end_ms)||
          start_ms<0||end_ms<=start_ms||end_ms>shot.duration_ms)){
        issue('prop',version,'原镜时段无效')
        continue
      }
      if(prop_id&&source.assets[version]?.prop_id&&source.assets[version].prop_id!==prop_id){
        issue('prop',version,'道具身份不符')
        continue
      }
      image('prop',version,{shot_id,field,prop_id,view,start_ms,end_ms})
    }
  }
  const ending = clean(script.data.ending)
  episode.episode = { ...episodePosition(source), number, previous_id: source.id, previous_title: source.title,
    board_ref: board.ref, import_summary:summary, characters, references, wardrobe, ending }
  episode.brief = {
    title, theme: source.brief.theme, goal: source.brief.goal, audience: source.brief.audience,
    target_languages: ['zh-CN'], must_keep: ending ? ['续集承接上集结尾：' + ending] : [],
  }
  return episode
}

export function sequelBindings(project: Project, shots: any[], characters: any[]) {
  const episode = project.episode
  if (!episode) return null
  const same=(key:string)=>{
    const prior=episode.characters.find(person=>person.character_id===key)
    const current=characters.find(person=>person.character_id===key)
    const unique=(people:any[])=>people.filter(person=>person.character_id===key||person.name===prior?.name).length===1
    return (!episode.references[key]||canReuse(project,project.assets[episode.references[key]]))&&prior&&current&&unique(episode.characters)&&unique(characters)&&prior.name===current.name&&prior.description===current.description
  }
  const references = Object.fromEntries(characters.filter(person => same(person.character_id)&&Object.hasOwn(episode.references, person.character_id)&&canReuse(project,project.assets[episode.references[person.character_id]])&&!frozen(project.assets[episode.references[person.character_id]]?.reuse?.generation?.release))
    .map(person => [person.character_id, episode.references[person.character_id]]))
  const production = Object.fromEntries(shots.map(shot => [shot.shot_id, {
    wardrobe: Object.fromEntries(shot.character_ids.filter((key: string) => same(key)&&Object.hasOwn(episode.wardrobe, key)&&canWear(project,project.wardrobes?.[episode.wardrobe[key]]))
      .map((key: string) => [key, episode.wardrobe[key]])),
  }]))
  return { references, production }
}

export function wardrobeDescriptions(project: Project, production: any) {
  return Object.entries(production?.wardrobe ?? {}).flatMap(([character_id, ref]) => {
    const entry = project.wardrobes?.[String(ref)]
    // Listing a board must remain possible after revocation. Approval and
    // sourceProblems enforce the rights again before consuming this entry.
    return entry ? [{ character_id, ref: entry.ref, description: entry.description }] : []
  })
}
