import {attachReader,matchesLink} from './source-rights.ts'
import {ledger} from './operation-ledger.ts'
import {readProjectIndex,writeProjectIndex} from './project-index.ts'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { dirname, join } from 'node:path'
import { check, clean, conflict, dataDir, id, now, canonical, hash } from './common.ts'

export type Role = 'operations' | 'director' | 'reviewer' | 'owner'
type Members = Record<Exclude<Role, 'reviewer'>, string> & { reviewer?: string }
export type DeliveryReview = {
  decision: 'approve' | 'return', file_ref: string, sha256: string | null,
  actor: string, at: string, note: string, range: { start_ms: number, end_ms: number } | null
}
export type DirectorReview = {
  stage?:string, order?:{id:string,issues:string[]}[], decisions?:string[],
  checks?:string[], attempt:number, deliverable:string, human_decision:string,
  updated?:{id:string,fields:string[],compare?:{field:string,before:string,after:string}[]}[],
  first_view?:any, quality?:any, risk_responses?:any[], changes:import("./promo-revision.ts").Edit[],
}
export type Artifact = {
  ref: string, type: string, language: string | null, status: string, data: any, upstream: string | null,
  author: string, at: string, note?: string,
  basis?:import('./dependency-model.ts').Basis
  role_sources?:Record<string,string[]>
  parent_ref?:string
  independent?:boolean
  changed_fields?:string[]
  manifest?:string
  delivery_review?: DeliveryReview
  text_review?: { human_notes?:string[], director_reviews?:DirectorReview[], fingerprint: string, job_id: string | null, mode: string },
  director_staging?: import("./director-staging.ts").StagingRecord[],
  director_cut?: import("./director-cut.ts").DirectorCut[],
  has_shot_rework?: true,
  shot_revision?: { shot_id: string, previous_board_ref: string, changes: Record<string, { before: any, after: any }>, observation_id: string | null },
  shot_structure_revision?: {
    lineage?:{shot_id:string,parents:string[],lines:string[]}[],
    previous_board_ref: string, added: string[], deleted: string[], reordered: string[], modified: string[],
    keyframes_invalidated: string[], videos_need_regeneration: string[], joins_changed: string[]
  }
}
export type Episode = {
  import_summary?: import('./episodes.ts').ImportSummary
  series_id: string, number: number, previous_id: string, previous_title: string, board_ref: string,
  characters: { character_id: string, name: string, description: string, goal: string }[],
  references: Record<string, string>, wardrobe: Record<string, string>, ending: string
}
export type Wardrobe = {
  ref: string, character_id: string, description: string,
  source?: { episode_id: string, episode_title: string, version: string,links?:any[],operator?:string,digest?:string }
}
export type Project = {
  dependencies?:import('./dependency-model.ts').Dependencies
  archived_jobs?:Record<string,any>
  provider_policy?:Record<string,string[]>
  id: string, title: string, members: Members, version: number, updated: string, languages: string[],
  member_profiles?: Record<string, { name: string, role: string }>,
  brief: any, artifacts: Record<string, Artifact>, current: Record<string, string>, confirmations: Record<string, any>,
  active: Record<string, string>, assets: Record<string, any>, selected: Record<string, string>, notifications: any[],
  localized_selected?: Record<string, Record<string, string>>,
  jobs: Record<string, any>, requests: Record<string, any>, counters: Record<string, number>, feedback: any[],
  billing?: any[],
  preference_events?: import('./preference-scope.ts').PreferenceEvent[]
  delivery_revocations?:Record<string,{approval:string,digest:string,actor:string,at:string}>
  delivery_grants?:Record<string,{approval:string,digest:string,actor:string,at:string}>
  action_holds?:Record<string,{reason:string,at:string,owner:string}>
  operations?: Record<string,import('./operations.ts').Operation>
  brief_dispatch?: { handoff_changed?:boolean,handoff?:{cast:string|null,choice:any,concept:string|null,revision?:number}, operation_id?:string, route_snapshot?:string, dispatch_policy?:'fixed'|'director', offer_concepts?:boolean, models?:{text:string}, brief_ref: string, status: string, step: string, jobs: Record<string, string>, retry_jobs?: Record<string, string>, replace_characters_ref?: string | null, expected_concept_ref?: string | null, error?: string },
  episode?: Episode, wardrobes?: Record<string, Wardrobe>
  join_reviews?: Record<string, any>
  text_review_rules?: { id: string, version: string, source: string, scope: string, text: string }[]
}
export type UserAccount = {
  account: string, name: string, role: Exclude<Role, 'reviewer'>, created_at: string, created_by: string
}

export function episodePosition(p: Project) {
  return { series_id: p.episode?.series_id ?? p.id, number: p.episode?.number ?? 1 }
}

export const slot = (type: string, language?: string | null) => language ? type + ':' + language : type
export const current = (p: Project, type: string, language?: string | null) => p.artifacts[p.current[slot(type, language)]]
export const active = (p: Project, step: number, language?: string | null) => p.confirmations[p.active[slot(String(step), language)]]
export function ref(p: Project, prefix: string) {
  const version = p.counters[prefix] = (p.counters[prefix] || 0) + 1
  return prefix + '@v' + version
}
export function createProject(title: string, operator: string, members: Partial<Record<Role, string>> = {}): Project {
  const accountId = (value: string) => /^[a-z][a-z0-9_-]{2,47}$/.test(value)
  check(accountId(operator), '运营账号格式无效', 'operations')
  for (const key of ['director','owner','reviewer'] as const) check(members[key] == null || accountId(members[key]!), '项目成员账号格式无效', key)
  return {
    id: 'p-' + id(), title, members: { operations: operator, director: members.director || 'dir_zhou', owner: members.owner || 'owner_chen',
      ...(members.reviewer ? { reviewer: members.reviewer } : {}) },
    version: 0, updated: now(), languages: [], brief: { target_languages: ['zh-CN'] }, artifacts: {}, current: {}, confirmations: {},
    active: {}, assets: {}, selected: {}, localized_selected: {}, notifications: [], jobs: {}, requests: {}, counters: {}, feedback: [], billing: [],
  }
}
export function role(p: Project, account: string, expected?: Role): Role {
  const member = expected && p.members[expected] === account ? expected : (Object.keys(p.members) as Role[]).find(key => p.members[key] === account)
  check(member && (!expected || expected === member), expected ? '当前账号没有此操作权限' : '只有项目成员可访问', undefined, 403, 'forbidden')
  return member
}
// Detached objects can only report the job counter. Database-backed objects
// default to the independent ledger. Pass null for explicit legacy comparison.
const books=new WeakMap<Project,ReturnType<typeof ledger>>()
export function unresolvedSubmissions(p:Project){
  const rows=books.get(p)?.calls(p.id)??[]
  return new Set(rows.filter(c=>c.kind==='submit'&&['pending','accepted'].includes(c.status)).map(c=>c.job))
}
export function usage(p: Project,book:ReturnType<typeof ledger>|null|undefined=books.get(p)) {
  const jobs = Object.values(p.jobs)
  const totals: Record<string, number> = {}
  for (const job of jobs) for (const item of job.usage || []) totals[item.unit] = (totals[item.unit] || 0) + item.quantity
  return { jobs, totals:book?book.report(p).totals:totals, unavailable: jobs.filter(job => !job.usage?.length).length }
}
export function openStore(filename = join(dataDir, 'workbench.sqlite')) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS session (token TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS draft (project_id TEXT NOT NULL, account TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, account, key)); CREATE TABLE IF NOT EXISTS user_account (account TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL);')
  const book=ledger(db)
  const persist=(p:Project,old?:ReturnType<typeof book.snapshot>)=>{
    check(!p.dependencies||p.dependencies.version===1,'依赖记录版本不兼容，只读','version',409)
    if(!book.migrate(p))book.sync(p,old)
    const state=JSON.stringify(p)
    const result=db.prepare('INSERT INTO project VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET state=excluded.state').run(p.id,state)
    if(['1','shadow'].includes(process.env.INREEL_PROJECT_INDEX??''))writeProjectIndex(db,p,state)
    return result
  }
  const save=(p:Project)=>db.isTransaction?persist(p):transact(()=>persist(p))
  const get = (projectId: string): Project => {
    const row = db.prepare('SELECT state FROM project WHERE id=?').get(projectId)
    check(row, '项目不存在', undefined, 404, 'not_found')
    return decoded(row.state)
  }
  function decoded(state:unknown):Project {
    const p=JSON.parse(String(state))
    books.set(p,book)
    attachReader(p,(link,operator)=>{
      try{return matchesLink(get(link.project),link,operator)}catch{return false}
    })
    return p
  }
  const all = (): Project[] => db.prepare('SELECT state FROM project').all().map(row => decoded(row.state))
  function transact<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function update(projectId: string, fn: (p: Project) => any) {
    return transact(() => {
      const p = get(projectId)
      const prior=book.snapshot(p)
      const result = fn(p)
      p.version++
      p.updated = now()
      persist(p,prior)
      return { result, version: p.version }
    })
  }
  function receipt(p:Project,value:any){
    if(!value?.ref||!value.type||!Object.hasOwn(p.artifacts,value.ref)||!value.data)return value
    const item=p.artifacts[value.ref],{data,...meta}=value
    if(item.type!==value.type||JSON.stringify(item.data)!==JSON.stringify(data))return value
    const digest=hash(JSON.stringify(data))
    return item.type==='brief_draft'&&JSON.stringify(item)===JSON.stringify(value)
      ?{immutable_draft_ref:item.ref,digest}:{artifact_receipt:meta,digest}
  }
  // Run only as explicit maintenance. Do not infer missing roles, versions or
  // team changes from the current membership of a historical project.
  function compactReceipts(projectId:string,actor:string,expectedVersion:number){
    return transact(()=>{
      const p=get(projectId)
      role(p,actor,'operations')
      conflict(p.version===expectedVersion,'维护前项目已变化')
      const before=JSON.stringify(p.requests).length
      let changed=0
      for(const r of Object.values(p.requests)){
        const packed=receipt(p,r.result)
        if(packed!==r.result&&JSON.stringify(packed).length<JSON.stringify(r.result).length){
          r.result=packed
          changed++
        }
      }
      if(changed)persist(p)
      return {changed,before,after:JSON.stringify(p.requests).length}
    })
  }
  function mutate(projectId: string, account: string, action: string, payload: any, key: string, fn: (p: Project) => any) {
    return transact(() => {
      const p = get(projectId)
      role(p, account)
      check(key && key.length <= 160, '需要 Idempotency-Key', 'Idempotency-Key')
      const roles=Object.keys(p.members).filter(k=>p.members[k]===account).sort()
      const requestId = hash(account + '\n' + key)
      const { expected_version, ...data } = payload
      const fingerprint = hash(canonical({ action, data }))
      if (p.requests[requestId]) {
        check(!p.requests[requestId].roles||p.requests[requestId].roles.every(r=>roles.includes(r)),'原操作权限已变化','account',403,'forbidden')
        conflict(p.requests[requestId].fingerprint === fingerprint, '幂等键已用于其他请求')
        const saved=p.requests[requestId].result
        const ref=saved?.immutable_draft_ref??saved?.artifact_receipt?.ref
        const item=ref&&p.artifacts[ref]
        if(ref)conflict(!!item&&(!saved.digest||saved.digest===hash(JSON.stringify(item.data))),'历史结果不可用，请查看归档')
        const result=saved?.artifact_receipt?{...saved.artifact_receipt,data:item.data}:ref?item:saved
        return { result, version: p.version, replay: true }
      }
      conflict(Number.isSafeInteger(expected_version) && expected_version === p.version, '项目版本已更新，请刷新后操作')
      const prior=book.snapshot(p)
      const result = fn(p)
      p.requests[requestId] = { fingerprint, committed_version:p.version+1, result:receipt(p,result),roles }
      p.version++
      p.updated = now()
      persist(p,prior)
      return { result, version: p.version, replay: false }
    })
  }
  function drafts(projectId: string, account: string) {
    role(get(projectId), account)
    const rows = db.prepare('SELECT key, state, updated_at FROM draft WHERE project_id=? AND account=? ORDER BY updated_at DESC').all(projectId, account)
    return Object.fromEntries(rows.map(row => [String(row.key), { ...JSON.parse(String(row.state)), at:Number(row.updated_at) }]))
  }
  function saveDraft(projectId: string, account: string, key: string, data: any) {
    role(get(projectId), account)
    check(clean(key) && key.length <= 200 && /^[\w:.@-]+$/.test(key), '草稿标识无效', 'draft_key')
    check(Array.isArray(data?.values) && data.values.length <= 500, '草稿内容无效', 'draft')
    const state = JSON.stringify({ values:data.values })
    check(Buffer.byteLength(state) <= 512 * 1024, '草稿超过大小限制', 'draft', 413)
    const updated = Date.now()
    db.prepare('INSERT INTO draft VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, account, key) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at')
      .run(projectId, account, key, state, updated)
    return { values:data.values, at:updated }
  }
  function clearDraft(projectId: string, account: string, key: string) {
    role(get(projectId), account)
    db.prepare('DELETE FROM draft WHERE project_id=? AND account=? AND key=?').run(projectId, account, key)
    return { cleared:true }
  }
  function createUser(input: any, createdBy: string) {
    const account = clean(input.account), name = clean(input.name), role = clean(input.role), password = String(input.password ?? '')
    check(/^[a-z][a-z0-9_-]{2,47}$/.test(account), '账号需为小写字母开头的 3–48 位字母、数字、下划线或连字符', 'account')
    check(name && name.length <= 40, '请填写成员姓名', 'name')
    check(['operations','director','owner'].includes(role), '成员岗位无效', 'role')
    check(password.length >= 8 && password.length <= 128, '密码至少 8 位', 'password')
    check(!db.prepare('SELECT account FROM user_account WHERE account=?').get(account), '账号已存在，请更换账号或直接选用', 'account', 409, 'account_exists')
    const salt = randomBytes(16).toString('hex')
    const passwordHash = scryptSync(password, salt, 64).toString('hex')
    const createdAt = now()
    db.prepare('INSERT INTO user_account VALUES (?, ?, ?, ?, ?, ?, ?)').run(account, name, role, salt, passwordHash, createdAt, createdBy)
    return { account, name, role, created_at: createdAt, created_by: createdBy }
  }
  function user(account: string): UserAccount | null {
    const row: any = db.prepare('SELECT account,name,role,created_at,created_by FROM user_account WHERE account=?').get(account)
    return row ? { account: String(row.account), name: String(row.name), role: row.role, created_at: String(row.created_at), created_by: String(row.created_by) } : null
  }
  function authenticate(account: string, password: string) {
    const row: any = db.prepare('SELECT account,name,role,salt,password_hash,created_at,created_by FROM user_account WHERE account=?').get(account)
    if (!row) return null
    const actual = scryptSync(String(password), String(row.salt), 64)
    const expected = Buffer.from(String(row.password_hash), 'hex')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
      ? { account: String(row.account), name: String(row.name), role: row.role, created_at: String(row.created_at), created_by: String(row.created_by) }
      : null
  }
  const migrateLedger=()=>transact(()=>all().reduce((n,p)=>n+book.migrate(p),0))
  migrateLedger()
  return {
    book,migrateLedger,
    atomic:transact,
    rebuildIndexes:()=>transact(()=>all().reduce((count,p)=>count+writeProjectIndex(db,p,JSON.stringify(p)),0)),
    projectIndex:(projectId:string,actor:string)=>{
      const p=get(projectId)
      role(p,actor)
      return readProjectIndex(db,p)
    },
    get, all, save, update, mutate, compactReceipts, drafts, saveDraft, clearDraft, createUser, user, authenticate, close: () => db.close(),
    sequel(projectId: string, account: string, payload: any, key: string, prepare: (source: Project, number: number) => Project) {
      return mutate(projectId, account, 'episode.create', payload, key, source => {
        role(source, account, 'operations')
        const { series_id } = episodePosition(source)
        const numbers = all().map(episodePosition).filter(item => item.series_id === series_id).map(item => item.number)
        const episode = prepare(source, Math.max(...numbers) + 1)
        save(episode)
        return { id: episode.id, import_summary:episode.episode?.import_summary }
      })
    },
    login(account: string, remember = false) {
      // The prefix is part of the hashed token. A demo cookie must never authorize real work.
      const prefix = remember ? 'remember-' : (process.env.MODEL_MODE ?? 'mock') === 'mock' ? 'mock-' : 'remote-'
      const token = prefix + id() + id()
      db.prepare('INSERT INTO session VALUES (?, ?, ?)').run(hash(token), account, Date.now() + (remember ? 365 : 1) * 86400000)
      return token
    },
    renewRememberedLogin(token: string) {
      if (!token.startsWith('remember-')) return false
      const now = Date.now()
      return db.prepare('UPDATE session SET expires=? WHERE token=? AND expires>?')
        .run(now + 365 * 86400000, hash(token), now).changes > 0
    },
    account(token: string) {
      return db.prepare('SELECT account FROM session WHERE token=? AND expires>?').get(hash(token), Date.now())?.account as string | undefined
    },
    clearSessions() { db.prepare('DELETE FROM session').run() },
    logout(token: string) { db.prepare('DELETE FROM session WHERE token=?').run(hash(token)) },
  }
}
export type Store = ReturnType<typeof openStore>
