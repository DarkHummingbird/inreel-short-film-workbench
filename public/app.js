const groupCount = shot => (shot.action?.match(/\[\d+(?:\.\d+)?-\d+(?:\.\d+)?s\](?!\s*延续)/g)?.length || 1)
const root = document.querySelector('#app')
const message = document.querySelector('#message')
function confirmAction(message, { title = '确认继续？', detail = '', confirmLabel = '确认继续' } = {}) {
  const dialog = document.querySelector('#confirmation-dialog')
  const previousFocus = document.activeElement
  dialog.querySelector('#confirmation-title').textContent = title
  dialog.querySelector('#confirmation-message').textContent = message
  const detailNode = dialog.querySelector('#confirmation-detail')
  detailNode.textContent = detail
  detailNode.hidden = !detail
  const accept = dialog.querySelector('[data-confirm-accept]')
  const cancel = dialog.querySelector('[data-confirm-cancel]')
  accept.textContent = confirmLabel
  return new Promise(resolve => {
    let accepted = false
    const onAccept = () => { accepted = true; dialog.close() }
    const onCancel = () => dialog.close()
    const onClose = () => {
      accept.removeEventListener('click', onAccept)
      cancel.removeEventListener('click', onCancel)
      dialog.removeEventListener('close', onClose)
      if (previousFocus?.isConnected) previousFocus.focus()
      resolve(accepted)
    }
    accept.addEventListener('click', onAccept)
    cancel.addEventListener('click', onCancel)
    dialog.addEventListener('close', onClose)
    dialog.showModal()
    cancel.focus()
  })
}
const labels = { operations: '运营 · 林', director: '编导 · 周', reviewer: '历史审核账号 · 吴（仅旧项目）', owner: '负责人 · 陈', guest: '访客' }
const langs = { 'zh-CN': '中文', en: '英文', th: '泰语' }
const storyThemes = { AUTO:'按故事需要', SOLO:'单主角（可有配角）', ENSEMBLE:'群像', GL:'女性 × 女性（GL）', BL:'男性 × 男性（BL）', BG:'女性 × 男性（BG）' }
const checkpointNames = { 1:'创意方向', 2:'完整剧情剧本', 3:'分镜脚本与镜头清单', 4:'画面与接镜', 5:'语言素材', 6:'成片交付' }
const checkpointName = step => '确认节点 ' + step + '：' + (checkpointNames[step] ?? '')
const promptTaskLabels = { reference:'人物参考', keyframe:'关键帧', repaint:'局部重绘', location_reference:'场景', visual_board:'视觉分镜', prop_reference:'道具', location_view:'场景新视角', blocking_plan:'俯视调度', layout_plan:'空间布局', prop_plan:'道具规划', video:'逐镜视频' }
const states = { draft:'草稿', pending_review:'待确认', approved:'已通过', returned:'已退回', needs_recheck:'待复核', queued:'排队中', running:'处理中', succeeded:'已完成', failed:'失败', awaiting_query:'待查询', superseded:'历史结果' }
const notifications = { brief_submitted:'Brief 已提交', review:'待你确认', returned:'已退回修改', approved:'已确认', select_languages:'请选择目标语种', owner_feedback:'负责人反馈', operations_feedback:'运营反馈' }
const types = ['concept','script','storyboard','cut','language','delivery']
const tabs = ['brief','story','assets','shots','language','delivery']
const tabNames = ['需求','创意与剧情剧本','素材','分镜和画面','语言素材','成片交付']
let skillList
async function readSkillList(){
  try{skillList=await api(base()+'/skill-catalog')}catch{skillList=null}
}
function skillsPage(){
  if(!skillList) return card('暂时无法读取规则，请刷新重试。')
  const block=(title,content)=>content?'<details><summary>'+x(title)+'</summary><pre class="rule-text">'+x(content)+'</pre></details>':''
  return card('<h2>Agent 与 Skill</h2><p class="muted">'+skillList.length+' 个角色 · 按任务查看当前服务加载的规则。不同模式可复用同一方法。这里仅供查阅。</p>'+
    skillList.map(a=>'<details class="list-item" data-disclosure="agent-'+x(a.agent)+'"><summary>'+x(a.name+' · '+a.agent+' ｜ '+(a.methods.map(m=>m.title).join('、')||'系统规则'))+'</summary>'+
      block('系统提示词',a.system)+block('首次观看',a.firstView)+block('审核裁决',a.arbitration)+
      a.methods.map(m=>block([m.title,m.id,m.version,m.fingerprint?.slice(0,10)].filter(Boolean).join(' · '),[m.source,m.instruction].filter(Boolean).join('\n\n'))).join('')+'</details>').join(''))
}
const allTabs = [...tabs,'jobs','models','skills','team']
const desktopWorkspace = matchMedia('(min-width: 821px)')
const storySections = { characters:'人物设定', concept:'创意方向', script:'剧情剧本' }
const actors = { operations:'op_lin', director:'dir_zhou', owner:'owner_chen' }
const actions = new Map()
const remoteJobTasks = new Set(['producer','creative','writer','storyboard','layout_plan','prop_plan','reference','location_reference','prop_reference','visual_board','location_view','blocking_plan','keyframe','repaint','video','music','director','translate','dubbing','text_review','text_revision'])
const mockVisualTasks = new Set(['reference','location_reference','prop_reference','visual_board','location_view','blocking_plan','keyframe','repaint','video','music'])
const watchedJobs = new Set()
const openedPromptEditors = new Set()
const activeInvocations = new Set()
const reusedJobIds = new Set()
let runtime = {mode:'mock'}
let serial = 0, invocationSerial = 0, session, project, projects = [], inbox = [], usageOverview = { projects: [] }, modelConfig = {}, view = 'projects', tab = 'brief', assetTab = 'characters', language = 'zh-CN', focus = '', messageTimer, usageGroup = 'stage', usageScope = 'all', completedEdit = false, taskPreview = null
let storySection = null
let selectedShotId = null, shotSection = 'script'
let modelEditing = false, teamEditRole = null, briefEditing = false
let writeCount = 0
const formDrafts = new Map()
let serverDrafts = {}
const draftSyncTimers = new Map()
let liveRefreshTimer, liveRefreshBusy = false, liveUpdatePending = false
let writeQueue = Promise.resolve()
const x = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const option = (v, label, selected) => '<option value="' + x(v) + '"' + (selected ? ' selected' : '') + '>' + x(label) + '</option>'
const select = (name, values) => '<select name="' + name + '">' + values.join('') + '</select>'
const label = (name, control) => '<label>' + x(name) + control + '</label>'
const input = (name, value = '', type = 'text') => '<input name="' + name + '" type="' + type + '" value="' + x(value) + '">'
const area = (name, value, cls = '') => '<textarea name="' + name + '" class="' + cls + '">' + x(value) + '</textarea>'
const encoded = value => encodeURIComponent(value)
const record = value => '<pre>' + x(JSON.stringify(value,null,2)) + '</pre>'
const show = (value, title='查看数据') => '<details><summary>' + x(title) + '</summary>' + record(value) + '</details>'
const tag = value => '<span class="tag ' + x(value) + '">' + x(states[value] ?? value) + '</span>'
const card = (html, cls = '') => '<section class="panel ' + cls + '">' + html + '</section>'
const row = html => '<div class="row actions">' + html + '</div>'
const is = role => session?.role === role || (session?.role === 'inspector' && ['operations','director','owner'].includes(role))
const cur = (type, lang) => project?.artifacts[project.current[type + (lang ? ':'+lang : '')]]
const active = (step, lang) => project?.confirmations[project.active[step + (lang ? ':'+lang : '')]]
const productionLanguages = () => project.production_languages ?? (project.languages.length ? ['zh-CN',...project.languages.filter(code=>code !== 'zh-CN')] : [])
const languageLabel = code => code === 'zh-CN' && !project.languages.includes(code) ? '中文母版' : (langs[code] ?? code)
const projectDelivered = () => productionLanguages().length > 0 && productionLanguages().every(code=>active(6,code))
const activeLanguageDraft = code => cur('language',code)?.upstream === active(4)?.ref ? cur('language',code) : null
function languageProgress(code) {
  if (active(6,code)) return '已验收'
  if (code !== 'zh-CN' && !active(6,'zh-CN')) return '待中文验收'
  if (!active(4)) return '待画面确认'
  const delivery = cur('delivery',code)
  if (delivery && delivery.upstream === active(5,code)?.ref) {
    if (delivery.status === 'pending_review') return '待验收'
    if (delivery.status === 'draft') return '待提交'
    if (delivery.status === 'returned') return '验收退回'
    if (delivery.status === 'approved') return '有历史验收版'
  }
  if (active(5,code)) return active(5,code).delivery_manifest ? '待合成' : '需更新同步预览'
  const item = activeLanguageDraft(code)
  return !item ? '待制作' : !item.data.reviewed ? '待确认译文' : !item.data.preview_ref ? '待同步预览' : '待确认同步预览'
}
function confirmStageChange(change, stages) {
  return confirmAction(change+'会重开'+stages+'，历史版本和已有文件会保留。', {
    title:'确认修改？',confirmLabel:'继续修改',
  })
}
const base = () => '/api/projects/' + project.id
const media = ref => base() + '/media/' + encoded(ref)
const statusHeading = (title, artifact) => '<div class="spread"><h2>' + x(title) + '</h2>' + (artifact ? tag(artifact.status) : '') + '</div>'
const version = item => item ? '<p class="label">' + x(item.ref) + (item.upstream ? ' · 依据 ' + x(item.upstream) : '') +
  (item.text_review?.mode === 'automatic' ? ' · ' + automaticReviewLabel(project.jobs[item.text_review.job_id]) : '') + '</p>' : ''
const note = item => item?.note ? '<p class="text">退回意见 · ' + x(item.note) + '</p>' : ''
const video = (url, name) => '<video controls playsinline preload="metadata" src="' + x(url) + '" aria-label="' + x(name) + '"></video>'
const picture = (ref, name) => '<img class="frame" src="' + x(media(ref)) + '" alt="' + x(name) + '">'
const audio = (ref, name) => '<audio controls preload="metadata" src="' + x(media(ref)) + '" aria-label="' + x(name) + '"></audio>'
const assetIsMock = asset => Boolean(asset?.job_id && project?.jobs[asset.job_id]?.config?.adapter === 'mock')
const sceneGroupName = scene => String(scene ?? '').split(/[·，,；;]/)[0].trim()
const stableSceneGroupId = value => {
  let digest = 2166136261
  for (const character of String(value ?? '')) digest = Math.imul(digest ^ character.codePointAt(0), 16777619)
  return 'scene_' + (digest >>> 0).toString(36)
}
const sceneGroupForShot = shot => String(shot?.scene_group_id ?? '').trim() || stableSceneGroupId(sceneGroupName(shot?.scene) || shot?.shot_id)
function propIdForAsset(ref) {
  const asset = project?.assets?.[ref]
  return asset?.prop_id ?? (asset?.job_id ? project?.jobs?.[asset.job_id]?.plan?.input?.prop_id : null) ?? null
}
function propViewsPanel(board,prop,candidates){
  const update=(id,views)=>{
    const production={...board.data.production}
    production[id]={...production[id],prop_views:views}
    return save('storyboard',{...board.data,production})
  }
  const windows=id=>board.data.production?.[id]?.prop_views??[]
  const add=el=>{
    const f=getForm(el),id=f.get('segment'),ref=f.get('view_ref')
    const view=f.get('view').trim()||project.assets[ref]?.prop_view
    if(!view)throw new Error('请填写这一面或状态的名称')
    if(!f.get('start')||!f.get('end'))throw new Error('请输入完整的开始和结束时间')
    const ms=name=>Math.round(Number(f.get(name))*1000)
    return update(id,[...windows(id),{prop_id:prop.prop_id,view,ref,start_ms:ms('start'),end_ms:ms('end')}])
  }
  const needs=(prop.views??[]).filter(v=>v.method==='image' && !windows(v.shot_id).some(w=>w.prop_id===prop.prop_id&&w.view===v.view&&w.start_ms<=v.start_s*1000&&w.end_ms>=v.end_s*1000))
  return '<details class="list-item" data-disclosure="views-'+x(prop.prop_id)+'"><summary>道具视图与出镜时段'+(needs.length?' · '+needs.length+' 项配图建议待核对':'')+'</summary><p>同一道具可切换视图。设置时段后，本段只在指定时间引用对应图片。简单变化可直接写进文字分镜。</p>'+
    (prop.views??[]).map(v=>'<p>'+x([v.shot_id,v.start_s+'–'+v.end_s+' 秒',v.view,v.method==='image'?'建议配图':'文字描述',v.reason].join(' · '))+'</p>').join('')+
    board.data.shots.map(({shot_id:id})=>windows(id).filter(v=>v.prop_id===prop.prop_id).map(v=>row(x([id,v.start_ms/1000+'–'+v.end_ms/1000+' 秒',v.view,v.ref].join(' · '))+button('移除',()=>update(id,windows(id).filter(w=>w!==v)),'small ghost'))).join('')).join('')+
    (candidates.length?form('views-'+prop.prop_id,label('视频段',select('segment',board.data.shots.map(a=>option(a.shot_id,a.shot_id+' · '+a.duration_ms/1000+' 秒',a.shot_id===prop.shot_ids[0]))))+
      label('引用图片',select('view_ref',candidates.map(a=>option(a.ref,(a.prop_view||'主图')+' · '+a.ref))))+
      label('视图名称（可沿用图片名称）',input('view'))+row(label('开始秒',input('start',0,'number'))+label('结束秒',input('end','','number')))+button('添加时段',add,'small')):'<p>有道具图片后可绑定时段。</p>')+'</details>'
}
function boundPropReference(shotId, propId) {
  const binding = project?.artifacts?.[project.current.storyboard]?.data?.production?.[shotId] ?? {}
  const timed=binding.prop_views?.find(v=>v.prop_id===propId)
  if(timed)return timed.ref
  if (binding.props?.[propId]) return binding.props[propId]
  return binding.prop && propIdForAsset(binding.prop) === propId ? binding.prop : ''
}
function localizedMode(id){
  const video=project.assets[project.selected[id]]
  const plan=project.jobs[(video?.derived_from?project.assets[video.derived_from]:video)?.job_id]?.plan
  return plan?.video_mode==='references'?{video_mode:'references',reference_images:plan.video_references}:{video_mode:'first_frame'}
}
function propSources(binding,opening=false){
  const views=binding.prop_views??[]
  const refs=new Map()
  const mapped=Object.entries(binding.props??{})
  const legacyId=propIdForAsset(binding.prop)??mapped.find(([,ref])=>ref===binding.prop)?.[0]
  for(const [id,ref] of [...mapped,[legacyId,binding.prop]]){
    if(ref&&!views.some(v=>v.prop_id===id||v.ref===ref))refs.set(ref,'道具')
  }
  for(const v of views)if(!opening||v.start_ms===0){
    refs.set(v.ref,(refs.get(v.ref)??'道具')+' · '+v.view+' '+v.start_ms/1000+'–'+v.end_ms/1000+'秒')
  }
  return [...refs].map(([ref,role])=>({ref,role}))
}
function boundPropReferences(shotId) {
  const binding = project?.artifacts?.[project.current.storyboard]?.data?.production?.[shotId] ?? {}
  const references = propSources(binding,true).map(item=>item.ref)
  return [...new Set(references)]
}
function withPropBinding(binding, propId, ref) {
  const next = { ...(binding ?? {}) }
  const props = { ...(next.props ?? {}) }
  if (next.prop) {
    const legacyPropId = propIdForAsset(next.prop)
    if (legacyPropId && !props[legacyPropId]) props[legacyPropId] = next.prop
    if (legacyPropId) delete next.prop
  }
  if (ref) props[propId] = ref
  if (Object.keys(props).length) next.props = props
  return next
}
function withoutPropBinding(binding, propId) {
  const next = { ...(binding ?? {}) }
  if(next.prop_views)next.prop_views=next.prop_views.filter(v=>v.prop_id!==propId)
  if (next.prop && propIdForAsset(next.prop) === propId) delete next.prop
  const props = { ...(next.props ?? {}) }
  delete props[propId]
  if (Object.keys(props).length) next.props = props
  else delete next.props
  return next
}
function layoutIsCalibrated(asset, primaryRef) {
  if (asset?.reference_kind !== 'layout' || !primaryRef) return false
  if (asset.source_location && asset.source_location !== primaryRef) return false
  if (asset.calibration_mode === 'manual') return false
  const plan = asset.layout_plan_job_id ? project?.jobs?.[asset.layout_plan_job_id] : null
  const data = plan?.result?.data ?? plan?.result?.response?.result
  const zones = data?.layout?.clearance_zones
  return plan?.state === 'succeeded' && plan?.vision_calibrated === true && plan?.plan?.input?.layout_context?.primary_view?.asset_ref === primaryRef &&
    !(plan?.result?.response?.issues ?? []).some(issue => issue.code === 'camera_target_conflict') &&
    Array.isArray(zones) && zones.length > 0 && zones.every(zone => zone?.kind !== 'service_area' || zone?.attached_object_id) && Boolean(data?.layout)
}
function suggestSceneViews(shots) {
  const repeated = shots.length > 1
  const content = shots.map(shot => [shot.scene, shot.framing, shot.camera, shot.start_state, shot.action, shot.end_state].filter(Boolean).join(' ')).join(' ')
  const exterior = /(室外|外景|户外|草地|草坪|公园|路边|街道|马路|广场|河岸|海边|沙滩|操场|田野|巷口|校门|天桥|车站外)/.test(content)
  const interior = /(室内|屋内|店内|房间|客厅|卧室|厨房|办公室|走廊|仓库|车厢|电梯|大堂|照相馆|咖啡馆|面馆|早餐店|餐厅|教室|车间)/.test(content)
  const moving = /(走进|走出|走向|跑向|跑过|穿过|绕过|拖起|推向|退到|起身|蹲下|来到|经过|移动|转身|停下)/.test(content) ||
    shots.some(shot => shot.start_state && shot.end_state && shot.start_state !== shot.end_state)
  const cast = new Set(shots.flatMap(shot => shot.character_ids ?? []))
  const distinctCameras = new Set(shots.map(shot => String(shot.camera ?? '').trim()).filter(Boolean)).size
  const spatialPressure = moving || distinctCameras > 1 || (cast.size > 1 && shots.length > 1)
  const needsTechnicalLayout = repeated && interior && !exterior && spatialPressure
  const explicitOverhead = /(俯拍|俯视|顶拍|正上方)/.test(content)
  const needsOverhead = repeated && (needsTechnicalLayout || explicitOverhead)
  const needsEntrance = repeated && /(进门|入口|推门|走进|从门口|门后进入)/.test(content)
  const needsReverse = repeated && (/(反打|背面|背后|反向|相反方向)/.test(content) ||
    (needsTechnicalLayout && distinctCameras > 1))
  const reason = !repeated
    ? '只有一条场景镜头，主视角足够，不生成俯视或其他视角。'
    : exterior && !needsOverhead
      ? '外景的空间边界通常不需要室内矩形俯视图；按镜头文字只保留主视角，确有入口或反向需求时再单独增加。'
      : needsTechnicalLayout
        ? '同一室内空间有多镜、人物移动或遮挡关系，建议主视角、技术布局和真实俯视，并按镜头需要增加进门/反向视角。'
        : '同一场景虽有复用，但当前镜头没有足够的空间移动或机位变化压力，只保留主视角。'
  return { repeated, exterior, interior, needsTechnicalLayout, needsOverhead, needsEntrance, needsReverse, reason }
}
const scenePrimaryRequest = (group, count) => '为场景组“' + group + '”生成一张可供 ' + count + ' 个分镜复用的主视角场景参考。只生成一张完整、无拼贴、无分格的照片，不包含俯视图、进门图或反向图。锁定空间结构、固定物位置、材质、唯一主光方向和时间。只保留固定陈设，清空临时剧情道具和人物。'
function imagePicker(name, current, items, preferredRef = '', { linkOriginal = false, fieldLabel = '', showPreview = true, labelFor } = {}) {
  const unique=[...new Map(items.filter(Boolean).map(a => [a.ref,a])).values()]
  const displayed = current || (unique.some(a => a.ref === preferredRef) ? preferredRef : '')
  const selector = select(name,[option("","请选择图片"),...unique.map((a,i) => option(a.ref,
    labelFor ? labelFor(a) : (assetIsMock(a) ? '模拟占位图 · ' : '') + (a.filename || (a.reuse ? '沿用图片' : '候选图片 '+(i+1))) + ' · ' + a.ref,a.ref === displayed))])
  return '<div class="asset-picker">' + (fieldLabel ? label(fieldLabel,selector) : selector) +
    '<small class="asset-picker-note">' + (displayed && displayed !== current ? (assetIsMock(project.assets[displayed]) ? '自动显示最新模拟占位图；这不是正式选版。' : '自动显示最新生成候选；确认后请点击保存或绑定。') : '') + '</small>' +
    (showPreview ? '<img class="asset-picker-preview" alt="所选图片预览" data-current-ref="' + x(current ?? '') + '"' + (displayed ? ' src="' + x(media(displayed)) + '"' : ' hidden') + '>' : '') +
    (linkOriginal ? '<a class="asset-original" target="_blank" rel="noopener"'+(displayed ? ' href="'+x(media(displayed))+'"' : ' hidden')+'>查看原图</a>' : '') + '</div>'
}
function updateImagePickerPreview(picker, ref) {
  const preview = picker?.querySelector('.asset-picker-preview')
  const original = picker?.querySelector('.asset-original')
  const saveCharacter = picker?.closest('form')?.querySelector('[data-save-character-reference]')
  if (saveCharacter) {
    const selected = Boolean(ref && ref === preview?.dataset.currentRef)
    saveCharacter.disabled = !ref || selected
    saveCharacter.textContent = selected ? '已选用此版本' : '保存人物选版'
    const status = picker.querySelector('.asset-picker-note')
    if (status) status.textContent = selected ? '此图已绑定。要换图，请在上方选择其他版本。' :
      ref ? '点击「保存人物选版」以使用当前预览图。' : '请先选择一张人物参考图。'
  }
  if (preview) preview.hidden = !ref
  if (original) original.hidden = !ref
  if (!ref) return
  if (preview) preview.src = media(ref)
  if (original) original.href = media(ref)
}
const languageOptions = values => Object.entries(langs).map(([code,name]) => '<label class="label-inline"><input type="checkbox" name="language" value="' + code + '"' + (values?.includes(code) ? ' checked' : '') + '> ' + name + '</label>').join('')
const actorName = account => project?.member_profiles?.[account]?.name ?? (account === 'reviewer_wu' ? labels.reviewer : labels[Object.keys(actors).find(key => actors[key] === account)] || account)
function button(label, fn, cls = '', disabled = false, attrs = '', detail = '') {
  const id = String(++serial)
  actions.set(id, fn)
  const icon = cls.includes('side-projects') ? '▦' : cls.includes('side-inbox') ? '◉' : cls.includes('side-jobs') ? '▤' : cls.includes('side-config') ? '⚙' : cls.includes('side-team') ? '♙' : ''
  return '<button type="button" class="btn ' + cls + '" data-action="' + id + '"' + (disabled ? ' disabled' : '') + ' ' + attrs + '>' + (icon ? '<span class="side-icon" aria-hidden="true">'+icon+'</span>' : '') +
    (detail ? '<span>' + x(label) + '</span><small>' + x(detail) + '</small>' : x(label)) + '</button>'
}
function form(id, html) { return '<form id="' + id + '" autocomplete="off">' + html + '</form>' }
function getForm(element, fallback) {
  const node = element.closest('form') || document.getElementById(fallback)
  if (!node) throw new Error('找不到当前编辑表单')
  return new FormData(node)
}
async function selectShotCandidate(element, shotId, ref, decision, language = '') {
  const form = element.closest('form')
  const noteField = form?.querySelector('[name="note"]')
  const reviewNote = String(noteField?.value ?? '').trim()
  if (!noteField || !reviewNote) {
    noteField?.setAttribute('aria-invalid', 'true')
    noteField?.focus()
    throw new Error('看片后填写人工结论及理由')
  }
  await write('shots/' + encoded(shotId) + '/select', {
    ref,
    decision,
    note: reviewNote,
    ...(language ? { language } : {}),
  })
  flash((decision === 'accept' ? '看片通过并采用：' : '已退回此候选：') + ref)
}
function focusErrorField(field) {
  if (!field) return
  for (const node of document.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute('aria-invalid')
  const aliases = { brief:'raw', target_languages:'language', languages:'language', wardrobe:'description' }
  let target
  if (field.startsWith('shots/')) {
    const index = Number(field.split('/')[1])
    const card = document.querySelectorAll('[data-shot-card]')[index]
    if (card) {
      const details = card.querySelector('details')
      if (details) details.open = true
      target = card.querySelector('textarea, input, select')
    }
  } else {
    const name = aliases[field] ?? field
    target = document.getElementsByName(name)[0] ?? document.getElementById(name)
    if (!target && field.includes('/')) target = document.getElementsByName(field.split('/').at(-1))[0]
  }
  if (!target) return
  target.setAttribute('aria-invalid', 'true')
  target.scrollIntoView({ behavior:'smooth', block:'center' })
  target.focus({ preventScroll:true })
}
function flash(text, error = false, field = '') {
  message.textContent = text
  message.hidden = false
  message.className = error ? 'error' : ''
  message.setAttribute('role', error ? 'alert' : 'status')
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => { message.hidden = true }, error ? 8500 : 3400)
  if (error) focusErrorField(field)
}
async function api(path, method = 'GET', body, headers = {}) {
  const init = { method, headers: { ...(body instanceof File ? {} : { 'Content-Type':'application/json' }), ...headers },
    body: body === undefined ? undefined : body instanceof File ? body : JSON.stringify(body) }
  let res, result
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = await fetch(path, init)
      result = await res.json()
      break
    } catch {
      if (attempt === 1) {
        const networkError = new Error(method==='GET'?'暂时无法刷新，连接恢复后将同步项目进度。':'未收到提交回执，后台可能已接收。请先查看项目进度，避免重复提交。')
        networkError.code = 'network_interrupted'
        throw networkError
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  if (!res || !result) throw new Error('连接中断，服务端未返回结果')
  if (!res.ok) {
    const error = new Error(result.message + (result.field ? ' · ' + result.field : ''))
    error.field = result.field
    error.code = result.code
    throw error
  }
  return result
}
async function refreshProject() {
  if (!project) return
  const next = await api(base())
  if (next.id!==project?.id || next.version<project.version) return
  project = next
  if (!productionLanguages().includes(language)) language = productionLanguages()[0] ?? 'zh-CN'
  watchPendingProjectJobs()
}
function watchPendingProjectJobs() {
  if (!session || !project) return
  for (const item of Object.values(project.jobs)) {
    if ((['queued','running'].includes(item.state) || (item.state === 'awaiting_query' && item.query_available)) && remoteJobTasks.has(item.plan.task)) {
      watchBackgroundJob(item.id,item.plan.task)
    }
  }
}
async function refreshModelConfig() {
  if (!project) return
  if(tab==='skills')await readSkillList()
  try { modelConfig = await api(base() + '/model-config') } catch { modelConfig = {} }
}
async function refreshDrafts() {
  if (!project) { serverDrafts = {}; return }
  try { serverDrafts = await api(base() + '/drafts') } catch { serverDrafts = {} }
}
async function refreshLists() {
  ;[projects, inbox, runtime, usageOverview] = await Promise.all([api('/api/projects'), api('/api/notifications'), api('/api/runtime'), api('/api/usage')])
}
async function writeDetailed(path, body = {}) {
  const projectId = project.id
  const projectBase = base()
  const initialVersion = project.version
  const operation = writeQueue.then(async () => {
    const expectedVersion = project?.id === projectId ? project.version : initialVersion
    const result = await api(projectBase + '/' + path, 'POST', { expected_version: expectedVersion, ...body }, { 'Idempotency-Key': crypto.randomUUID() })
    if (project?.id === projectId) await refreshProject()
    return result
  })
  writeQueue = operation.catch(() => {})
  const result = await operation
  writeCount++
  return result
}
async function write(path, body = {}) { return (await writeDetailed(path, body)).result }
async function save(type, data, extra = {}) { return write('artifacts', { type, data, ...extra }) }
async function fileUpload(element, field, purpose, meta = {}) {
  const file = getForm(element).get(field)
  if (!file?.size) throw new Error('请先选择文件')
  const { result } = await api(base() + '/assets', 'POST', file, {
    'Idempotency-Key':crypto.randomUUID(), 'X-Expected-Version':String(project.version),
    'X-Asset-Purpose':purpose, 'X-Filename':encoded(file.name),
    ...(meta.reference_kind ? { 'X-Reference-Kind':meta.reference_kind } : {}),
    ...(meta.character_id ? { 'X-Character-Id':meta.character_id } : {}),
    ...(meta.prop_id ? { 'X-Prop-Id':meta.prop_id } : {}),
  })
  await refreshProject()
  return result
}
const imageGenerationTasks = new Set(['reference','keyframe','repaint','location_reference','prop_reference','visual_board','location_view','blocking_plan'])
function generationChoices(task,args,info) {
  const target = task==='text_review' ? args.media : args
  const kind = target?.task ?? task
  const media = kind==='video' ? 'video' : imageGenerationTasks.has(kind) ? 'image' : null
  const source = project.jobs[args.keyframe_review_id ?? args.video_review_id] ??
    project.jobs[target?.keyframe_prompt_id ?? target?.video_prompt_id] ?? project.jobs[args.retry_of]
  const planning=task==='storyboard'
  const fields = task==='dubbing' ? [] : ['text']
  if (planning) fields.push('video')
  if (media) fields.unshift(media)
  const board=(target?.language || kind==='video') && project.artifacts[active(3)?.artifact_ref] || cur('storyboard')
  const shot = board?.data.shots.find(s=>s.shot_id===target?.shot_id)
  const planned=target?.localized_batch?board?.data.shots??[]:shot?[shot]:[]
  const grouped=planned.some(shot=>(shot.action?.match(/\[\d+(?:\.\d+)?-\d+(?:\.\d+)?s\](?!\s*延续)/g)?.length ?? 0)>1)
  const selected = {}
  const role=task==='text_review'?task:kind==='video'?'vfx':
    imageGenerationTasks.has(kind)||['layout_plan','prop_plan'].includes(kind)?'art':task
  let html = fields.map(key=>{
    const fallback=key==='text' ? info.agent_models?.[role] ?? info.models.text : info.models[key]
    const models=[...new Set([fallback,info.models[key],...info.choices[key]])]
    const choices=models.map(name=>{
      const caps=key==='video' ? info.video_options[name] : null
      const durations=caps?.supported_durations_ms
      const incompatible=key==='video' && ((!planning && target.video_mode!=='references' && !caps?.first_frame) || (grouped && !['happywan','happywan-prime'].includes(name)) || (target.video_mode==='references' && !caps.references) ||
        planned.some(s=>!durations?.includes(s.duration_ms)))
      const textInfo=key==='text'?info.text_options?.[name]:null
      const detail=textInfo?' · '+textInfo.provider+(textInfo.format==='json_schema'?' · 结构化输出':textInfo.format?' · JSON 兼容':'')+(textInfo.configured?'':' · 未配置'):durations?.length ? ' · '+durations[0]/1000+'–'+durations.at(-1)/1000+' 秒' : ''
      return {name,incompatible,detail}
    })
    // A fresh submission uses today's text setting, even if the old attempt used Max.
    const preferred=key==='text' ? fallback : source?.config?.[key] ?? fallback
    selected[key]=choices.find(c=>c.name===preferred && !c.incompatible)?.name ?? choices.find(c=>!c.incompatible)?.name ?? fallback
    const title = planning && key==='video' ? '分镜适配模型（仅规划，不生成视频）' : key==='text' ? (task==='text_review'?'文字审核模型':media&&!args.prompt_only?'提示词模型':'文字模型') :
      (key==='image'?'图片模型':'视频模型')+(task==='text_review'||args.prompt_only?'（目标）':'')
    const modelField=label(title,'<select data-model-kind="'+key+'">'+choices.map(c=>
      '<option value="'+x(c.name)+'"'+(c.incompatible?' disabled':'')+(c.name===selected[key]?' selected':'')+'>'+
      x(c.name+(c.incompatible?' · 不兼容':c.detail)+(c.name===fallback?' · 默认':''))+'</option>').join('')+'</select>')
    if (key!==media) return modelField
    selected.resolution=source?.config?.resolution ?? '720P'
    return modelField+label((media==='image'?'图片':'视频')+'清晰度',
      '<select data-model-kind="resolution"></select>')
  }).join('')
  if (fields.includes('text') && task!=='director') {
    const reviewer=task==='text_review'?'本次所选模型':info.agent_models?.text_review ?? info.models.text
    html+='<small>文字审核用 '+x(reviewer)+'，创作争议由导演用 '+x(info.agent_models?.director ?? info.models.text)+' 裁决。导演要求复核时使用 '+x(info.agent_models?.review_recheck??reviewer)+'。补审和裁决会增加文字用量。</small>'
  }
  if (planning || (task==='writer' && cur('brief')?.data.goal==='series_promotion'))
    html+='<small>'+(cur('brief')?.data.goal==='series_promotion'?'导演首审一次列齐问题，返工后只核对原意见。':'')+'一般建议留给你判断，最终草稿需人工确认。复核和返工会增加文字模型用量。</small>'
  if (planning) html+='<label data-segment-picker hidden>单次视频目标秒数（选填）<input type="number" data-segment min="2" max="45" step="1" placeholder="自动按剧情分组，单条 2–45 秒"></label><small>选择 HappyWan 系列可在一条视频内安排多个镜头。其他模型按单镜编排。</small>'
  if (planning) html+='<label class="prepare-prompts"><input type="checkbox" data-prepare-prompts>分镜通过后批量准备人物和场景提示词（额外调用美术和审核模型，产生文字费用，不生图）</label>'
  if (fields.length) html+='<small>仅本次使用 · 未标服务商的模型使用百炼（'+x(info.region==='cn-beijing'?'北京':'新加坡')+'）。</small>'
  if (task==='layout_plan') html+='<small>如需读图，使用项目视觉模型 '+x(info.models.vision)+'。</small>'
  return {html,selected,media,source}
}

function stageSummary(stages) {
  const labels={main:'主任务',review:'文字审核',director:'导演',recheck:'补证复核',appeal:'争议复查',repair:'补正',media:'媒体生成',speech:'配音'}
  const source={override:'本次指定',role:'岗位配置',default:'项目默认'}
  const groups={producer:'制片',creative:'创意',director:'导演派工',art:'美术提示词'}
  return (stages??[]).map(s=>[groups[s.group]||s.group,labels[s.stage]||s.stage,s.model,source[s.source],s.conditional?'可能追加':'',
    s.output_limit?'输出上限 '+s.output_limit+' Token':s.unbounded?'未配置输出上限':'',s.budget_blocked||'',
    s.declared===false?'未登记能力':'',s.missing_price?'缺单价':'',!s.configured?'未配置连接':'',s.paused?'已暂停':''].filter(Boolean).join(' · ')).join('\n')
}
function modelReceipts(job) {
  const rows=Object.entries(job.provider_receipts??{}).filter(([,v])=>v.requested_model&&!v.reused_from)
  if(!rows.length)return ''
  return '<details><summary>查看分阶段模型与规则</summary>'+rows.map(([name,v])=>{
    const spec=v.task_spec
    const text=[spec?.agent||v.role||name,spec?.stage||name,'请求 '+v.requested_model,'返回 '+(v.actual_model??v.model??'未知'),
      v.usage_status==='unknown'?'用量未知':'',v.wire_prompt_hash?'系统词 '+v.wire_prompt_hash.slice(0,12):'',
      ...(spec?.fragments??[]).map(f=>f.id+' '+f.fingerprint.slice(0,12))]
    return '<p>'+x(text.filter(Boolean).join(' · '))+'</p>'
  }).join('')+'</details>'
}

async function chooseJobModels(task,args={},message='',batch=false) {
  if (!['remote','dashscope'].includes(runtime.mode)) return {}
  const origin=project.id
  const info=await api(base()+'/model-config')
  if (project?.id!==origin) throw new Error('项目已切换，请重新操作')
  if (!info.choices || !info.video_options || !info.image_options) throw new Error('请重启工作台后端以加载模型列表')
  const {html,selected,media,source}=generationChoices(task,args,info)
  const audit=task==='text_review'
  const dialog=document.querySelector('#confirmation-dialog')
  const picker=dialog.querySelector('#generation-models')
  const detail=dialog.querySelector('#confirmation-detail')
  const accept=dialog.querySelector('[data-confirm-accept]')
  picker.innerHTML=html
  picker.hidden=!html
  if(task==='storyboard'&&args.segment_seconds)picker.querySelector('[data-segment]').value=String(args.segment_seconds)
  function refreshResolution(){
    if (!media) return
    const field=picker.querySelector('[data-model-kind="resolution"]')
    const caps=info[media+'_options'][selected[media]]
    const landscape=(audit ? args.media?.task : task)==='reference'
    const options=caps.resolutions.map(value=>{
      const size=caps.sizes?.[value]
      const pixels=size ? ' · '+(landscape ? [...size].reverse() : size).join(' × ') : ''
      return new Option(value+pixels+(value==='720P'?' · 默认':''),value)
    })
    if (!caps.resolutions.includes(selected.resolution)) {
      options.unshift(new Option('请重新选择清晰度',''))
      selected.resolution=''
    }
    field.replaceChildren(...options)
    field.value=selected.resolution
  }
  refreshResolution()
  let serial=0,token
  const requestedModels=()=>{
    const models={...selected}
    const role=task==='text_review'?task:media==='video'?'vfx':
      media==='image'||['layout_plan','prop_plan'].includes(task)?'art':task
    if(!batch&&models.text===(info.agent_models?.[role]??info.models.text))delete models.text
    return models
  }
  const prepare=()=>!!picker.querySelector('[data-prepare-prompts]')?.checked
  async function update(){
    token=undefined
    const ticket=++serial
    const segment=picker.querySelector('[data-segment]')
    if(segment){
      const enabled=['happywan','happywan-prime'].includes(selected.video)
      segment.closest('label').hidden=!enabled
      if(enabled && segment.value)args.segment_seconds=Number(segment.value)
      else delete args.segment_seconds
    }
    accept.disabled=true
    detail.hidden=false
    detail.textContent='正在核对模型与费用…'
    if (info.text_options?.[selected.text]?.configured===false) {
      detail.textContent='当前文字模型的连接不可用，请配置连接或重新选择模型。'
      return
    }
    if (media && !selected.resolution) {
      detail.textContent='当前模型不支持原清晰度，请重新选择。'
      return
    }
    const changed=media && source?.config && (selected.resolution!==(source.config.resolution ?? '720P') ||
      [media,'text'].some(key=>source.config[key] && selected[key]!==source.config[key]))
    try{
      if (project?.id!==origin) throw new Error('项目已切换')
      const preview=await api(base()+'/jobs/preview','POST',{task,...args,models:requestedModels(),prepare_initial_prompts:prepare()})
      if (ticket!==serial) return
      token=preview?.preview_token
      const est=preview?.estimate
      let price='实际费用以各服务商账单为准。'
      if (est?.mode==='remote') {
        const range='¥'+est.low.toFixed(2)+'–¥'+est.high.toFixed(2)
        price=(est.note?.startsWith('未配置') ? '部分单价未配置，无法估算总费用。' : '预估 '+range+'。')+price
      }
      if(changed && !args.prompt_only && !audit) price='已更换模型或清晰度，提交前将重新审核。'+price
      const originLabel=preview?.plan?.context?.brief_draft?'需求草稿 '+preview.plan.context.brief_draft:
        task==='producer' && preview?.plan?.context?.brief?'已提交需求 '+preview.plan.context.brief:''
      detail.textContent=(originLabel?originLabel+'。':'')+price+(task==='dubbing'||audit?'':' 自动审核和返工可能增加文字费用。')
      if(preview?.blocked?.length)detail.textContent+=' 以下目标无法通过预检，本次不发送，修正后须重新预览。'+preview.blocked.map(i=>i.target+' · '+i.reason).join('、')
      if(preview?.stages?.length){
        detail.style.whiteSpace='pre-line'
        if(batch)detail.textContent+=' 批量任务按各阶段实际调用计费，未估算合计。'
        else if(est?.mode==='remote')detail.textContent+=' 预估仅含主调用及媒体基础费用，其他阶段另计。'
        detail.textContent+='\n'+stageSummary(preview.stages)
        if(preview.stages.some(s=>s.declared===false||!s.configured||s.paused||s.budget_blocked)){token=undefined;return}
      }
      accept.disabled=!token
    }catch(error){
      if(ticket===serial) {
        if(['target_invalid','stale_board'].includes(error.code)){
          selectedShotId=''
          taskPreview=null
        }
        detail.textContent=error.message || '无法核对本次请求，请重试'
      }
    }
  }
  picker.onchange=e=>{
    const key=e.target.dataset.modelKind
    if(!key)return update()
    selected[key]=e.target.value
    if (key===media) refreshResolution()
    update()
  }
  const confirmation=confirmAction(message || (audit || args.prompt_only ?
    '本次只调用文字模型。目标模型用于核对生成条件，不会提交图片或视频。' :
    '本次将调用所选模型，可能产生费用。'),{
      title:audit?'审核提示词与参考图？':args.prompt_only?'准备提示词？':'开始 AI 生成？',
      confirmLabel:audit?'开始审核':batch?'确认提交':'开始生成',
  })
  update()
  try{
    return await confirmation && token ? {models:requestedModels(),...(token?{preview_token:token}:{}),...(args.segment_seconds?{segment_seconds:args.segment_seconds}:{}),
      ...(picker.querySelector('[data-prepare-prompts]')?.checked?{prepare_initial_prompts:true}:{})} : null
  }finally{
    ++serial
    detail.style.whiteSpace=''
    picker.onchange=null
    picker.replaceChildren()
    picker.hidden=true
    accept.disabled=false
  }
}

function userRequest(plan) {
  return Object.hasOwn(plan,'user_request') ? plan.user_request : plan.input?.task_request
}

function pinJobTarget(task,args) {
  if (args.resume_review) return args
  if(task==='video'&&!args.purpose)args={...args,purpose:active(3)?'formal':'trial'}
  if (task==='text_review' && args.media) return {...args,media:pinJobTarget(args.media.task,args.media)}
  if (task==='producer' && !args.brief_source) {
    const submitted=cur('brief'),draft=cur('brief_draft')
    const source=args.use_submitted_brief===false?draft??submitted:submitted??draft
    if(source) return {...args,brief_source:{kind:source.type==='brief_draft'?'draft':'submitted',ref:source.ref}}
  }
  if (args.board_ref || !(args.shot_id || ['layout_plan','prop_plan','crop'].includes(task))) return args
  const approved=['video','repaint','crop'].includes(task) && active(3)?.artifact_ref
  return {...args,board_ref:approved||cur('storyboard')?.ref}
}

function producerMatches(job,ref){
  return !!ref && job.plan.input?.sources?.[0]?.ref===ref
}

function videoDependencyNotice(asset) {
  const changes=project.video_changes?.[asset.ref]
  if(!changes?.length) return ''
  const labels={master_camera:'主镜机位',master_id:'同场主镜',master_framing:'主镜景别',master_pose:'主镜起幅',
    master_continuity:'主镜承接',previous_end:'上一镜落幅',next_start:'下一镜起幅',return_cuts:'回接依据',
    wardrobe:'服装',layout:'空间布局',approval:'剧本确认版本',shot:'镜头内容',frame:'首帧',media:'参考文件',
    cast:'人物参考顺序',props:'道具',prop_views:'道具时段',references:'场景参考',missing_shot:'镜头版本'}
  const reason=changes[0]==='joins'?'接镜依据已变化，请重新看片确认。':
    '仅供历史对照，以下内容已变化　'+changes.map(key=>labels[key]||key).join('、')
  return '<p class="muted">'+x(reason)+'</p>'
}

async function job(task, args = {}) {
  args=pinJobTarget(task,args)
  const originProject = project.id
  if(task==='video'&&!args.prompt_only&&args.purpose==='trial'&&!await confirmAction('当前分镜尚未确认，将按 '+args.board_ref+' 试做。选用前须核对正式分镜，可能产生视频费用。'))return false
  const prior=project.jobs[args.resume_review??args.retry_of]
  const flow=project.brief_dispatch
  const dispatch=args.resume_review&&flow?.step===task&&flow.jobs[task]===args.resume_review&&
    ['failed','awaiting_query'].includes(flow.status)
  const unknown=prior?.state==='awaiting_query'
  if(unknown&&prior.actions?.resolve){switchTab('jobs');flash('请先核对原请求和费用。',true);return false}
  const resumeModels=args.resume_review?recoveryModels(prior):''
  const confirmInPicker=unknown&&!args.resume_review&&['remote','dashscope'].includes(runtime.mode)&&remoteJobTasks.has(task)
  if(!confirmInPicker&&(unknown||dispatch||resumeModels)){
    const preview=args.resume_review&&resumeModels?
      await api(base()+'/jobs/preview','POST',{...args,task,auto_dispatch:!!dispatch}):null
    if(preview&&!preview.preview_token)throw new Error('未取得本次续跑预览，请刷新后重试。')
    const label=!args.refresh_review&&prior.auto_review?.recovery?.label
    const proceed=await confirmAction(unknown?'服务商可能已经收到上一次请求。请先核对调用记录，继续发送可能重复计费。':'继续处理会调用文字模型，可能产生费用。',{
      title:args.refresh_review?'按新规则复审原稿？':args.resume_review?(label?'继续'+label+'？':'仅重新审核原稿？'):'重新生成整稿？',
      detail:(preview?stageSummary(preview.stages)+'。':resumeModels?'沿用 '+resumeModels+'。':'')+(dispatch?(task==='director'?'继续安排制片和创意。':task==='producer'?'制片通过后会继续准备角色和创意。':'创意通过后自动派工结束。'):
        args.refresh_review?'保留原稿，重新进行文字审核和导演审读。必要时会自动返工。':
        args.resume_review?'保留已完成步骤，从中断处继续。':'将重新生成本步内容，请核对所选模型。')+
        (args.resume_review&&prior.prepare_initial_prompts?'分镜通过后也会批量准备人物和场景提示词。':''),
      confirmLabel:args.resume_review?'确认继续':'重新生成',
    })
    if(!proceed||originProject!==project?.id)return false
    args={...args,confirm_unknown:!!unknown,auto_dispatch:!!dispatch,...(preview?{preview_token:preview.preview_token}:{})}
  }
  if (task === 'reference' && !args.prompt_only) {
    const existing = latestJob('reference', j => !j.plan.prompt_only && j.plan.character_id === args.character_id)
    if (['queued','running'].includes(existing?.state)) throw new Error('这个人物的参考图正在生成，请等待结果。')
    if (existing?.state === 'awaiting_query') throw new Error('这个人物的上一项生成结果未知，请先在任务与用量核对原任务。')
  }
  if (!args.resume_review && ['remote','dashscope'].includes(runtime.mode) && remoteJobTasks.has(task) && !(task === 'translate' && args.language === 'zh-CN')) {
    const choice=await chooseJobModels(task,args,confirmInPicker?
      '上次请求结果未知，重试可能重复计费。请先核对用量和本次模型。'+(args.restart_step?'已完成的上游步骤不会重跑。':'将重新生成本步内容。'):'')
    if (!choice) return false
    args={...args,...choice,...(confirmInPicker?{confirm_unknown:true}:{})}
  }
  let request,disposition,reusedJob = false
  for (let attempt = 0; attempt < 3; attempt++) {
    if (project?.id !== originProject) throw new Error('项目已切换，请返回原项目提交')
    await refreshProject()
    if (project?.id !== originProject) throw new Error('项目已切换，请返回原项目提交')
    try {
      const written = await writeDetailed('jobs', { task, ...args })
      request = written.result
      disposition=written.disposition
      reusedJob = written.reused_job === true
      break
    }
    catch (error) {
      if (error.code !== 'version_conflict' || !error.message.includes('项目版本已更新') || attempt === 2) throw error
    }
  }
  if (project?.id !== originProject) return request
  if(['query','historical','reconcile','in_flight','replay','inspect'].includes(disposition)){
    if(['queued','running'].includes(request.state))watchBackgroundJob(request.id,task)
    flash(({historical:'已找到历史结果，当前版本或审核依据已变化。请在任务中回看或重新预览。',query:'原任务可以查询，请到任务与用量查看原单。',reconcile:'原请求待核，请到任务与用量核对。',in_flight:'已关联正在执行的任务。',replay:'已返回原操作记录。',inspect:'已有任务未完成，请检查任务记录。'})[disposition]+' 本次没有新增请求。')
    return request
  }
  if (reusedJob) reusedJobIds.add(request.id)
  if(args.resume_review&&['queued','running'].includes(request.state)){
    watchBackgroundJob(request.id,task)
    render()
    flash(reusedJob?'这项恢复任务已在处理中。':!args.refresh_review&&prior?.auto_review?.recovery?'正在从中断处继续，已完成的步骤会保留。':'正在重新审核原稿。')
    return request
  }
  if (task === 'reference' && !request.plan.prompt_only && ['queued','running'].includes(request.state)) {
    watchBackgroundJob(request.id, task)
    flash(reusedJob ? '已复用人物参考任务 '+request.id.slice(0,8)+'，没有重复提交模型请求。' : '人物参考图已提交，可继续为其他人物生成。')
    render()
    return request
  }
  if (['producer','creative','writer','storyboard'].includes(task) && ['queued','running'].includes(request.state)) {
    watchBackgroundJob(request.id, task)
    render()
    flash(reusedJob ? '已复用任务 '+request.id.slice(0,8)+'，没有重复提交模型请求。' : task === 'producer' ? '角色生成已提交，正在后台处理；可继续查看或恢复角色。' : task === 'writer' ? '剧情剧本生成已提交，正在后台处理。' : task === 'storyboard' ? '分镜转换已提交，正在后台处理。' : '创意生成已提交，正在后台处理。')
    return request
  }
  if (['layout_plan','prop_plan'].includes(task) && ['queued','running'].includes(request.state)) {
    watchBackgroundJob(request.id, task)
    render()
    flash(reusedJob ? '已复用任务 '+request.id.slice(0,8)+'，没有重复提交模型请求。' : (task === 'layout_plan' ? '空间布局' : '道具清单') + '正在后台分析，完成后会自动显示。')
    return request
  }
  if (['remote','dashscope'].includes(runtime.mode) && remoteJobTasks.has(task) &&
      (['queued','running'].includes(request.state) || (request.state === 'awaiting_query' && request.query_available))) {
    watchBackgroundJob(request.id, task)
    render()
    flash(reusedJob ? '已复用任务 '+request.id.slice(0,8)+'，没有重复提交模型请求。' : (request.plan.prompt_only ? '提示词准备任务' : (usageJobLabels[task] ?? '生成任务')) + '已提交后台处理，可继续生成其他素材或切换页面。')
    return request
  }
  let result
  for (let i = 0; i < 100; i++) {
    if (project?.id !== originProject) return request
    result = await api('/api/projects/' + encoded(originProject) + '/jobs/' + request.id)
    if (!['queued','running'].includes(result.state)) break
    await new Promise(resolve => setTimeout(resolve, 550))
  }
  if (project?.id !== originProject) return result
  await refreshProject()
  if (reusedJob) {
    render()
    flash('已复用任务 '+request.id.slice(0,8)+'，没有重复提交模型请求。', false)
  }
  if (result.state === 'failed') {
    render()
    throw new Error(result.error.message + (result.error.field ? ' · ' + result.error.field : ''))
  }
  if (result.state !== 'succeeded') {
    tab = 'jobs'
    flash('任务状态 · ' + states[result.state])
  } else if (runtime.mode === 'mock' && mockVisualTasks.has(task)) {
    flash('已生成模拟占位图，仅用于流程检查；请勿作为真实素材采用。')
  } else if (result.result?.asset_ref && task === 'layout_render') {
    await autoAdoptGeneratedAsset(result)
    render()
  }
  return result
}
function watchBackgroundJob(jobId, task) {
  if (watchedJobs.has(jobId)) return
  watchedJobs.add(jobId)
  const watchedProjectId = project.id
  ;(async () => {
    try {
      for (let attempt = 0; attempt < 180; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 2000))
        if (!session || project?.id !== watchedProjectId) return
        let result
        try {
          result = await api('/api/projects/' + watchedProjectId + '/jobs/' + encoded(jobId))
        } catch {
          continue
        }
        if (['queued', 'running'].includes(result.state)) continue
        if (result.state === 'awaiting_query' && result.query_available) {
          try {
            result = await api('/api/projects/' + watchedProjectId + '/jobs/' + encoded(jobId) + '/query', 'POST', {})
          } catch {
            continue
          }
          if (['queued', 'running', 'awaiting_query'].includes(result.state)) continue
        }
        if (!session || project?.id !== watchedProjectId) return
        await refreshProject()
        let adopted = false
        if (result.state === 'succeeded' && result.plan.prompt_only) {
          openedPromptEditors.add(promptPlanId(task,{
            shot_id:result.plan.shot_id,
            character_id:result.plan.character_id,
            language:result.plan.language,
            view_role:result.plan.input?.scene_view_role,
            prop_id:result.plan.input?.prop_id,
          }))
          render()
          flash((promptTaskLabels[task] ?? '素材') + '提示词已准备，正在展开提示词编辑器。')
          return
        }
        if (result.state === 'succeeded') {
          try { adopted = await autoAdoptGeneratedAsset(result) }
          catch { adopted = false }
        }
        render()
        if (result.state === 'succeeded') {
          flash(task === 'text_review' ? '文字审核已完成，请查看审核意见。' : task === 'prop_plan' ? '道具清单已生成，请检查需要单独制作的道具。' :
            (usageJobLabels[task] ?? '素材') + '已生成' + (adopted ? '并自动采用。' : '，请检查最新候选。'))
        } else {
          flash(result.auto_review?.recovery ? result.auto_review.recovery.label+'中断，已保留进度。可在项目中继续。' :
            (usageJobLabels[task] ?? '素材') + '任务状态 · ' + states[result.state], true)
        }
        return
      }
      if (session && project?.id === watchedProjectId) {
        flash((usageJobLabels[task] ?? '素材') + '仍在后台处理；可继续操作，稍后刷新项目查看结果。')
      }
    } finally {
      watchedJobs.delete(jobId)
    }
  })()
}
async function autoAdoptGeneratedAsset(job) {
  const ref = job.result?.asset_ref
  if (!ref || !['reference','location_reference','prop_reference','keyframe','repaint','layout_render','location_view'].includes(job.plan.task)) return false
  await refreshProject()
  const board = cur('storyboard')
  if (!board) return false
  if (job.plan.task === 'reference') {
    await write('characters/' + encoded(job.plan.character_id) + '/reference', { board_ref:board.ref, ref })
    return true
  }
  if (job.plan.task === 'location_reference') {
    const shotIds = job.plan.input?.scene_context?.shot_ids
    const members = Array.isArray(shotIds) && shotIds.length
      ? board.data.shots.filter(shot => shotIds.includes(shot.shot_id))
      : board.data.shots.filter(shot => sceneGroupForShot(shot) === sceneGroupForShot(board.data.shots.find(item => item.shot_id === job.plan.shot_id)))
    const production = { ...board.data.production }
    for (const shot of members) production[shot.shot_id] = { ...(production[shot.shot_id] ?? {}), location:ref }
    await save('storyboard', { ...board.data, production })
    return members.length > 0
  }
  if (job.plan.task === 'prop_reference') {
    return false
  }
  if (job.plan.task === 'blocking_plan') {
    return false
  }
  if (job.plan.task === 'layout_render') {
    const members = board.data.shots.filter(shot => sceneGroupForShot(shot) === job.plan.scene_group_id)
    const production = { ...board.data.production }
    for (const shot of members) production[shot.shot_id] = { ...(production[shot.shot_id] ?? {}), layout:ref }
    await save('storyboard', { ...board.data, production })
    return members.length > 0
  }
  if (job.plan.task === 'location_view') {
    if (job.plan.input?.scene_view_role !== 'overhead') return false
    const shotIds = job.plan.input?.scene_context?.shot_ids
    const members = Array.isArray(shotIds) && shotIds.length
      ? board.data.shots.filter(shot => shotIds.includes(shot.shot_id))
      : board.data.shots.filter(shot => sceneGroupForShot(shot) === sceneGroupForShot(board.data.shots.find(item => item.shot_id === job.plan.shot_id)))
    const production = { ...board.data.production }
    for (const shot of members) production[shot.shot_id] = { ...(production[shot.shot_id] ?? {}), top:ref }
    await save('storyboard', { ...board.data, production })
    return members.length > 0
  }
  if (['keyframe','repaint'].includes(job.plan.task) && board.data.keyframes?.[job.plan.shot_id] === ref) return true
  await save('storyboard', { ...board.data, keyframes:{ ...board.data.keyframes, [job.plan.shot_id]:ref } })
  return true
}
const decision = (step, item, outcome, args = {}) => write('checkpoints/' + step + '/decide', { ref: item.ref, upstream: item.upstream, decision: outcome, ...args })
const submit = item => write('artifacts/' + encoded(item.ref) + '/submit')
function approve(step, item, args = {}, title = '通过' + checkpointName(step)) {
  return button(title, async () => { await decision(step, item, 'approve', args); flash('已确认 ' + item.ref) }, 'primary')
}
function returnBox(step, item) {
  return form('return-' + item.ref, label('退回意见', area('note', '')) +
    button('退回修改', el => decision(step, item, 'return', { note: getForm(el).get('note') }), 'small'))
}
const goalLabels = { series_promotion:'短剧宣推', original_validation:'原创验证' }
const personName = (id, characters = cur('characters')?.data ?? []) => characters.find(person => person.character_id === id)?.name ?? id
const versionField = (name, value, separator = '、') => value == null || value === '' || (Array.isArray(value) && !value.length) ? '' :
  '<div class="concept-field"><b>' + x(name) + '</b><p class="text">' + x(Array.isArray(value) ? value.join(separator) : value) + '</p></div>'
const versionSummary = entries => {
  const shown = entries.filter(([, value]) => value != null && value !== '' && !(Array.isArray(value) && !value.length))
  if (!shown.length) return ''
  return '<div class="producer-summary">' + shown.map(([name, value]) => '<div><span>' + x(name) + '</span><b>' + x(Array.isArray(value) ? value.join('、') : value) + '</b></div>').join('') + '</div>'
}
const audioSources = {live:'现场对白',playback:'录音回放',voiceover:'旁白或内心',offscreen:'画外现场'}
const voiceLabel = line => audioSources[line.audio_source] ? audioSources[line.audio_source] + ' · ' : ''
const versionBeats = (beats = [], characters = []) => beats.length ? '<div class="list">' + beats.map(beat => '<div class="list-item"><b>' + x(beat.beat_id + ' · ' + beat.scene + (beat.budget_ms ? ' · 约 ' + beat.budget_ms/1000 + ' 秒' : '')) + '</b><p>' + x(beat.action) + '</p>' +
        promoNotes('段落作用与转场',beat.audience_arc,{dramatic_function:'作用',audience_question:'观众疑问',emotional_shift:'情绪变化',transition_intent:'转场意图'})+
        (beat.sound!=null ? '<p>声音　'+x(beat.sound)+'</p><p>观众得知　'+x(beat.reveal)+'</p><small>依据　'+x(beat.source_event)+'</small>' : '') +
  (beat.dialogue ?? []).map(line => '<p class="muted">' + x(voiceLabel(line) + personName(line.speaker_id, characters) + ' · ' + line.text) + '</p>').join('') + '</div>').join('') + '</div>' : ''
const versionShots = (shots = [], total) => shots.length ? (total ? '<p class="muted">' + x(shots.length + ' 个镜头 · ' + total / 1000 + ' 秒') + '</p>' : '') +
  '<div class="storyboard-script-shots">' + shots.map(shot => '<div><b>' + x(shot.shot_id) + '</b><span>' + x(shot.framing + ' · ' + shot.duration_ms / 1000 + ' 秒') + '</span><small>' + x(shot.action) + '</small></div>').join('') + '</div>' : ''
function versionContent(item, { omit = [] } = {}) {
  const data = item.data ?? {}
  if (item.type === 'brief') return versionSummary([
    ['制作目标', goalLabels[data.goal] ?? data.goal],
    ['人物结构', storyThemes[data.theme] ?? data.theme],
    ['目标受众', data.audience],
    ['期望交付时间', data.due],
    ['目标时长', data.target_duration_ms ? (data.target_duration_ms / 1000) + ' 秒' : null],
    ['画面比例', data.aspect_ratio],
    ['目标语种', (data.target_languages ?? []).map(code => langs[code] ?? code)],
    ['镜头上限', data.max_shot_count ? data.max_shot_count + ' 镜' : null],
  ]) + (omit.includes('raw')?'':versionField('故事内容', data.raw||data.source_script||data.premise)) + versionField('特殊要求',data.requirements) + versionField('开场钩子', data.hook) + versionField('结尾限制', data.ending_constraint) +
    versionField('必须保留', data.must_keep, '；')
  if (item.type === 'concept') return (data.concepts ?? []).map(concept => '<div class="list-item"><div class="spread"><h3>' + x(concept.title) + '</h3><small>' + x(concept.concept_key) + '</small></div>' +
    versionField('开场', concept.hook) + versionField('冲突', concept.conflict) + versionField('转折', concept.turn) + versionField('结尾', concept.ending) +
    ((concept.character_goals ?? []).length ? '<div class="concept-field"><b>人物目标</b>' + concept.character_goals.map(goal => '<p class="text">' + x(personName(goal.character_id) + '：' + goal.goal) + '</p>').join('') + '</div>' : '') +
    versionField('新增情节设定', concept.new_elements, '；') + '</div>').join('')
  if (item.type === 'script') return (data.title ? '<h3>' + x(data.title) + '</h3>' : '') + (data.logline ? '<p class="text">' + x(data.logline) + '</p>' : '') +
    versionField('开场钩子', data.hook) + versionField('核心冲突', data.conflict) + versionField('转折', data.turn) + versionField('结尾', data.ending) +
    versionField('人物', (data.characters ?? []).map(person => person.name)) + versionBeats(data.beats, data.characters ?? [])
  if (item.type === 'storyboard') return versionShots(data.shots, data.total_duration_ms)
  if (item.type === 'cut') return (data.cut ?? []).length ? '<p class="muted">' + x(data.cut.length + ' 镜 · ' + data.duration_ms / 1000 + ' 秒') + '</p>' +
    data.cut.map(part => '<div class="list-item"><div class="spread"><b>' + x(part.shot_id) + '</b><small>' + x(part.video_ref) + '</small></div>' +
      '<p class="muted">' + x((part.start_ms / 1000) + '–' + ((part.start_ms + part.duration_ms) / 1000) + ' 秒') + '</p>' +
      (part.dialogue ?? []).map(line => '<p class="text">' + x(personName(line.speaker_id) + '：' + line.text) + '</p>').join('') + '</div>').join('') : ''
  if (item.type === 'language') return (data.lines ?? []).map(line => '<div class="list-item"><div class="spread"><b>' + x(line.shot_id + ' / ' + line.line_id) + '</b><small>' + x(personName(line.speaker_id)) + '</small></div>' +
    '<p class="text">' + x(line.target_text) + '</p>' + (line.audio_ref ? '<p class="muted">配音 ' + x(line.audio_ref) + '</p>' : '') +
    (line.subtitle_start_ms != null ? '<p class="muted">字幕 ' + x((line.subtitle_start_ms / 1000) + '–' + (line.subtitle_end_ms / 1000) + ' 秒') + '</p>' : '') + '</div>').join('')
  return ''
}
function storyboardVersionSummary(item) {
  const match = item.ref.match(/^storyboard@v(\d+)$/)
  if (!match) return ''
  const number = Number(match[1])
  const previous = project.artifacts['storyboard@v'+(number-1)]
  if (!previous) return number === 1 ? '初版分镜' : '变更记录缺失'
  if (previous.upstream !== item.upstream) return '切换剧本依据'

  const before = previous.data, after = item.data
  const differs = (a,b) => JSON.stringify(a) !== JSON.stringify(b)
  const changedKeys = (a = {},b = {}) => [...new Set([...Object.keys(a),...Object.keys(b)])]
    .filter(key=>differs(a[key],b[key]))
  const oldShots = Object.fromEntries((before.shots ?? []).map(({order,...shot})=>[shot.shot_id,shot]))
  const newShots = Object.fromEntries((after.shots ?? []).map(({order,...shot})=>[shot.shot_id,shot]))
  const changes = []
  const describe = (ids,label) => {
    if (ids.length) changes.push((ids.length <= 2 ? ids.join('、') : ids.length+' 镜') + ' '+label)
  }
  describe(Object.keys(newShots).filter(id=>!oldShots[id]),'新增镜头')
  describe(Object.keys(oldShots).filter(id=>!newShots[id]),'移除镜头')
  describe(changedKeys(oldShots,newShots).filter(id=>oldShots[id] && newShots[id]),'调整分镜内容')
  if (differs(Object.keys(oldShots).filter(id=>newShots[id]),Object.keys(newShots).filter(id=>oldShots[id]))) changes.push('调整镜头顺序')
  describe(changedKeys(before.keyframes,after.keyframes),'更新关键帧')
  const productionChanges = changedKeys(before.production,after.production)
  const bindingChanged = (id,key) => differs(before.production?.[id]?.[key],after.production?.[id]?.[key])
  describe(productionChanges.filter(id=>bindingChanged(id,'location')),'更新场景参考')
  describe(productionChanges.filter(id=>bindingChanged(id,'prop') || bindingChanged(id,'props')),'更新道具参考')
  describe(productionChanges.filter(id=>bindingChanged(id,'layout')),'更新空间布局')
  describe(productionChanges.filter(id=>bindingChanged(id,'wardrobe')),'更新服装')
  if (changedKeys(before.references,after.references).length) changes.push('更新人物参考')
  if (!changes.length && productionChanges.length) describe(productionChanges,'更新制作设置')
  if (!changes.length && differs(before.join_checks,after.join_checks)) changes.push('更新接镜设置')
  return changes.length ? changes.slice(0,2).join('、') + (changes.length > 2 ? '等' : '') : '未识别到主要变更'
}
function artifactVersionOption(item, fallback = item.ref) {
  const summary = item.type === 'storyboard' && storyboardVersionSummary(item)
  if (!summary) return option(item.ref,fallback)
  const current = item.ref === cur('storyboard')?.ref
  const confirmed = item.ref === active(3)?.artifact_ref
  return option(item.ref, item.ref.replace('storyboard@','')+' · '+summary+
    (current ? ' · 当前版' : '')+(confirmed ? ' · 已确认' : ''))
}
function history(type, selectedLang, {readOnly = false} = {}) {
  const items = Object.values(project.artifacts).filter(item => item.type === type && (!selectedLang || item.language === selectedLang)).reverse()
  if (!items.length) return ''
  return '<details><summary>历史版本 · ' + items.length + '</summary>' +
    items.map(item => {
      const isCurrent = item.ref === cur(item.type, item.language)?.ref
      const summary = type === 'storyboard' ? storyboardVersionSummary(item) : ''
      return '<div class="list-item"><div class="spread"><b>' + x(item.ref) + (isCurrent ? ' · 当前版本' : '') + '</b>' + tag(item.status) + '</div>' +
      (summary ? '<p class="muted">'+x(summary)+'</p>' : '') + note(item) +
      '<small>' + x(actorName(item.author)) + ' · ' + x(new Date(item.at).toLocaleString('zh-CN')) + '</small>' + versionContent(item) +
      show(item.data, '查看完整数据') +
      (!readOnly && is('director') && types.includes(item.type) && !isCurrent ?
        row(button('恢复为新草稿',async()=>{
          if (!await confirmAction('恢复这个历史版本会重开受影响的下游确认，但不会覆盖历史文件或成片。继续吗？')) return false
          const restored=await write('artifacts/'+encoded(item.ref)+'/restore',{})
          flash('已从 '+item.ref+' 恢复为 '+restored.ref)
        },'small ghost')) : '') + '</div>'
    }).join('') + '</details>'
}
function enter(id, next = 'brief') {
  view = 'project'
  tab = next
  storySection = null
  selectedShotId = null
  shotSection = 'script'
  modelEditing = false
  teamEditRole = null
  if (desktopWorkspace.matches) usageScope = 'current'
  focus = ''
  completedEdit = false
  briefEditing = false
  taskPreview = null
  return api('/api/projects/' + id).then(async value => {
    project = value
    language = 'zh-CN'
    await Promise.all([refreshModelConfig(), refreshDrafts()])
    window.history.replaceState({}, '', '#project/' + project.id + '/' + tab)
  })
}
function switchTab(next) {
  if (next === 'assets' && tab !== 'assets') assetTab = 'characters'
  if (next !== tab) {
    storySection = null
    modelEditing = false
    teamEditRole = null
    briefEditing = false
    if (next === 'jobs' && desktopWorkspace.matches) usageScope = 'current'
  }
  tab = next
  focus = ''
  window.history.replaceState({}, '', '#project/' + project.id + '/' + tab)
}
const brand = () => '<span class="brand"><span class="brand-name">InReel</span><span class="brand-divider"></span><span class="brand-product">短片制作台</span></span>'
let rememberLoginAvailable = false
let demoAccounts = []
const demoHints = {op_lin:'lin-demo',dir_zhou:'zhou-demo',owner_chen:'chen-demo'}
function loginPage() {
  return '<header class="site-header">' + brand() + '</header><main class="login">' +
    '<section class="login-hero"><div><h1>短片制作台</h1><p>从创作需求到多语成片交付</p></div></section>' +
    card('<h2>登录工作台</h2><p class="subhead">使用团队账号进入项目。</p>' + form('login',
      label('账号', '<input name="account" list="known-accounts" autocomplete="username" placeholder="输入团队账号"><datalist id="known-accounts">' + demoAccounts.map(user => option(user,user)).join('') + '</datalist>') +
      label('密码', '<input name="password" type="password" autocomplete="current-password">') +
      (rememberLoginAvailable ? '<label><input type="checkbox" name="remember" checked> 记住登录</label>' : '') + row(button('登录', async el => {
        const data = getForm(el)
        session = await api('/api/login', 'POST', Object.fromEntries(data))
        await refreshLists()
        const route = location.hash.slice(1).split('/')
        if (route[0] === 'project' && projects.some(p => p.id === route[1])) await enter(route[1], allTabs.includes(route[2]) ? route[2] : 'brief')
      }, 'primary'))) + (demoAccounts.length ? '<p class="label">本机演示账号与密码<br>' + demoAccounts.map(user => user + ' / ' + demoHints[user]).join('<br>') + '</p>' : '<p class="label">请使用团队账号。首次使用可在下方创建运营账号。</p>') +
      '<details class="team-register"><summary>创建新的团队运营账号</summary>' + form('register',
        label('团队运营账号', input('account', '', 'text')) +
        label('显示名称', input('name', '', 'text')) +
        label('初始密码（至少 8 位）', input('password', '', 'password')) +
        row(button('创建团队并登录', async el => {
          session = await api('/api/register', 'POST', Object.fromEntries(getForm(el)))
          await refreshLists()
          render()
        }, 'primary'))) + '</details>', 'login-panel') + '</main>'
}
function roleGuide() {
  const roles = [
    ['运营', '提交需求，确认创意和剧本，验收与下载成片。'],
    ['编导', '编排分镜，制作素材和画面，检查接镜、音轨与字幕。'],
    ['负责人', '查看进度、版本、成果和用量，向编导反馈。'],
  ]
  return '<details class="role-guide-card" data-disclosure="roles"><summary>岗位与确认职责</summary><div class="role-guide">' +
    roles.map(([name,work]) => '<article><h3>' + x(name) + '</h3><p>' + x(work) + '</p></article>').join('') + '</div></details>'
}
function projectsPage() {
  const list = projects.map(item => {
    const state = item.task_state ?? { stage:'制作中', action:'打开项目查看详情', actor:null, my_turn:false,
      progress:{ confirmed:0, total:4 + (item.languages?.length ?? 0) * 2 } }
    return card('<div class="project-card-top"><span class="project-card-stage-label">' + x(state.stage) + '</span><div class="project-card-tags">' +
      (state.my_turn ? '<span class="tag pending_review">待我处理</span>' : '') +
      '<span class="tag">' + x(state.progress.confirmed + ' / ' + state.progress.total + ' 节点确认') + '</span></div></div><h2>' + x(item.title) + '</h2>' +
      '<p class="project-card-stage">' + x(state.action) + '</p>' +
      '<p class="label">' + (item.number > 1 ? '第 ' + x(item.number) + ' 集 · ' : '') +
      x(item.languages.map(lang => langs[lang]).join(' · ') || '待定语种') + '</p>' +
      '<div class="project-card-bottom">' + button(state.my_turn ? '去处理' : '打开项目', () => enter(item.id, state.tab ?? 'brief'), state.my_turn ? 'small primary' : 'small') + '</div>', 'project-card' + (state.my_turn ? ' needs-me' : ''))
  }).join('')
  const customOperator = session.role !== 'inspector' && !Object.values(actors).includes(session.account)
  const teamFields = '<details class="team-fields"' + (customOperator ? ' open' : '') + '><summary>团队成员账号</summary>' +
    '<p class="muted">新账号填写姓名和至少 8 位初始密码；已有成员只填账号，密码留空。</p><div class="grid">' +
    label('编导账号',input('director_account','','text')) + label('编导姓名',input('director_name','','text')) + label('编导初始密码',input('director_password','','password')) + '</div><div class="grid">' +
    label('负责人账号',input('owner_account','','text')) + label('负责人姓名',input('owner_name','','text')) + label('负责人初始密码',input('owner_password','','password')) + '</div></details>'
  const memberData = data => {
    const value = role => {
      const account = String(data.get(role + '_account') ?? '').trim()
      if (!account) return null
      return { account, name:String(data.get(role + '_name') ?? '').trim(), password:String(data.get(role + '_password') ?? '') }
    }
    return { director:value('director') ?? undefined, owner:value('owner') ?? undefined }
  }
  const newProject = is('operations') ? card('<h2>新建项目</h2>' + form('new', label('项目名称', input('title')) + teamFields + row(
    button('创建项目', async el => {
      const data = getForm(el)
      const p = await api('/api/projects', 'POST', { title:data.get('title'), members:memberData(data) })
      await refreshLists(); await enter(p.id)
    }, 'primary') + button('创建《末班车之后》案例', async el => {
      const data = getForm(el)
      const sample = await api('/api/sample')
      const p = await api('/api/projects', 'POST', { title:sample.title, members:memberData(data) })
      await enter(p.id)
      await write('brief', { data: sample.brief })
      await refreshLists()
    })))) : ''
  const needsAttention = projects.filter(item => item.task_state?.my_turn).length
  const createLink = is('operations') && projects.length ? button('新建项目', () => {
    const field = document.querySelector('#new [name="title"]')
    field?.scrollIntoView({ block:'center' })
    field?.focus({ preventScroll:true })
    return false
  }, 'primary') : ''
  return '<div class="heading page-heading projects-heading"><div><h1>项目空间</h1>' + (createLink ? row(createLink) : '') + '</div>' +
    '<dl class="project-overview"><div><dt>全部项目</dt><dd>' + projects.length + '</dd></div><div><dt>待我处理</dt><dd>' + needsAttention + '</dd></div></dl></div>' +
    (list ? '<div class="grid project-grid">' + list + '</div>' : card('<p class="muted">暂无分配给当前账号的项目。</p>')) + newProject + roleGuide()
}
function inboxPage() {
  const destination = { brief:'brief', concept:'story', script:'story', storyboard:'shots', cut:'shots', language:'language', delivery:'delivery' }
  const actionLabel = { brief_submitted:'准备创意', review:'去处理', returned:'查看退回原因', approved:'查看结果', select_languages:'选择语种', owner_feedback:'查看反馈', operations_feedback:'查看反馈' }
  const itemCard = item => {
    const needsAction = !item.closed_at && !['approved'].includes(item.kind)
    return '<div class="list-item notice-card ' + (!item.read_at ? 'notice-unread' : '') + '"><div class="spread"><div><b>' +
      x(notifications[item.kind]) + '</b><p class="notice-project">' + x(item.title + (item.language ? ' · ' + langs[item.language] : '')) + '</p></div>' +
      tag(item.closed_at ? '已处理' : needsAction ? '待处理' : item.read_at ? '已读' : '未读') + '</div>' +
      (item.note ? '<p class="text notice-reason">' + x(item.note) + '</p>' : '') +
      '<div class="notice-foot"><small>' + x(actorName(item.from) + ' · ' + new Date(item.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})) + (item.ref ? ' · ' + x(item.ref) : '') + '</small>' +
      button(item.closed_at ? '查看结果' : actionLabel[item.kind] ?? '打开', async () => {
        await enter(item.project_id)
        if (!item.read_at) await write('notifications/' + item.id + '/read')
        const asset = project.assets[item.ref]
        switchTab(asset?.kind === 'image' ? 'assets' : destination[project.artifacts[item.ref]?.type] ?? 'brief')
        if (asset?.kind === 'image') assetTab = materialAssetTab(asset)
        focus = item.ref ?? ''
        if (item.language) language = item.language
        requestAnimationFrame(()=>document.getElementById(focus ? 'notification-target' : 'workspace-panel')?.scrollIntoView({block:'start'}))
        await refreshLists()
      }, needsAction ? 'small primary' : 'small') + '</div></div>'
  }
  const actionable = inbox.filter(item => !item.closed_at && !['approved'].includes(item.kind))
  const updates = inbox.filter(item => !item.closed_at && item.kind === 'approved')
  const history = inbox.filter(item => item.closed_at)
  const section = (title, items, noteText='') => items.length ? '<section class="notice-group"><div class="section-heading"><h2>' + title + '</h2><span class="workflow-count">' + items.length + '</span></div>' + (noteText ? '<p class="muted">' + x(noteText) + '</p>' : '') + '<div class="list">' + items.map(itemCard).join('') + '</div></section>' : ''
  const body = section('待我处理',actionable,'这些消息会打开对应项目版本，并标为已读。') + section('需要关注',updates) + section('历史记录',history)
  return '<div class="heading page-heading"><h1>站内通知</h1></div>' + (body || card('<p class="muted">暂无通知。</p>'))
}
function briefPage() {
  const brief = project.brief
  const item = cur('brief')
  const editing = is('operations') && (!item || briefEditing)

  const selectedFacts = item && project.producer_candidates?.find(c=>c.id===project.producer_choice?.facts)
  const producer=selectedFacts?.data
  const providedFacts = producer?.facts?.filter((item,i) => item?.origin !== 'proposed'&&selectedFacts.evidence?.[i]?.reason==='verified') ?? []
  const proposedFacts = producer?.facts?.filter(item => item?.origin === 'proposed') ?? []
  const readableFact = item => typeof item === 'string' ? item : item?.text ?? item?.fact ?? item?.statement ?? item?.value ?? JSON.stringify(item)
  const targetLanguages = item
    ? (JSON.stringify(brief.target_languages)===JSON.stringify(item.data.target_languages)?project.languages:brief.target_languages??project.languages)
    : brief.target_languages ?? (project.languages.length ? project.languages : ['zh-CN'])
  const scripts=Object.values(project.assets).filter(a=>a.kind==='script')
  const draftData = el => {
    const f=getForm(el)
    const limit=f.get('max_shot_count')
    return {...brief, raw:f.get('raw'), source_ref:f.get('source') || null,
      source_script:brief.source_ref ? null : brief.source_script,
      goal:f.get('goal'), theme:f.get('theme'), target_duration_ms:Number(f.get('duration'))*1000,
      target_languages:f.getAll('language'), due:f.get('due'), audience:f.get('audience'),
      requirements:f.get('requirements'), max_shot_count:limit?Number(limit):null,
      ending_constraint:f.get('ending_constraint')??brief.ending_constraint,
      must_keep:f.has('must_keep')?String(f.get('must_keep')).split(/\r?\n/).map(t=>t.trim()).filter(Boolean):brief.must_keep}
  }
  const submitBrief=async (el,only=false)=>{
    const data=draftData(el)
    if(!data.raw.trim()&&!data.source_ref&&!data.source_script)throw new Error('写下一个想法，或上传剧本后开始创作。')
    if(!data.target_languages.length)throw new Error('请至少选择一种交付语种。')
    if(!el.form.reportValidity())return false
    if(item){
      const add=data.target_languages.filter(l=>!project.languages.includes(l))
      const remove=project.languages.filter(l=>!data.target_languages.includes(l))
      const changes=[add.length?'新增 '+add.map(l=>langs[l]).join('、'):'',remove.length?'移出 '+remove.map(l=>langs[l]).join('、'):''].filter(Boolean)
      if(changes.length&&!await confirmAction('确认调整本版交付语种？',{detail:changes.join('。')+'。中文母版仍用于制作。历史文件按原授权处理。'}))return false
    }
    if(only===true){
      await write('brief/submit',{data,replace_delivery_scope:true,auto_dispatch:false,submit_only:true})
      clearFormDraft(el.form)
      briefEditing=false
      switchTab('story')
      return flash('已提交。可手工准备角色或稍后派工。')
    }
    const choice=await chooseJobModels('dispatch',{data,dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty'},'将按固定顺序准备角色和创意，调用制片、审核和创意文字模型，可能产生费用。不会生成图片或视频。',true)
    if(!choice)return false
    await write('brief/submit',{data,replace_delivery_scope:true,auto_dispatch:true,offer_concepts:true,dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty',...choice})
    clearFormDraft(el.form)
    briefEditing=false
    switchTab('story')
    flash('需求已提交，可在此查看创作进度。')
  }
  const legacy=(brief.must_keep?.length?label('必须保留的原作事实',area('must_keep',brief.must_keep.join('\n'))):'')+
    (brief.ending_constraint?label('剧透边界',area('ending_constraint',brief.ending_constraint)):'')
  const editable=form('brief-editor',
    '<div class="brief-compose"><textarea name="raw" aria-label="创作想法或剧本" rows="6" placeholder="写下一个故事想法，或粘贴已有剧本。&#10;&#10;比如，十七年没见的母亲来改一件旧大衣，女儿开价一万七。">'+x(brief.raw||'')+'</textarea>'+
    '<div class="brief-files">'+button('＋ 上传剧本',el=>{el.form.elements.document.click();return false},'small ghost',false,'title="支持 TXT、MD、DOCX、DOC"')+
    '<input hidden type="file" name="document" accept=".txt,.md,.markdown,.docx,.doc">'+
    '<select name="source" aria-label="已上传的剧本"'+(scripts.length?'':' hidden')+'>'+option('','不使用附件',!brief.source_ref)+scripts.map(a=>option(a.ref,a.filename,a.ref===brief.source_ref)).join('')+'</select>'+
    '<small role="status" data-upload-note>TXT、MD、DOCX、DOC</small></div></div>'+
    '<details class="brief-preview" hidden><summary>查看剧本原文</summary><div class="text" data-brief-script-preview></div></details>'+
    '<div class="brief-options">'+label('用途',select('goal',[option('series_promotion','短剧宣推',brief.goal!=='original_validation'),option('original_validation','原创验证',brief.goal==='original_validation')]))+
    label('时长','<input type="number" name="duration" min="1" max="180" required list="brief-times" value="'+x((brief.target_duration_ms??(brief.goal==='original_validation'?36000:90000))/1000)+'"> 秒')+
    '<datalist id="brief-times">'+[30,45,60,90,120,180].map(t=>'<option value="'+t+'"></option>').join('')+'</datalist>'+
    '<details class="brief-langs"><summary>交付语种　<b></b></summary><div>'+languageOptions(targetLanguages)+'<small>先制作中文母版，验收后制作其他语种。</small></div></details></div>'+
    '<details class="brief-extra"><summary>更多创作要求 <small>选填</small><span data-brief-extras></span></summary>'+
    '<div class="grid">'+label('人物结构',select('theme',Object.entries(storyThemes).map(([code,name])=>option(code,name,(brief.theme||'AUTO')===code))))+
    label('目标受众','<input name="audience" placeholder="由 AI 分析" value="'+x(brief.audience||'')+'">')+
    label('镜头数上限','<input name="max_shot_count" type="number" min="1" placeholder="自动拆镜" value="'+x(brief.max_shot_count??'')+'">')+'</div>'+
    label('特殊要求','<textarea name="requirements" rows="3" placeholder="哪些情节必须保留？哪些秘密不能揭晓？也可以写下风格或人物要求。">'+x(brief.requirements||'')+'</textarea>')+legacy+
    '<details><summary>项目管理</summary>'+label('期望交付时间',input('due',brief.due,'date'))+'</details></details>'+
    '<div class="brief-submit"><small>AI 将整理人物和剧情，审核后生成创意方向。文字模型可能计费，不生成图片或视频。</small>'+
    row(button('保存草稿',async el=>{if(!el.form.reportValidity())return false;await write('brief',{data:draftData(el)});flash('草稿已保存')},'ghost')+
      button('只提交需求',el=>submitBrief(el,true),'small')+
      button(item?'提交新版并重新创作':'开始创作',submitBrief,'primary'))+'</div>')
  const extraLanguages = Object.entries(langs).filter(([code])=>!project.languages.includes(code))
  const appendLanguages = item && !editing && is('operations') && extraLanguages.length ? '<details><summary>追加交付语种</summary>' +
    form('append-languages','<div class="row">'+extraLanguages.map(([code,name])=>'<label class="label-inline"><input type="checkbox" name="language" value="'+x(code)+'"> '+x(name)+'</label>').join('')+'</div>'+
      button('追加所选语种',el=>write('languages',{languages:getForm(el).getAll('language')}),'small primary')) + '</details>' : ''
  const episode = project.episode
  const previous = episode ? '<p class="muted">' + x('接续《' + episode.previous_title + '》 · ' + episode.board_ref) + '</p>' +
    episodeImports(episode) + (episode.ending ? '<p class="text">' + x('上集结尾：' + episode.ending) + '</p>' : '') : ''
  const producerCard = producer?.normalized_brief ? card('<h2>制片整理</h2><p class="muted">以下为本版需求的整理结果，AI 建议仅供创作参考。</p>' +
    promoNotes('宣推卖点与原作依据',producer.promotion_analysis,{core_promise:'核心卖点',difference:'独特之处',audience:'目标观众',emotional_path:'情绪变化',watch_reason:'追看理由',withhold:'保留悬念'},
      (producer.promotion_analysis?.highlights??[]).map(h=>'<p>「'+x(h.quote)+'」　'+x(h.purpose)+'</p>').join(''))+
    '<div class="producer-summary">' + Object.entries({
      goal:'制作目标', theme:'人物结构', premise:'故事前提', audience:'目标受众', hook:'开场钩子',
      ending_constraint:'结尾限制', target_duration_ms:'目标时长', target_languages:'目标语种',
    }).filter(([key]) => producer.normalized_brief[key] != null).map(([key,name]) => {
      const value = producer.normalized_brief[key]
      const display = key==='target_duration_ms'?value/1000+' 秒':key === 'theme' ? storyThemes[value] ?? value : Array.isArray(value) ? value.map(v=>langs[v]??v).join('、') : value
      return '<div><span>'+x(name)+'</span><b>'+x(display)+'</b></div>'
    }).join('') + '</div>' +
    (providedFacts.length ? '<h3>来自原文 · 事件表</h3>'+providedFacts.map(f=>'<details><summary>'+x(readableFact(f))+'</summary><p>'+x(f.source_quote || '暂无逐字摘录')+'</p></details>').join('') : '') +
    (proposedFacts.length ? '<p class="text"><b>AI 补充建议 · 待确认</b><br>'+x(proposedFacts.map(readableFact).join('；'))+'</p>' : '') +
    (producer.missing_fields?.length ? '<p class="text"><b>仍待补充</b><br>'+x(producer.missing_fields.map(readableFact).join('；'))+'</p>' : '') +
    (producer.proposed_characters?.length ? '<p class="text"><b>候选角色</b><br>'+x(producer.proposed_characters.map(person => person.name).join('、'))+'</p>' : '')) : ''
  return card(statusHeading(editing ? (item?'修改创作要求':'开始创作') : item?'已提交需求':'创作需求', editing?null:item) + (editing?'':version(item)) + (!item && cur('brief_draft') ? '<p class="muted">草稿已保存，尚未提交给编导。</p>' : '') + previous +
    (item && editing ? '<p class="job-notice">保存草稿只保存修改。提交新版后，创意、剧本、分镜、画面及受影响的语言和成片需要重新确认。</p>' : '') +
    (editing ? editable : item ? '<p class="text">'+x(item.data.raw || item.data.source_script)+'</p>'+(item.data.raw&&item.data.source_script?'<details><summary>剧本原文</summary><p class="text">'+x(item.data.source_script)+'</p></details>':'')+
      versionContent({...item,data:{...item.data,target_languages:project.languages}},{omit:['raw']}) : '<p class="muted">等待运营提交需求。</p>') + appendLanguages +
    (is('operations') && item && !editing ? row(button('修改已提交需求',async () => {
      if (!await confirmStageChange('提交新版需求','创意、剧本、分镜、画面、语言素材和成片确认')) return false
      briefEditing = true
    },'small')) : item && editing ? row(button('收起需求编辑',()=>{briefEditing=false},'small ghost')) : '') + history('brief')) +
    (!editing && producerCard ? '<details><summary>查看 AI 需求整理建议</summary>'+producerCard+'</details>' : '')
}
function latestJob(task, predicate = () => true) {
  return Object.values(project.jobs).reverse().find(j => j.plan.task === task && predicate(j))
}
function promoNotes(title,data,fields,more=''){
  if(!data)return ''
  return '<details><summary>'+x(title)+'</summary>'+Object.entries(fields).map(([key,label])=>
    '<p><b>'+x(label)+'</b>　'+x(data[key])+'</p>').join('')+more+'</details>'
}
function directorChangedFields(round) {
  const fields={order:'顺序',action:'动作',sound:'声音',dialogue:'对白',start_state:'起幅',end_state:'落幅',reveal:'信息揭示',
    emotion:'情绪',budget_ms:'预估时长',scene:'场景',camera:'运镜',framing:'构图',continuity:'接镜',audience_arc:'观众判断'}
  return (round.updated??[]).flatMap(row=>{
    const changes=row.fields.filter(k=>Object.hasOwn(fields,k)).map(k=>fields[k])
    const compare=(row.compare??[]).map(c=>'<section><b>'+x(fields[c.field]??c.field)+'</b><p>改前　'+x(c.before)+'</p><p>改后　'+x(c.after)+'</p></section>').join('')
    return changes.length?['<p>'+x(row.id)+' 已调整'+x(changes.join('、'))+'</p>'+
      (compare?'<details class="review-diff"><summary>对照修改</summary>'+compare+'</details>':'')]:[]
  }).join('')
}
function boardDurationLabel(shots,total) {
  const cutCount=shots.reduce((n,s)=>n+groupCount(s),0)
  const boardLabel=cutCount+' 个镜头 · 预计生成 '+shots.length+' 条视频'
  const targetDuration=cur('brief')?.data.target_duration_ms
  const comparison=targetDuration&&targetDuration!==total
    ? '（目标 '+targetDuration/1000+' 秒，供参考）':''
  return boardLabel+' · 实际 '+total/1000+' 秒'+comparison
}
function directorStage(meta,task) {
  if(!meta)return ''
  const n=meta.content_revisions??0
  const last=meta.director_reviews?.at(-1)
  const count=last?.changes?.length
  if(meta.phase==='passed')return ''
  if(meta.review_stage==='human')return '待人工核对 · 候选稿未交付'
  if(meta.phase==='directing'&&meta.arbitration?.pending?.length){
    const count=meta.arbitration.pending.length
    return meta.arbitration.stage?.endsWith('_format_retry')?'导演正在补正 '+count+' 条裁决，已核实的结论会保留':'导演正在核对 '+count+' 条文字审核意见'
  }
  if(meta.review_stage==='fields')return '正在补正格式 · 未增加改稿次数'
  if(meta.review_stage==='link')return '导演正在核对返工依据 · 原审读结论已保留'
  if(meta.review_stage==='conflict')return '导演正在裁决互斥意见'
  if(meta.phase==='reviewing')return ''
  if(meta.review_stage==='editing')return (task==='storyboard'?'分镜':'编剧')+'第 '+n+' 次修改'+(count?' · '+count+' 项要求':'')
  return ({first:'导演正在审读全稿',verify:'导演正在验收修改和检查前后衔接',final:'导演正在最终验收'})[meta.review_stage]??''
}
function directorRoundTitle(r){
  return ({first:'首审',verify:'修改复审',final:'最终验收'})[r.stage]??'第 '+r.attempt+' 稿'
}
function directorOrder(r) {
  return (r.order?.length?'<div class="review-order">'+r.order.map(row=>'<span>'+x(row.id)+'　'+x(row.issues.join('、'))+'</span>').join('')+'</div>':'')+
    (r.decisions??[]).map(d=>'<p>'+x(d)+'</p>').join('')
}
function directorReadback(item) {
  const rounds = item?.text_review?.director_reviews
  const notes=item?.text_review?.human_notes??[]
  const suggestions=notes.length?'<div class="list-item"><b>文字审核建议 · 供确认时参考</b>'+
    notes.map(n=>'<p>'+x(n)+'</p>').join('')+'</div>':''
  if (!rounds?.length) return suggestions
  const final = rounds.at(-1)
  const reading=rounds.find(r=>r.first_view)??final
  const decision = final.human_decision
  return suggestions+'<div class="list-item"><b>'+(final.stage?'导演'+directorRoundTitle(final):final.checks?'导演复核':'导演审读')+'</b><p>'+x(final.deliverable)+'</p>'+
    directorOrder(final)+(final.checks??[]).map(note=>'<p>'+x(note)+'</p>').join('')+
    promoNotes('首次观看与导演判断',reading.first_view,{opening:'开场',interpretation:'人物立场',turn:'转折',next_question:'追看理由'},
      (reading.first_view?.risks??[]).map((risk,i)=>'<p>'+x(risk.id)+'「'+x(risk.cue)+'」'+x(risk.reading)+'</p><p>导演回应　'+x(reading.risk_responses?.[i]?.reason)+'</p>').join('')+
      Object.entries({opening:'前三秒',promise:'卖点',conflict:'冲突',emotion:'情绪',pace:'节奏',performance:'表演',curiosity:'悬念'}).map(([k,label])=>
        reading.quality?.[k]?'<p><b>'+label+'</b> · '+x(reading.quality[k].id)+'　'+x(reading.quality[k].reason)+'</p>':'').join(''))+
    (decision && !final.checks?.includes(decision) && !/^当前无额外待决事项[。.]?$/.test(decision) ? '<p class="job-notice">请人工核对　'+x(decision)+'</p>' : '')+
    (rounds.length>1 ? '<details><summary>查看返工记录</summary>'+rounds.slice(0,-1).map(r=>
      '<b>'+x(directorRoundTitle(r))+'</b>'+(r.deliverable?'<p>'+x(r.deliverable)+'</p>':'')+directorOrder(r)+(r.checks??[]).map(n=>'<p>'+x(n)+'</p>').join('')+
      r.changes.map(c=>'<p>'+x(c.issue_id?c.issue_id+' · '+(c.target_ids??[c.id]).join('、'):c.id)+' · '+x(c.change)+(c.allocation?' · '+x(c.allocation.before_ms/1000)+' 秒 → '+x(c.allocation.after_ms/1000)+' 秒':'')+
        (c.linked_review?'<br>关联 '+x(c.linked_review.id)+'　'+x(c.linked_review.reason):'')+
        (c.acceptance?'<br>验收依据　'+x(c.acceptance):'')+'</p>').join('')+directorChangedFields(r)).join('')+'</details>' : '')+'</div>'
}
function automaticReviewLabel(job) {
  return job?.config?.adapter === 'mock' ? '模拟审核通过' : '文字审核通过'
}
function generationProgress(job, label) {
  const queued = job.state === 'queued'
  const received = Boolean(job.provider_receipts?.agent?.request_id)
  const automatic = job.auto_review
  const reconnecting = Object.values(job.provider_receipts??{}).find(r=>r.transport_phase==='reconnecting')
  const stage = reconnecting ? '请求尚未送达，正在自动重连（第 '+reconnecting.connect_retries+' 次）' :
    directorStage(automatic,job.plan?.task) || (automatic?.phase === 'directing' ? (automatic.director_reviews?.length?'导演正在核对上轮意见':'导演正在审读开场、表演和片尾悬念') :
    automatic?.phase === 'reviewing' ? '正在进行第 ' + automatic.attempt + ' 轮文字审核' :
    automatic?.phase === 'revising' ? '原 Agent 正按审核意见返工 · 第 ' + automatic.attempt + ' 轮' :
    automatic?.phase === 'passed' && !job.plan.prompt_only ? '文字审核已通过，正在处理后续任务' :
    queued ? '等待任务开始' : received ? '模型已开始返回内容，正在生成' : '正在连接模型并等待响应')
  return '<section class="generation-progress" role="status" aria-live="polite"><div class="generation-progress-head"><div><b>' + x(label) + '</b><p>' + x(stage) + '</p></div><span data-generation-start="' + x(job.created_at) + '">已提交</span></div><div class="generation-progress-track" role="progressbar" aria-label="任务处理中，暂无具体百分比"><span></span></div><small>模型未提供百分比，完成后页面会自动更新。</small></section>'
}
function updateGenerationClocks() {
  for (const node of document.querySelectorAll('[data-generation-start]')) {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(node.dataset.generationStart)) / 1000))
    node.textContent = Number.isFinite(seconds) ? '已用 ' + Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒' : '处理中'
  }
}
setInterval(updateGenerationClocks, 1000)
async function showTaskPreview(key, task, args = {}) {
  try {
    const data = await api(base() + '/jobs/preview', 'POST', { task, ...pinJobTarget(task,args) })
    taskPreview = { key, data, at:Date.now() }
    render()
  } catch (error) {
    flash(error.message, true, error.field)
  }
  return false
}
function planReferenceItems(plan) {
  const input = plan?.input ?? {}
  const refs = [
    plan?.task === 'video' && input.keyframe_ref && { ref:input.keyframe_ref, role:'严格首帧' },
    input.layout_context?.primary_view?.asset_ref && { ref:input.layout_context.primary_view.asset_ref, role:'主视觉图片 · 视觉校准输入' },
    plan?.task === 'repaint' && plan?.production?.edit_base && { ref:plan.production.edit_base, role:'局部重绘底图' },
    ...(plan?.production?.references ? Object.entries(plan.production.references).map(([role,ref]) => ({ ref, role:{ location:'场景主视角', prop:'道具', layout:'技术俯视坐标图', top:'俯视场景图' }[role] ?? role })) : []),
    ...(input.character_references ?? []).map(item => ({ ref:item.asset_ref, role:'人物参考 · ' + item.character_id })),
    ...(plan?.video_references ?? []),
    ...(input.reference_assets ?? []).map(item => ({ ref:item.asset_ref, role:'项目参考素材' })),
    ...(plan?.production?.props ?? []).map(ref => ({ ref, role:'道具参考' })),
    ...(plan?.task === 'video' && plan?.production?.first_frame_ref ? [{ ref:plan.production.first_frame_ref, role:'视频首帧' }] : []),
  ].filter(item => item?.ref)
  return [...new Map(refs.map(item => [item.ref + '|' + item.role,item])).values()]
}
function referenceSummaryHtml(plan,title='本次参考素材') {
  const refs=planReferenceItems(plan)
  if(!refs.length) return '<div class="prompt-reference-summary"><b>'+x(title)+'</b><p class="muted">本次没有额外图片，只使用结构化剧本、分镜和项目设置。</p></div>'
  return '<div class="prompt-reference-summary"><b>'+x(title)+'</b><div class="preview-assets">'+refs.map(item =>
    '<div><b>'+x(item.role)+'</b><small>'+x(item.ref)+'</small>'+(project.assets[item.ref]?.kind==='image'?picture(item.ref,item.role):'')+'</div>').join('')+'</div></div>'
}
function previewPanel(key) {
  if (taskPreview?.key !== key) return ''
  const preview = taskPreview.data, plan = preview.plan
  const uniqueRefs = planReferenceItems(plan)
  const currentVisualRefs = new Map()
  if (preview.task === 'storyboard') {
    const board = cur('storyboard')
    for (const shot of board?.data.shots ?? []) {
      const binding = board.data.production?.[shot.shot_id] ?? {}
      const add = (ref, role) => {
        if (!ref) return
        const entry = currentVisualRefs.get(ref) ?? { ref, role, shotIds:new Set() }
        entry.shotIds.add(shot.shot_id)
        currentVisualRefs.set(ref,entry)
      }
      add(binding.location,'已绑定场景主视角')
      add(binding.layout,'已绑定技术俯视坐标图')
      for (const ref of Object.values(binding.props ?? {})) add(ref,'已绑定道具参考')
      if (binding.prop) add(binding.prop,'已绑定道具参考')
    }
  }
  const currentVisuals = [...currentVisualRefs.values()].map(item => ({ ...item, shotIds:[...item.shotIds] }))
  return '<section class="task-preview-card"><div class="spread"><h3>' + x((usageJobLabels[preview.task] ?? preview.task) + ' · 生成前检查') + '</h3>' + button('关闭检查', () => { taskPreview = null }, 'small ghost') + '</div>' +
    '<p class="muted">'+(preview.task==='storyboard'?'分镜脚本这一步只生成镜头结构、机位、动作和承接，以已确认剧本为依据，人物参考可选；场景图、道具图属于分镜后的逐镜制作阶段。':preview.task==='layout_plan'?(plan.input?.layout_context?.primary_view?'已选主视角，空间规划将使用该图核对布局。':'未选主视角，将依据文字规划空间。'):'这里只显示会随生成请求发送的素材。最终自然语言提示词需要在下方“准备提示词”后查看和修改。')+'</p>' +
    (plan.shot_id ? '<p>目标镜头　'+x(plan.shot_id)+' · '+x(plan.context?.board??'')+'</p>' : '') +
    (plan.constraint_manifest?.ids.length ? '<p>已带入项目要求 · '+x(plan.constraint_manifest.brief_ref)+'　'+x(plan.constraint_manifest.omitted??'')+'</p>' : '') +
    (preview.stages?.length?'<details><summary>查看预计调用阶段</summary><p>'+x(stageSummary(preview.stages)).replaceAll('\n','<br>')+'</p></details>':'')+
    (preview.estimate ? '<div class="cost-estimate"><b>费用预估</b><span>' + x(preview.estimate.mode === 'local' ? '本地模拟不产生模型费用' : (preview.estimate.low || preview.estimate.high ? '¥' + Number(preview.estimate.low).toFixed(2) + '–¥' + Number(preview.estimate.high).toFixed(2) : '费用单价未配置') + ' · ' + preview.estimate.note) + '</span></div>' : '') +
    '<div class="preview-section"><h4>本次发送给模型的素材</h4>' + (uniqueRefs.length ?
      '<div class="preview-assets">' + uniqueRefs.map(item => '<div><b>' + x(item.role) + '</b><small>' + x(item.ref) + '</small>' + (project.assets[item.ref]?.kind === 'image' ? picture(item.ref,item.role) : '') + '</div>').join('') + '</div>' :
      '<p class="muted">没有额外图片素材；本次只使用结构化剧本和项目设置。</p>') + '</div>' +
    (currentVisuals.length ? '<div class="preview-section"><h4>当前项目已绑定，但分镜脚本步骤不发送</h4><p class="muted">这些素材可用于视觉分镜、视频参考或严格首帧制作。这里列出是为了让你核对当前场景、道具和镜头对应关系。</p><div class="preview-assets">' +
      currentVisuals.map(item => '<div><b>'+x(item.role)+'</b><small>'+x(item.ref)+' · '+x(item.shotIds.join('、'))+'</small>'+(project.assets[item.ref]?.kind==='image'?picture(item.ref,item.role):'')+'</div>').join('')+'</div></div>' : '') +
    (preview.skill ? '<div class="preview-section"><h4>工作方法</h4><p><b>' + x(preview.skill.id + ' @ ' + preview.skill.version) + '</b></p><p class="muted">' + x(preview.skill.adaptation) + '</p></div>' : '') +
    '</section>'
}
function generatedPromptReport(key, task, predicate = () => true) {
  const generated = latestJob(task, job => job.state === 'succeeded' && job.actions?.current!==false && predicate(job))
  if (!generated) return ''
  const prompt = generated.provider_receipts?.compiled_request?.prompt
  if (!prompt) return ''
  return '<details class="prompt-details"><summary>最近一次' + x(usageJobLabels[task] ?? task) + '实际发送给模型的提示词</summary>' +
    '<pre class="prompt-text">' + x(prompt) + '</pre></details>'
}
const taskPreviewKey = (task, args) => task + ':' + (args.language ?? 'source') + ':' + (args.shot_id ?? args.character_id ?? 'all') + ':' + (args.view_role ?? 'default') + ':' + (args.prop_id ?? 'default')
const promptPlanId = (task, args) => 'prompt-plan-' + task + '-' + (args.language ?? 'source') + '-' + (args.shot_id ?? args.character_id ?? 'all') + '-' + (args.view_role ?? 'default') + '-' + (args.prop_id ?? 'default')
function showInlineActionProgress(element, label, detail = '模型正在处理，完成后会自动更新页面。') {
  document.querySelector('#inline-action-progress')?.remove()
  const node = document.createElement('section')
  node.id = 'inline-action-progress'
  node.className = 'generation-progress inline-generation-progress'
  node.setAttribute('role', 'status')
  node.setAttribute('aria-live', 'polite')
  node.innerHTML = '<div class="generation-progress-head"><div><b>' + x(label) + '</b><p>' + x(detail) + '</p></div><span data-generation-start="' + new Date().toISOString() + '">已提交</span></div><div class="generation-progress-track" role="progressbar" aria-label="任务处理中，暂无具体百分比"><span></span></div><small>模型未提供百分比，完成或失败后会自动收起。</small>'
  const host = element.closest('.asset-secondary-actions') || element.closest('form') || element.parentElement
  host.append(node)
  updateGenerationClocks()
}
function clearInlineActionProgress() {
  document.querySelector('#inline-action-progress')?.remove()
}
function preparePromptButton(task, argsFor, media = '生图', subjectOverride = '', options = {}) {
  const subject = subjectOverride || promptTaskLabels[task] || media
  return button(options.label || ('准备' + subject + '提示词'),async el=>{
      const args = argsFor(el)
      const previous = latestJob(task, j => j.plan.prompt_only && (j.plan.shot_id ?? null) === (args.shot_id ?? null) && (j.plan.character_id ?? null) === (args.character_id ?? null) && (j.plan.language ?? null) === (args.language ?? null) && (args.view_role == null || j.plan.input?.scene_view_role === args.view_role) && (args.prop_id == null || j.plan.input?.prop_id === args.prop_id))
      showInlineActionProgress(el, '正在准备' + subject + '提示词', '正在把当前剧本、分镜和素材整理成可执行的生图请求。')
      try {
        const result = await job(task,{...args,prompt_only:true,...(previous && ['succeeded','failed','superseded','awaiting_query'].includes(previous.state) ? {retry_of:previous.id} : {})})
        if (result?.state === 'succeeded') {
          openedPromptEditors.add(promptPlanId(task,args))
          flash(subject+'提示词已准备，正在展开提示词编辑器')
        }
      } finally {
        clearInlineActionProgress()
      }
    },options.className || 'small quiet')
}
function promptTools(task, argsFor, media = '生图', subjectOverride = '') {
  const subject = subjectOverride || promptTaskLabels[task] || media
  return button('检查' + subject + '输入',el=>showTaskPreview(taskPreviewKey(task,argsFor(el)),task,argsFor(el)),'small quiet') +
    preparePromptButton(task,argsFor,media,subjectOverride)
}
function episodeImports(episode){
  const summary=episode?.import_summary
  if(!summary)return ''
  const labels={prop:'道具',location:'场景',wardrobe:'服装',character:'角色'}
  const rows=summary.candidates.map(item=>{
    const person=episode.characters.find(c=>c.character_id===item.character_id)
    const uses=item.occurrences.map(o=>[o.shot_id,o.prop_id,o.view,
      o.start_ms!=null?o.start_ms+'–'+o.end_ms+' ms':''].filter(Boolean).join(' ')).filter(Boolean)
    const label=[item.confirm?'需确认':'已沿用',labels[item.kind],person?.name,person?.description,
      item.version+' → '+item.local,...uses].filter(Boolean)
    return '<li>'+x(label.join(' · '))+'</li>'
  })
  for(const issue of summary.issues)rows.push('<li>'+x(['不可用',labels[issue.kind],issue.version,issue.reason].join(' · '))+'</li>')
  return '<details'+(summary.issues.length?' open':'')+'><summary>上集已导入 '+summary.candidates.length+
    ' 项，需确认 '+summary.candidates.filter(c=>c.confirm).length+' 项，不可用 '+summary.issues.length+
    ' 项</summary><p>仅沿用身份一致的人物和单套服装。场景、道具和多套服装请在新分镜中选择。时段仅供核对上集。</p><ul>'+rows.join('')+'</ul></details>'
}

function revisionPanel(target, fields, editorId = null, onAdopt = null) {
  if (!is('director') || !fields.length) return ''
  const fieldPaths = new Set(fields.map(field => JSON.stringify(field.path)))
  const panel = ['text-revision', (target.ref ?? target.job_id).replaceAll('@','-'), ...fields[0].path.slice(0,-1)].join('-')
  const previous = Object.values(project.jobs).reverse().filter(entry => {
    const baseline = entry.plan.revision?.target
    return baseline && fieldPaths.has(JSON.stringify(baseline.path)) &&
      (target.ref ? target.ref === baseline.ref : target.job_id === baseline.job_id)
  })
  const showPreferences=async el=>{
    const form=el.closest('form')
    const field=fields[Number(getForm(el).get('revision_field'))]
    const request={...target,path:field.path}
    const state=await api(base()+'/text-preferences/preview','POST',{target:request})
    if(!form.isConnected)return false
    const controls=Object.entries(state.values).map(([key,value])=>
      '<p>'+x(key+' · '+value)+' '+button('取消这条偏好',async()=>{
        await write('text-preferences/cancel',{target:request,key,token:state.token})
        flash('偏好已取消，已保存的正文不变。')
      },'small')+'</p>').join('')
    const options=state.candidates.map(item=>'<p>'+x(Object.values(item.values).join('、'))+' '+
      button('按这组旧偏好生成修改稿',el=>send(el,null,true,item.job_id,field),'small')+'</p>').join('')
    form.querySelector('[data-preferences]').innerHTML='<b>'+x(field.label)+'</b>'+
      (controls||'<p>当前没有沿用的偏好。</p>')+(options?'<p>旧记录缺少继承关系，仅供选择。</p>'+options:'')
    return false
  }
  const send = async (el, candidate = null, fromOriginal = false, preferenceId, chosenField) => {
    const values = getForm(el)
    const instruction = String(values.get('revision_instruction') ?? '').trim()
    if (!instruction) throw new Error('请先填写修改意见')
    const path = candidate?.plan.revision.target.path ?? fields[Number(values.get('revision_field'))]?.path
    if(chosenField&&JSON.stringify(chosenField.path)!==JSON.stringify(path))throw new Error('已切换字段，请重新查看偏好。')
    let parent = !fromOriginal && (candidate ?? previous.find(entry => entry.state === 'succeeded' && JSON.stringify(entry.plan.revision.target.path) === JSON.stringify(path)))
    if(parent&&!candidate){
      const state=await api(base()+'/text-preferences/preview','POST',{target:{...target,path}})
      if(parent.plan.revision.preference?.token!==state.token)parent=null
    }
    const editor = editorId && !parent ? document.getElementById(editorId)?.elements.namedItem('prompt') : null
    const value = editor?.value
    const range = editor?.selectionStart < editor?.selectionEnd ? { start:editor.selectionStart, end:editor.selectionEnd } : undefined
    return job('text_revision',{target:{ ...target, path },instruction,...(preferenceId?{preference_candidate:preferenceId}:{}),...(parent ? {parent_id:parent.id} : {}),
      ...(value ? {value,range} : {})})
  }
  const candidates = previous.map(entry => {
    const path = entry.plan.revision.target.path
    const field = fields.find(field => JSON.stringify(field.path) === JSON.stringify(path))
    const data = entry.result?.data
    return '<div class="list-item"><b>' + x(field?.label ?? '修改稿') + '</b> ' + tag(entry.state) +
      '<p class="text">修改意见　' + x(entry.plan.input.instruction) + '</p>' +
      (data ? '<p class="muted text">' + x(data.note) + '</p>' + '<details><summary>对照修改前后</summary><p class="muted">修改前</p><p class="text">' +
        x(entry.plan.input.value) + '</p><p class="muted">修改后</p><p class="text">' + x(data.value) + '</p></details>' +
        (Object.keys(entry.plan.input.requirements??{}).length?'<p class="muted">本轮沿用　'+x(Object.values(entry.plan.input.requirements).join('、'))+'</p>':'')+
        (Object.keys(data.requirements ?? {}).length ? '<p class="muted text">后续要求　'+x(Object.values(data.requirements).join('、'))+'</p>' : '') +
        row(button('从这一版继续改',el=>send(el,entry),'small') + button('采用这版',async () => {
          if (target.ref === cur('script')?.ref && active(2) && !await confirmAction('采用后会保存新版剧情剧本，受影响的制作节点需要重新确认。')) return false
          const result = await write('text-revision/' + encoded(entry.id) + '/apply')
          if (onAdopt) onAdopt(result)
          flash('已采用修改稿')
        },'small primary',Boolean(entry.revision_applied) || data.value === entry.plan.input.value)) :
        (entry.error ? '<p class="muted">' + x(entry.error.message) + '</p>' + row(button('重试这轮',()=>job('text_revision',{
        target:{...target,path},instruction:entry.plan.input.instruction,
        ...(entry.plan.revision.excerpt ? {
          value:entry.plan.revision.excerpt.prefix + entry.plan.input.value + entry.plan.revision.excerpt.suffix,
          range:{start:entry.plan.revision.excerpt.prefix.length,end:entry.plan.revision.excerpt.prefix.length+entry.plan.input.value.length},
        } : {value:entry.plan.input.value}),
        parent_id:entry.plan.revision.parent_id,retry_of:entry.id,
      }),'small')) : '')) + '</div>'
  }).join('')
  return '<details class="prompt-editor" data-disclosure="'+x(panel)+'"><summary>让 AI 按意见修改</summary>' + form(panel,
    '<p class="muted">提交意见后，AI 会生成所选内容的修改稿。查看前后对比，满意后点击「采用这版」。</p>' +
    (fields.length > 1 ? label('要修改的内容',select('revision_field',fields.map((field,i)=>option(i,field.label)))) :
      '<input type="hidden" name="revision_field" value="0">') +
    button('查看或取消当前字段偏好',showPreferences,'small ghost')+'<div data-preferences></div>'+
    (editorId ? '<p class="muted">可先在提示词里选中文字，限定这一轮的修改范围。</p>' : '') +
    label('给 AI 的修改意见',area('revision_instruction','','small')) + row(button('生成 AI 修改稿',el=>send(el),'small primary') +
      (previous.some(entry=>entry.state === 'succeeded') ? button('从当前已保存版本重新改',el=>send(el,null,true),'small ghost') : '')) +
    candidates) + '</details>'
}
const revisionFields = (prefix, items, label = '') => items.map(([field, title]) =>
  ({ path:[...prefix,field], label:label ? label + ' · ' + title : title }))
function layoutRevisionFields(layout) {
  return [
    ...layout.objects.flatMap((item,i)=>revisionFields(['layout','objects',i],[['name','名称'],['x','横坐标'],['y','纵坐标'],['w','宽度'],['h','高度']],item.name)),
    ...(layout.clearance_zones ?? []).flatMap((item,i)=>revisionFields(['layout','clearance_zones',i],
      [['x','横坐标'],['y','纵坐标'],['w','宽度'],['h','高度'],['requirement','要求']],item.zone_id)),
    ...layout.shots.flatMap((item,i)=>[
      ...revisionFields(['layout','shots',i,'camera'],[['x','机位横坐标'],['y','机位纵坐标'],['facing','机位朝向']],item.shot_id),
      ...item.characters.flatMap((person,j)=>revisionFields(['layout','shots',i,'characters',j],
        [['start_x','起点横坐标'],['start_y','起点纵坐标'],['end_x','终点横坐标'],['end_y','终点纵坐标'],['facing','朝向']],item.shot_id + ' · ' + person.character_id)),
    ]),
  ]
}
function scriptRevisionFields(script) {
  return [['title','标题'],['logline','简介'],['hook','开场'],['conflict','冲突'],['turn','转折'],['ending','结尾']]
    .map(([field,label])=>({path:[field],label})).concat(script.data.beats.flatMap((beat,i)=>[
      ...[['scene','场景'],['action','动作'],['emotion','情绪'],...(beat.sound!=null ? [['sound','声音'],['reveal','观众得知'],['source_event','原作依据']] : [])].map(([field,label])=>({path:['beats',i,field],label:'第 '+(i+1)+' 段 · '+label})),
      ...beat.dialogue.map((line,j)=>({path:['beats',i,'dialogue',j,'text'],label:'第 '+(i+1)+' 段 · 白 '+(j+1)+' · '+line.text.slice(0,18)})),
    ]))
}
function keyframeReferenceEditor(plan) {
  const baseline = [...new Map(planReferenceItems(plan).map(item => [item.ref,item])).values()]
    .filter(item=>project.assets[item.ref]?.kind === 'image')
  const pictures = Object.values(project.assets).filter(asset=>asset.kind === 'image')
  return '<fieldset data-keyframe-editor="'+x(JSON.stringify(baseline))+'"><legend>本次关键帧参考图</legend>' +
    '<p class="muted">增删只用于本次请求。改完参考图或提示词后，请重新审核。</p>' +
    '<input type="hidden" name="keyframe_references" value="">' +
    '<div data-keyframe-pictures></div>' +
    label('添加项目中的参考图', '<select data-keyframe-add>' + option('','选择一张图片') +
      pictures.map(asset=>option(asset.ref,(asset.filename ? asset.filename+' · ' : '')+asset.ref)).join('') + '</select>') +
    '<p class="muted" data-keyframe-diff aria-live="polite"></p></fieldset>'
}
function keyframeReferenceSelection(form) {
  const baseline = JSON.parse(form.querySelector('[data-keyframe-editor]').dataset.keyframeEditor)
  const saved = form.elements.keyframe_references.value
  const refs = (saved ? JSON.parse(saved) : baseline.map(item=>item.ref)).filter(ref=>project.assets[ref]?.kind === 'image')
  return { baseline, refs }
}
function keyframeAuditPassed(report) {
  return report?.status === 'ok' && Object.values(report.coverage).every(value=>value === 'checked') &&
    !report.missing.length && !report.issues.some(issue=>issue.severity === 'review')
}
function keyframeAuditMarkup(report, operation = '生图') {
  if (!report) return ''
  return '<p><b>'+(keyframeAuditPassed(report) ? '本次提示词和参考图审核通过' : '审核未通过，已暂停'+operation)+'</b></p>' +
    (report.contract.state === 'failed' ? '<p class="text">'+x(report.contract.message)+'</p>' : '') +
    report.missing.map(message=>'<p class="text">'+x(message)+'</p>').join('') +
    report.issues.map(issue=>'<div class="list-item"><b>'+x(issue.message)+'</b>' +
      issue.evidence.filter(entry=>entry.source === 'target').map(entry=>'<p class="text">提示词或请求依据　'+x(entry.quote)+'</p>').join('') +
      '<p class="text">怎么改　'+x(issue.suggestion)+'</p></div>').join('')
}
function auditRepairButton(form, report, promptId, field) {
  const issues = report?.issues?.filter(issue=>issue.severity === 'review') ?? []
  if (!is('director') || !promptId || !issues.length || keyframeAuditPassed(report)) return ''
  return row(button('让 AI 按审核意见修改', async () => {
    const value = form.elements.prompt.value.trim()
    const instruction = ['按以下审核意见修复当前镜头的提示词，保留已确认的分镜内容与当前参考图用途。',
      ...issues.map(issue => issue.message + '\n改法：' + issue.suggestion),
    ].join('\n').slice(0,2000)
    const panel = document.getElementById('text-revision-' + promptId.replaceAll('@','-'))
    if (panel) panel.closest('details').open = true
    return job('text_revision',{ target:{ job_id:promptId, path:[field] }, instruction, value })
  },'small primary'))
}
function currentKeyframeAudit(form) {
  const draft = form.elements.prompt.value.trim()
  const { refs } = keyframeReferenceSelection(form)
  const review = latestJob('text_review',entry=>{
    const media = entry.plan.review_target?.media
    return media?.keyframe_prompt_id === form.dataset.keyframePrompt &&
      media.prepared_plan?.result?.image_prompt === draft && JSON.stringify(media.keyframe_references) === JSON.stringify(refs)
  })
  return review?.review_current === false ? null : review
}
function updateKeyframeEditor(form, showPictures = false) {
  if (!form?.dataset.keyframePrompt) return
  const { baseline, refs } = keyframeReferenceSelection(form)
  const roles = new Map(baseline.map(item=>[item.ref,item.role]))
  if (showPictures) {
    form.querySelector('[data-keyframe-pictures]').innerHTML = refs.length ? '<div class="preview-assets">' + refs.map(ref=>
      '<div><b>'+x(roles.get(ref) ?? '手动添加的补充参考')+'</b><small>'+x(ref)+'</small>'+picture(ref,ref) +
      '<button type="button" class="btn small ghost" data-keyframe-remove="'+x(ref)+'" aria-label="移除 '+x(ref)+'">移除</button></div>').join('') +
      '</div>' : '<p class="muted">本次没有参考图。</p>'
    for (const option of form.querySelector('[data-keyframe-add]').options) option.disabled = refs.includes(option.value)
  }
  const removed = baseline.filter(item=>!refs.includes(item.ref))
  const added = refs.filter(ref=>!roles.has(ref))
  const mentions = form.elements.prompt.value.split(/(?<=[。！？；])|\n/).map(line=>line.trim())
    .filter(line=>removed.some(({ref})=>line.includes(ref)))
  const diff = [...removed.map(item=>'已移除：'+item.role+' · '+item.ref),...added.map(ref=>'已添加：'+ref)]
  form.querySelector('[data-keyframe-diff]').textContent = diff.join(' ｜ ')
  const review = currentKeyframeAudit(form)
  const final = review && latestJob('keyframe',entry=>entry.plan.keyframe_review_id === review.id && entry.state === 'failed')
  const report = final?.media_review_report ?? review?.result?.data
  const messages = form.querySelector('[data-keyframe-audit]')
  messages.innerHTML = mentions.map(line=>'<p class="job-notice text">这句仍引用已移除的图片，请补回图片或改写：'+x(line)+'</p>').join('') +
    (final?.error ? '<p class="job-notice text">'+x(final.error.message)+'</p>' : '') +
    (report ? keyframeAuditMarkup(report) : review?.error ? '<p class="job-notice text">'+x(review.error.message)+'</p>' :
      review && ['queued','running'].includes(review.state) ? '<p>正在审核本次参考图和提示词…</p>' :
      diff.length ? '<p>请审核当前提示词，定位仍需调整的原句。</p>' : '') +
    auditRepairButton(form,report,form.dataset.keyframePrompt,'image_prompt')
  const generate = form.querySelector('[data-keyframe-generate]')
  if (generate) generate.disabled = Boolean(mentions.length || !keyframeAuditPassed(review?.result?.data) ||
    final?.media_review_report || final?.error?.field === 'text_review')
}
function currentVideoSettings(form) {
  const videoMode = form?.elements.video_mode?.value ?? 'first_frame'
  const references = videoMode === 'references' ? [...form.querySelectorAll('[data-video-reference-role]:checked')]
    .map(input=>({ref:input.value,role:input.dataset.videoReferenceRole})) : []
  return { video_mode:videoMode, reference_images:references }
}
function currentVideoAudit(form) {
  const source = JSON.parse(form.dataset.videoSnapshot)
  const current = currentVideoSettings(document.getElementById(form.dataset.videoSettings))
  const changed = form.dataset.videoStale === 'true' || JSON.stringify(current) !== JSON.stringify(source)
  const entry = !changed && latestJob('text_review',job=>{
    const media = job.plan.review_target?.media
    return media?.video_prompt_id === form.dataset.videoPrompt && media.prepared_plan?.result?.video_prompt === form.elements.prompt.value.trim()
  })
  return { changed, entry:entry?.review_current === false ? null : entry }
}
function dialoguePacing(text) {
  const notes=[], spans=new Map()
  let end=0, count=0, parsed=0
  const rows=text.split(/\r?\n/).map(line=>line.trim())
  for(const row of rows){
    const shot=row.match(/^(?:\[([\d.]+)-([\d.]+)s\])?【镜头(\d+)】\s*[｜|]\s*(?:时长[：:]\s*([\d.]+)秒)?/)
    if(!shot || (!shot[1] && !shot[4])) continue
    const start=shot[1]?Number(shot[1]):end
    if(Math.abs(start-end)>0.001) notes.push('镜头'+shot[3]+' 的起点与上一段终点不一致')
    end=shot[2]?Number(shot[2]):start+Number(shot[4])
    const key=Number(shot[3])
    spans.set(key,[spans.get(key)?.[0]??start,end])
  }
  const declared=text.match(/时长\s*[／/]\s*([\d.]+)秒/)
  if(declared && spans.size && Math.abs(end-Number(declared[1]))>0.001)
    notes.push('分镜到 '+Number(end.toFixed(3))+' 秒，标称 '+declared[1]+' 秒')
  const lines=rows.filter(line=>/^【对白\d+】/.test(line))
  for(const line of lines){
    const parts=line.match(/^【对白(\d+)】.*?对应镜头(\d+)\s*[｜|]\s*(?:出现时间[：:]\s*)?第?([\d.]+)秒?\s*[-–至]\s*第?([\d.]+)秒.*?[｜|]\s*“(.*)”$/u)
    if(!parts) continue
    parsed++
    const [,id,shot,a,b,words]=parts, start=Number(a), stop=Number(b)
    count+=words.match(/[\p{L}\p{N}]/gu)?.length||0
    const span=spans.get(Number(shot))
    if(stop<=start || (spans.size && stop>end+0.001)) notes.push('对白'+id+' 请检查起止秒数')
    else if(spans.size && (!span || start>=span[1]-0.0001 || stop<=span[0]+0.0001))
      notes.push('对白'+id+' 与镜头'+shot+' 没有重叠，请核对镜号')
    else if(span && start<span[0]-0.0001) notes.push('对白'+id+' 提前 '+Number((span[0]-start).toFixed(3))+' 秒，请确认是否先入声')
    const rate=(words.match(/[\p{Script=Han}]/gu)?.length||0)/(stop-start)
    if(stop>start && rate>6) notes.push('对白'+id+' 约 '+rate.toFixed(1)+' 个汉字/秒，建议试读')
  }
  const stated=text.match(/台词字数\s*[／/]\s*(\d+)字/)
  if(stated && parsed===lines.length && count!==Number(stated[1])) notes.push('台词实计 '+count+' 字，标称 '+stated[1]+' 字')
  return notes.length ? notes.join('。')+'。以上为本地核对提醒。' : ''
}
function updateVideoReview(form) {
  const pacing=form.querySelector('[data-pacing]')
  if(pacing) pacing.textContent=dialoguePacing(form.elements.prompt.value)
  const { changed, entry } = currentVideoAudit(form)
  const final = entry && latestJob('video',job=>job.plan.video_review_id === entry.id && job.state === 'failed')
  const report = final?.media_review_report ?? entry?.result?.data
  form.querySelector('[data-video-audit]').innerHTML = changed ?
    '<p class="job-notice">视频设置、首帧或当前译文与这份提示词不一致。请用当前设置更新提示词，再审核。</p>' :
    (final?.error ? '<p class="job-notice text">'+x(final.error.message)+'</p>' : '') +
    (report ? keyframeAuditMarkup(report,'视频生成') : entry?.error ? '<p class="job-notice text">'+x(entry.error.message)+'</p>' :
      entry && ['queued','running'].includes(entry.state) ? '<p>正在审核本次视频提示词和参考图…</p>' : '') +
    auditRepairButton(form,report,form.dataset.videoPrompt,'video_prompt')
  const audit = form.querySelector('[data-video-audit-button]')
  if (audit) audit.disabled = changed
  const generate = form.querySelector('[data-video-generate]')
  if (generate) generate.disabled = changed || !keyframeAuditPassed(entry?.result?.data) ||
    Boolean(final?.media_review_report || final?.error?.field === 'text_review')
}
function updateVideoSettings(form) {
  const picker = form?.querySelector('[data-video-reference-picker]')
  if (!picker) return
  const multi = form.elements.video_mode.value === 'references'
  const tools=document.getElementById('frame-'+form.id)
  if(tools)tools.hidden=multi
  picker.hidden = !multi
  for (const input of picker.querySelectorAll('input')) input.disabled = !multi
  const strict = form.querySelector('[data-video-strict]')
  if (strict) strict.hidden = multi
  for (const editor of root.querySelectorAll('[data-video-prompt]')) {
    if (editor.dataset.videoSettings === form.id) updateVideoReview(editor)
  }
}
function failedPromptRepair(task, args, failure) {
  if(failure?.auto_review?.can_resume && failure.actor===session?.account)
    return reviewStatus({...failure,project_id:project.id})
  const code = failure?.error?.code
  if (!is('director') || failure?.state !== 'failed' ||
      !['text_review_rejected','text_review_unverified','text_invalid_contract','text_generation_needs_input','model_invalid_json'].includes(code)) return ''
  return row(button('让 AI 按失败原因修复', async () => {
    const input = failure.plan.input ?? {}
    const { task_request, ...currentArgs } = args
    const instruction = [
      '在已确认的角色、素材、道具和镜头范围内修复提示词，只处理有明确依据的问题。',
      '上次失败原因：' + (failure.error?.message ?? '请核对制作要求。'),
      '原要求：' + (input.task_request ?? task_request ?? ''),
    ].join('\n').slice(0, 2500)
    const result = await job(task, {
      ...currentArgs, prompt_only:true, task_request:instruction, retry_of:failure.id,
      ...(input.portrait_layout ? {portrait_layout:input.portrait_layout} : {}),
      ...(input.panel_source?{panel_source:input.panel_source}:{}),
      ...(input.prop_view ? {prop_view:input.prop_view,master_ref:input.master_ref} : {}),
      ...(input.prop_shot_ids ? {prop_shot_ids:input.prop_shot_ids} : {}),
      ...(failure.plan.video_mode ? {video_mode:failure.plan.video_mode, reference_images:failure.plan.video_references ?? []} : {}),
    })
    if (result?.state === 'succeeded') openedPromptEditors.add(promptPlanId(task,args))
    return result
  }, 'small primary'))
}
function promptPlanEditor(task, args, videoSettingsId = '') {
  const newest = latestJob(task, job => job.plan.prompt_only &&
    (args.shot_id == null || job.plan.shot_id === args.shot_id) && (args.character_id == null || job.plan.character_id === args.character_id) &&
    ((job.plan.language ?? null) === (args.language ?? null)) && (args.view_role == null || job.plan.input?.scene_view_role === args.view_role) && ((job.plan.input?.prop_id ?? null) === (args.prop_id ?? null)))
  const prepared = latestJob(task, job => job.plan.prompt_only && ['succeeded','superseded'].includes(job.state) &&
    (args.shot_id == null || job.plan.shot_id === args.shot_id) && (args.character_id == null || job.plan.character_id === args.character_id) &&
    ((job.plan.language ?? null) === (args.language ?? null)) && (args.view_role == null || job.plan.input?.scene_view_role === args.view_role) && ((job.plan.input?.prop_id ?? null) === (args.prop_id ?? null)))
  const result = prepared?.result?.response?.result
  if (!result) return newest && ['queued','running'].includes(newest.state) ? generationProgress(newest,promptTaskLabels[task] + '提示词正在准备') : newest && ['failed','awaiting_query','superseded'].includes(newest.state) ? '<p class="job-notice">提示词未准备完成：' + x(newest.error?.message ?? (newest.state === 'superseded' ? '制作内容已变化，请重新准备。' : '请查看任务与用量。')) + '</p>' + failedPromptRepair(task,args,newest) : '<p class="muted">尚无提示词，可点击“准备生图提示词”。</p>'
  const currentBoard = cur('storyboard')
  const approvedBoard = project.artifacts[active(3)?.artifact_ref]
  const referenceBoard = task === 'video' ? (approvedBoard ?? (!args.language ? currentBoard : null)) : currentBoard
  const expectedCharacterIds = task === 'video'
    ? (prepared.plan.input?.approved_shot?.character_ids ?? [])
    : (prepared.plan.input?.characters ?? []).map(character => character.character_id)
  const expectedRefs = task === 'reference' ? [] : Object.entries(referenceBoard?.data.references ?? {})
    .filter(([character_id]) => expectedCharacterIds.includes(character_id))
    .map(([character_id,asset_ref]) => ({character_id,asset_ref}))
  const currentShot = referenceBoard?.data.shots.find(shot => shot.shot_id === prepared.plan.shot_id)
  const preparedReferences = prepared.plan.production?.references ?? {}
  const currentBinding = currentBoard?.data.production?.[prepared.plan.shot_id] ?? {}
  const boundLayout = layoutIsCalibrated(project.assets[currentBinding.layout],currentBinding.location) ? currentBinding.layout : ''
  const preparedPropRefs = [...(prepared.plan.production?.props ?? [])].sort()
  const currentPropRefs = currentBoard ? boundPropReferences(prepared.plan.shot_id).sort() : []
  const keyframeProductionChanged = ['keyframe','repaint'].includes(task) && (
    (preparedReferences.location ?? '') !== (currentBinding.location ?? '') ||
    (prepared.plan.production?.layout?.ref ?? '') !== boundLayout ||
    JSON.stringify(preparedPropRefs) !== JSON.stringify(currentPropRefs) ||
    (task === 'repaint' && (prepared.plan.production?.edit_base ?? '') !== (currentBoard?.data.keyframes?.[prepared.plan.shot_id] ?? ''))
  )
  const sceneInput=prepared.plan.input?.scene_context
  const relevantShotChanged = task==='location_reference' && sceneInput?.spatial_cues
    ? JSON.stringify(sceneInput.spatial_cues)!==JSON.stringify(currentBoard?.data.shots
        .filter(s=>sceneGroupForShot(s)===sceneInput.scene_group_id)
        .map(s=>[s.shot_id,s.scene,s.framing,s.camera].join(' ').slice(0,480)))
    : ['prop_reference','location_reference'].includes(task)
    ? JSON.stringify(prepared.plan.input?.shot ?? null) !== JSON.stringify(currentShot ?? null)
    : task === 'reference' ? prepared.plan.input?.characters?.some(person=>{
      const currentPerson = project.artifacts[active(2)?.artifact_ref]?.data.characters?.find(item=>item.character_id === person.character_id)
      return currentPerson && ['name','description','goal'].some(field=>person[field] !== currentPerson[field])
    }) : ['keyframe','repaint'].includes(task)
      ? JSON.stringify(prepared.plan.input?.shot ?? null) !== JSON.stringify(currentShot ?? null) || keyframeProductionChanged
      : task === 'video'
        ? prepared.plan.context?.board !== referenceBoard?.ref ||
          (args.language ? prepared.plan.context?.language !== cur('language',args.language)?.ref ||
            prepared.plan.context?.chinese_master !== active(6,'zh-CN')?.ref :
            JSON.stringify(prepared.plan.input?.approved_shot ?? null) !== JSON.stringify(currentShot ?? null)) ||
          prepared.plan.video_mode!=='references' && (prepared.plan.input?.keyframe_ref ?? '') !== (referenceBoard?.data.keyframes?.[prepared.plan.shot_id] ?? '')
      : prepared.plan.context?.board !== currentBoard?.ref
  const sceneReferencesChanged = task === 'location_view' && (
    (args.main_ref && args.main_ref !== preparedReferences.location) ||
    ((args.top_ref ?? '') !== (preparedReferences.top ?? '')) ||
    ((args.layout_ref ?? '') !== (preparedReferences.layout ?? ''))
  )
  const attachedOldPortrait = task === 'reference' && Boolean(prepared.plan.input?.character_references?.length || result.reference_map?.length)
  const stale = attachedOldPortrait || (prepared.plan.context?.check2 && prepared.plan.context.check2 !== active(2)?.ref) ||
    relevantShotChanged ||
    sceneReferencesChanged ||
    (args.task_request && userRequest(prepared.plan) !== args.task_request) ||
    JSON.stringify(prepared.plan.input?.character_references ?? []) !== JSON.stringify(expectedRefs)
  const basisChanges = task === 'reference' ? [
    relevantShotChanged && '人物设定',
    JSON.stringify(prepared.plan.input?.character_references ?? []) !== JSON.stringify(expectedRefs) && '已绑定人物参考',
  ].filter(Boolean) : task === 'keyframe' ? [
    preparedReferences.location !== currentBinding.location && '场景参考',
    (prepared.plan.production?.layout?.ref ?? '') !== boundLayout && '技术图参考',
    JSON.stringify(preparedPropRefs) !== JSON.stringify(currentPropRefs) && '道具参考',
    JSON.stringify(prepared.plan.input?.character_references ?? []) !== JSON.stringify(expectedRefs) && '人物参考',
    JSON.stringify(prepared.plan.input?.shot ?? null) !== JSON.stringify(currentShot ?? null) && '镜头内容',
  ].filter(Boolean) : []
  const recovered = prepared.state === 'superseded' && !stale
  const activeTaskJob = latestJob(task,job => !job.plan.prompt_only &&
    (args.shot_id == null || job.plan.shot_id === args.shot_id) &&
    (args.character_id == null || job.plan.character_id === args.character_id) &&
    (args.view_role == null || job.plan.input?.scene_view_role === args.view_role) &&
    ((job.plan.input?.prop_id ?? null) === (args.prop_id ?? null)) &&
    ((job.plan.language ?? null) === (args.language ?? null)))
  const failedGeneration = activeTaskJob?.state === 'failed' && activeTaskJob.sequence > (newest?.sequence ?? 0) ? activeTaskJob : null
  const reusedGeneration = activeTaskJob && reusedJobIds.has(activeTaskJob.id) ? activeTaskJob : null
  const image = prepared.plan.agent === 'art'
  const disclosureId = promptPlanId(task,args)
  const requiresReview = task === 'keyframe' || task === 'video'
  const id = requiresReview || ['visual_board','prop_reference'].includes(task) ? disclosureId+'-'+prepared.id : disclosureId
  const forceOpen = openedPromptEditors.delete(disclosureId)
  const natural = image
    ? [result.image_prompt, result.composition && '构图：' + result.composition, result.avoid?.length && '避免：' + result.avoid.join('，')].filter(Boolean).join('\n')
    : [result.video_prompt, result.avoid?.length && '避免：' + result.avoid.join('，')].filter(Boolean).join('\n')
  const subject = args.subject || (task==='prop_reference' && prepared.plan.input.prop_view ? '道具 · '+prepared.plan.input.prop_view : task==='visual_board'&&prepared.plan.input.panel_source?'分镜单格 · '+prepared.plan.input.panel_source:task === 'location_view'
    ? ({ entrance:'进门视角', reverse:'反向视角', left:'左侧视角', right:'右侧视角' }[args.view_role] ?? '场景新视角')
    : promptTaskLabels[task] ?? (image ? '生图' : '生视频'))
  const mediaReviewArgs = el => {
    const values=getForm(el)
    const next=structuredClone(result)
    const editedPrompt = String(values.get('prompt')).trim()
    if (!editedPrompt) throw new Error('请先填写生图或视频提示词')
    if (image) {
      next.image_prompt=editedPrompt
      next.composition='遵循上述提示词中的构图要求'
    } else next.video_prompt=editedPrompt
    next.avoid=[]
    const preparedArgs={
      ...args,
      ...(prepared.plan.shot_id ? {shot_id:prepared.plan.shot_id} : {}),
      ...(prepared.plan.character_id ? {character_id:prepared.plan.character_id} : {}),
      ...(prepared.plan.language ? {language:prepared.plan.language} : {}),
      ...(prepared.plan.input?.panel_source?{panel_source:prepared.plan.input.panel_source}:{}),
      ...(prepared.plan.input?.prop_id ? {prop_plan_job_id:prepared.plan.prop_source?.job,prop_id:prepared.plan.input.prop_id,prop_shot_ids:prepared.plan.input.prop_shot_ids,prop_view:prepared.plan.input.prop_view,master_ref:prepared.plan.input.master_ref} : {}),
      ...(prepared.plan.input?.portrait_layout ? {portrait_layout:prepared.plan.input.portrait_layout} : {}),
      ...(userRequest(prepared.plan) ? {task_request:userRequest(prepared.plan)} : {}),
      ...(prepared.plan.video_mode ? {video_mode:prepared.plan.video_mode} : {}),
      ...(prepared.plan.video_references ? {reference_images:prepared.plan.video_references} : {}),
    }
    const plan = {status:'ok',issues:[],result:next}
    return { ...preparedArgs, prepared_plan:plan, ...(task==='keyframe' ? {
      keyframe_prompt_id:prepared.id, keyframe_references:keyframeReferenceSelection(el.closest('form')).refs,
    } : task==='video' ? { ...currentVideoSettings(document.getElementById(videoSettingsId)),video_prompt_id:prepared.id } : {}) }
  }
  const formAttributes = task==='keyframe' ? ' data-keyframe-prompt="'+x(prepared.id)+'"' :
    task==='video' ? ' data-video-prompt="'+x(prepared.id)+'" data-video-settings="'+x(videoSettingsId)+'" data-video-stale="'+Boolean(stale)+'" data-video-snapshot="'+
      x(JSON.stringify({video_mode:prepared.plan.video_mode ?? 'first_frame',reference_images:prepared.plan.video_references ?? []}))+'"' : ''
  return (newest?.id !== prepared.id && ['queued','running'].includes(newest?.state) ? generationProgress(newest,subject+'提示词正在准备') :
    newest?.id !== prepared.id && ['failed','awaiting_query'].includes(newest?.state) ?
      '<p class="job-notice text">最新提示词未交付。' + x(newest.error?.message ?? '请查看任务与用量。') + '</p>' + failedPromptRepair(task,args,newest) : '') +
    failedPromptRepair(task,args,failedGeneration) +
    (task === 'reference' ? '<section class="prompt-editor character-prompt-editor" aria-label="人物参考提示词"><h4>人物参考提示词 · '+(prepared.plan.input?.portrait_layout==='four'?'四视图':'三栏')+(stale ? ' · 需更新' : '')+'</h4>' :
      '<details class="prompt-editor"'+(forceOpen ? ' open' : '')+' data-disclosure="'+x(disclosureId)+'"><summary>'+x(subject)+' · 查看并修改提示词 · '+x(prepared.id.slice(0,8))+(stale ? ' · 需更新' : recovered ? ' · 已恢复最近返回版本' : '')+'</summary>') +
    (prepared.auto_review?.phase === 'passed' && !stale ? '<p class="label">'+(task === 'reference' ? '提示词草稿已审核' : automaticReviewLabel(prepared))+'</p>' : '') +
    (recovered ? '<p class="muted">已直接填入任务 '+x(prepared.id.slice(0,8))+' 返回的提示词，不会重新调用模型。</p>' : '') +
    (reusedGeneration ? '<p class="job-notice">本次操作复用了已有任务 '+x(reusedGeneration.id.slice(0,8))+'，没有重复提交模型请求。</p>' : '') +
    (stale ? '<p class="job-notice">'+(task==='video' ? '生成依据已变化，请用当前视频设置更新提示词。' : task==='keyframe' ? x('当前'+(basisChanges.length ? basisChanges.join('、') : '剧本依据')+'已变化。请核对本次要发送的清单，再审核。') :
      task==='reference' ? (attachedOldPortrait ? '这份提示词来自使用旧图的任务。请点击「更新人物提示词」，按人物设定重新准备。' : x((basisChanges.length ? basisChanges.join('、') : '当前剧本依据')+'已变化。请点击「更新人物提示词」同步。')) :
      '提示词已过期。请点击当前区块上方的“更新'+x(subject)+'提示词”；只有确认旧提示词仍适用时，才使用下方“仍按当前提示词生成”。')+'</p>' :
      '<p class="muted">最终提示词通过文字审核后才会提交生成。</p>') +
    (task==='keyframe' || task==='reference' ? '' : referenceSummaryHtml(prepared.plan)) +
    '<form id="'+x(id)+'"'+formAttributes+' autocomplete="off">' +
      (task==='keyframe' ? keyframeReferenceEditor(prepared.plan) : '') +
      label(task==='reference' ? '提示词正文' : '实际发送给模型的自然语言',area('prompt',natural,'prompt-input')) +
      (task==='video' ? '<div class="muted" data-pacing></div>' : '') +
      (requiresReview ? '<div data-'+task+'-audit role="status" aria-live="polite"></div>' +
        row(button('审核提示词与参考图',async el=>{
          const form = el.closest('form')
          try { return await job('text_review',{media:{ task, ...mediaReviewArgs(el) }}) }
          catch (error) {
            form.querySelector('[data-'+task+'-audit]').innerHTML = '<p class="job-notice text">'+x(error.message)+'</p>'
            return false
          }
        },'small primary',false,task==='video' ? 'data-video-audit-button' : '')) : '') +
      row(runtime.text_only ? (task === 'reference' ? '<button type="button" class="small primary" disabled>生成参考图</button> ' : '') +
        '<span class="muted">本站处于文字试跑模式，已暂停图片和视频生成。</span>' : button(task === 'reference' && (attachedOldPortrait || !stale) ? '生成参考图' : stale && !requiresReview ? '仍按当前' + subject + '提示词生成' : '按' + subject + '提示词生成',el=>{
        const { prepared_plan:plan, ...preparedArgs } = mediaReviewArgs(el)
        if (task==='keyframe') {
          const review = currentKeyframeAudit(el.closest('form'))
          if (!keyframeAuditPassed(review?.result?.data)) throw new Error('请先审核当前提示词和参考图')
          preparedArgs.keyframe_review_id = review.id
        } else if (task==='video') {
          const { changed, entry } = currentVideoAudit(el.closest('form'))
          if (changed || !keyframeAuditPassed(entry?.result?.data)) throw new Error('请用当前视频设置更新提示词并重新审核')
          preparedArgs.video_review_id = entry.id
        }
        if (task === 'repaint') {
          const previous = latestJob(task, entry => !entry.plan.prompt_only && entry.plan.shot_id === prepared.plan.shot_id &&
            entry.plan.production?.edit_base === prepared.plan.production?.edit_base &&
            entry.plan.input?.task_request === preparedArgs.task_request &&
            JSON.stringify(entry.saved_agent_plan?.response) === JSON.stringify(plan))
          if (previous?.state === 'awaiting_query') {
            if (previous.query_available) return queryUsageJob({ ...previous, project_id:project.id })
            flash('未收到原任务号。请先在服务商侧核对，当前任务已保留。', true)
            return false
          }
          if (previous?.state === 'failed') preparedArgs.retry_of = previous.id
        }
        return job(task,{...preparedArgs,prepared_plan:plan})
      },'primary small',requiresReview || attachedOldPortrait,requiresReview ? 'data-'+task+'-generate' : '')) + '</form>' +
    (!stale && prepared.state === 'succeeded' ? revisionPanel({job_id:prepared.id},[{path:[image ? 'image_prompt' : 'video_prompt'],label:subject}],id,()=>{
      const editor=document.getElementById(id)
      if (editor) clearFormDraft(editor)
      openedPromptEditors.add(disclosureId)
      render()
    }) : '') + (task === 'reference' ? '</section>' : '</details>')
}
function textReviewDetails(item) {
  if (!item) return ''
  const report = item.result?.data
  const due = ['succeeded','failed','awaiting_query'].includes(item.state) && item.review_current
  const labelFor = { checked:'已检查', missing:'缺依据', failed:'校验失败', not_applicable:'不适用' }
  const marks = { contract:'交付契约', production:'制作内容', compliance:'内容合规' }
  const latestDecisions = ['production','compliance'].map(category => item.review_decisions?.findLast(entry => entry.category === category))
  const reviewer = is('operations') ? 'compliance' : is('director') ? 'production' : null
  const manual = due && reviewer ? form('text-review-' + item.id,
    label('复核依据',area('note','')) + row(['approve','return'].map(decision => button(decision === 'approve' ? '记录复核通过' : '记录需修改', async el => {
      await write('text-review/' + encoded(item.id),{ category:reviewer, decision, note:getForm(el).get('note') })
      flash('已记录' + marks[reviewer] + '人工复核')
    },'small')).join(''))) : ''
  return '<details class="prompt-editor"><summary>最近一次文字审核 · ' + x(states[item.state] ?? item.state) +
    (item.review_current ? '' : ' · 依据已变化') + '</summary>' +
    (item.config?.adapter === 'mock' ? '<p class="muted">本地模拟审核，用于检查流程。</p>' : '') +
    (report ? '<p class="muted">' + Object.entries(report.coverage).map(([key, state]) => x(marks[key]+' '+labelFor[state])).join(' · ') + '</p>' +
      (report.contract.state === 'failed' ? '<p class="job-notice text">' + x(report.contract.message + (report.contract.field ? ' · ' + report.contract.field : '')) + '</p>' : '') +
      report.missing.map(message => '<p class="muted text">' + x(message) + '</p>').join('') +
      (report.fact_checks?.length ? '<details><summary>原作核对 · '+report.fact_checks.length+' 项</summary>'+
        report.fact_checks.map(fact=>{
          const part=fact.path.match(/^\/concepts\/(\d+)\//)
          const name=(part?'候选 '+(Number(part[1])+1)+' · ':'')+(fact.path.endsWith('/turn')?'转折':'冲突')
          return '<div class="list-item"><b>'+x(name)+' · '+(fact.verdict==='conflict'?'需修改':'一致')+
            '</b><p class="text">'+x(fact.finding)+'</p><p class="muted text">原作 “'+x(fact.quote)+'”</p></div>'
        }).join('')+'</details>' : '') +
      report.issues.map(issue => '<div class="list-item"><b>' + x(marks[issue.category] + ' · ' + (issue.severity === 'review' ? '待复核' : '建议')) +
        '</b><p class="text">' + x(issue.message) + '</p><p class="muted text">' + x(issue.evidence.map(entry => entry.path + ' “' + entry.quote + '”').join(' · ')) +
        (issue.rule_ids.length ? ' · 规则 ' + x(issue.rule_ids.join('、')) : '') + '</p><p class="text">' + x(issue.impact) + '</p><p class="text">' + x(issue.suggestion) + '</p></div>').join('')
      : '<p class="muted">' + x(item.error?.message ?? '等待审核报告') + '</p>') +
    latestDecisions.filter(Boolean).map(entry => '<p class="muted">' + x(marks[entry.category] + '人工复核 · ' + (entry.decision === 'approve' ? '通过' : '需修改') + ' · ' + entry.note) + '</p>').join('') +
    manual + '</details>'
}
function textReviewRules() {
  if (!project || !is('operations')) return ''
  const rules = project.text_review_rules ?? []
  const editor = rule => form('text-review-rule-' + (rule?.id ?? 'new'),
    '<div class="grid">'+label('规则编号',input('id',rule?.id ?? '')) + label('版本',input('version',rule?.version ?? '')) +
    label('规则来源',input('source',rule?.source ?? '')) + label('适用渠道、受众或任务',input('scope',rule?.scope ?? '')) + '</div>' +
    label('规则原文',area('text',rule?.text ?? '')) + row(button('保存规则', async el => {
      const entry = Object.fromEntries(getForm(el))
      await write('text-review-rules',{rules:[...(project.text_review_rules ?? []).filter(item => item.id !== rule?.id && item.id !== entry.id.trim()),entry]})
      flash('已保存内容规范')
    },'small') + (rule ? button('移除规则',async () => {
      await write('text-review-rules',{rules:(project.text_review_rules ?? []).filter(item => item.id !== rule.id)})
      flash('已移除内容规范')
    },'small ghost') : '')))
  return '<details class="billing-panel"><summary>项目内容规范</summary>' +
    rules.map(rule => '<details><summary>' + x(rule.id + ' · ' + rule.version) + '</summary>' + editor(rule) + '</details>').join('') + editor(null) + '</details>'
}
function sourceTrace(entry) {
  return (entry.repair_trace??[]).map(r=>
    r.sources.map(s=>'<p>核对来源　'+x([s.id,s.owner==='binding'?'素材绑定':s.owner,s.group,s.line_id,s.ref,s.path].filter(Boolean).join(' · '))+'</p>').join('')+
    r.comparison.filter(c=>c.previous!=null).map(c=>'<p>'+x(c.path)+'　'+x(c.previous)+' → '+x(c.current)+'</p>').join('')
  ).join('')
}
function textReviewHistory() {
  if (!project) return ''
  const rows = usageJobsNewestFirst(Object.values(project.jobs).filter(entry => entry.plan.task === 'text_review'||entry.repair_trace?.some(r=>r.sources.length||r.comparison.length)))
  if (!rows.length) return ''
  return '<details class="billing-panel"><summary>文字审核记录 · ' + rows.length + '</summary>' +
    rows.map(entry => {
      if(entry.plan.task!=='text_review')return '<div class="list-item">'+x(usageJobLabels[entry.plan.task]??entry.plan.task)+sourceTrace(entry)+reviewStatus(entry)+recoveryNotice(entry)+'</div>'
      const target = entry.plan.review_target
      const label = target.ref ?? [promptTaskLabels[target.media?.task],target.media?.shot_id,target.media?.character_id,langs[entry.plan.language]].filter(Boolean).join(' · ')
      return '<div class="list-item"><b>' + x(label) + '</b><p class="muted">' +
        x(new Date(entry.updated_at).toLocaleString('zh-CN')) + '</p>' + textReviewDetails(entry) + '</div>'
    }).join('') + '</details>'
}
function agentAdvice(targetRefs = []) {
  if (!targetRefs.length) return ''
  const job = latestJob('director', j => j.state === 'succeeded' && (j.plan.input?.artifact_refs ?? []).some(ref => targetRefs.includes(ref)))
  if (!job) return ''
  const result = job.result?.response?.result
  if (!result) return ''
  const activeTaskStates = new Set(Object.values(project.jobs)
    .filter(item => ['queued','running','awaiting_query','failed'].includes(item.state))
    .map(item => item.plan.task))
  const blockers = (job.plan.input?.blocking_issues ?? []).filter(item => {
    if (!/(结果未知|任务失败|任务仍在处理中)/.test(item.message)) return true
    const task = Object.entries(usageJobLabels).find(([, label]) => item.message.startsWith(label))?.[0]
    return !task || activeTaskStates.has(task)
  })
  return card('<div class="spread"><h2>导演建议</h2>' + tag('仅供参考') + '</div><p class="text">' +
    x(result.deliverable || '查看当前阶段的下一步建议') + '</p>' +
    (blockers.length ? '<div class="agent-blockers"><b>服务端识别的阻塞</b><ul class="agent-actions">' + blockers.map(item => '<li>' + x(item.message) + '</li>').join('') + '</ul></div>' : '') +
    (result.actions?.length ? '<ul class="agent-actions">' + result.actions.map(action => '<li>' + x(action) + '</li>').join('') + '</ul>' : '') +
    (job.plan.input.review_material && result.human_decision ? '<p>编导取舍　' + x(result.human_decision) + '</p>' : '') +
    '<p class="muted">Agent 建议不会改动确认记录、镜头选版或流程状态。</p>' + show(job.result.response, '查看结构化建议') +
    revisionPanel({job_id:job.id},(result.actions ?? []).map((action,i)=>({path:['actions',i],label:'第 '+(i+1)+' 条建议'}))))
}
function generation(task, args, title, previous) {
  if(previous?.state==='awaiting_query')return recoveryNotice(previous)+button('核对原任务',()=>switchTab('jobs'),'small')
  return button(title, async () => {
    return job(task, previous ? { ...args, retry_of:previous.id } : args)
  }, previous ? 'ghost small' : 'small')
}
function jsonEditor(id, field, data, text, fn) {
  return form(id, label(text, area(field, JSON.stringify(data,null,2),'json')) +
    row(button('保存新版本', el => {
      let value
      try { value = JSON.parse(getForm(el).get(field)) } catch { throw new Error('编辑区不是有效 JSON') }
      return fn(value)
    }, 'small')))
}
function currentStorySection() {
  const artifactType = project.artifacts[focus]?.type
  if (Object.hasOwn(storySections, artifactType)) return artifactType
  return storySection ?? (active(1) ? 'script' : cur('concept') ? 'concept' : 'characters')
}
function storyNavigation(section) {
  return '<nav class="story-navigation" aria-label="创意与剧本内容">' +
    Object.entries(storySections).map(([key,label]) => button(label, () => {
      storySection = key
      focus = ''
      requestAnimationFrame(() => document.getElementById('story-section-'+key)?.focus())
    }, 'small ' + (section === key ? 'active' : 'ghost'), false,
    'id="story-section-'+key+'" aria-pressed="'+(section === key)+'" aria-controls="workspace-panel"')).join('') + '</nav>'
}
function readCast(form) {
  const values = new FormData(form)
  return values.getAll('cast_id').map((character_id,i) => ({
    character_id, name:values.get('name'+i), description:values.get('description'+i), goal:values.get('goal'+i)
  }))
}
function resizeCast(el, removeIndex) {
  const form = el.closest('form')
  const people = readCast(form)
  if (removeIndex === undefined) {
    people.push({character_id:'person_' + Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('')})
  } else if (people.length > 1) people.splice(removeIndex,1)
  form.querySelector('[data-cast]').innerHTML = castFields(people)
  rememberForm(form)
  form.elements.namedItem('name'+Math.min(removeIndex ?? people.length-1,people.length-1))?.focus()
  return false
}
function castFields(people) {
  return people.map((c,i) => '<div class="list-item">' + input('cast_id',c.character_id,'hidden') +
    '<div class="spread"><h3>角色 '+(i+1)+'</h3>' +
    button('移除角色',el=>resizeCast(el,i),'small ghost',people.length===1)+'</div>' +
    label('姓名',input('name'+i,c.name)) + label('身份、外观和关系',area('description'+i,c.description ?? '')) +
    label('动机或叙事作用',area('goal'+i,c.goal ?? ''))+'</div>').join('')
}
function selectionChanges(chosen,cast,selection,goal){
  const changed=!chosen?.cast||chosen.cast!==cast?['角色']:[]
  if(goal==='series_promotion')for(const part of ['analysis','facts']){
    if((chosen?.[part]??null)!==(selection?.[part]??null))changed.push(part==='facts'?'原作事实':'宣推分析')
  }
  return changed
}
function storyPage(section = null, readOnly = false) {
  const pending=kind=>project.artifacts?.[project.pending_reviews?.[kind]]
  const scoped=kind=>cur(kind)?.upstream===cur('brief')?.ref?cur(kind):null
  const idea = pending('concept')??scoped('concept')
  const script = pending('script')??cur('script')
  const board = cur('storyboard')
  const cards = scoped('characters')
  const director = is('director') && !readOnly
  const ops = is('operations')
  const creativeJob = latestJob('creative')
  const creativeRunning = ['queued','running'].includes(creativeJob?.state)
  const creativeRetry = ['failed','awaiting_query'].includes(creativeJob?.state) ? creativeJob : undefined
  const chosenBasis=active(1)?.basis
  const changedParts=active(1)?selectionChanges(chosenBasis,cards?.ref,project.producer_choice,cur('brief')?.data.goal):[]
  const canGenerateConcept = !idea || idea.status === 'returned'||!idea.basis?.cast
  const writerJob = latestJob('writer')
  const writerRunning = ['queued','running'].includes(writerJob?.state)
  const writerRetry = ['failed','awaiting_query'].includes(writerJob?.state) ? writerJob : undefined
  const canGenerateScript = project.active_basis_valid!==false&&(!script || script.status === 'returned' || script.status==='needs_recheck')
  const boardJob = latestJob('storyboard')
  const shotLanguagePattern = /(镜头|景别|机位|运镜|特写|中景|近景|全景|俯拍|仰拍|推镜|拉镜|摇镜|切镜)/
  const dispatch = project.brief_dispatch?.brief_ref === cur('brief')?.ref ? project.brief_dispatch : null
  const characterVersions = Object.values(project.artifacts).filter(item => item.type === 'characters' && item.upstream === cur('brief')?.ref).reverse()
  const producerJob = latestJob('producer', j => producerMatches(j,cur('brief')?.ref))
  const candidate=(project.producer_candidates??[]).findLast(c=>c.status==='current'&&['prepare','roles'].includes(c.intent)&&c.data?.proposed_characters?.length)
  const producerSuggestion = candidate?{id:candidate.id,result:{data:candidate.data}}:project.producer_candidates?null:latestJob('producer', j => j.state === 'succeeded' && ['remote','dashscope'].includes(j.config?.adapter) && producerMatches(j,cur('brief')?.ref) && j.result?.data?.proposed_characters?.length > 0)
  const invalidCharacterName = name => /^(?:主角|角色|人物|女主|男主|person|character)[\s_\-]*[一二两123１２]+$/i.test(String(name ?? '').trim()) || /(?:女性|男性|女人|男人|女孩|男孩|女士|先生)$/.test(String(name ?? '').trim())
  const suggestionNeedsNames = producerSuggestion?.result.data.proposed_characters.some(c => invalidCharacterName(c.name))
  function characterChanges(){
    if(!cards||cards.upstream!==cur('brief')?.ref)
      return button('采用这组角色建议',async()=>{
        const form=document.getElementById('character-cards')
        if(form&&[...form.querySelectorAll('input,textarea')].some(el=>el.value!==el.defaultValue))throw new Error('请先保存未提交的角色编辑。')
        return write('characters',{producer_group:{job_id:producerSuggestion.id,base_ref:cards?.ref??null}})
      },'small',suggestionNeedsNames)
    const labels={name:'姓名',description:'描述',goal:'动机'}
    const fields=producerSuggestion.result.data.proposed_characters.flatMap(c=>{
      const old=cards.data.find(r=>r.character_id===c.character_id)
      return (old?Object.keys(labels).filter(k=>c[k]!==old[k]):['add']).map(k=>{
        const change=old?old.name+' · '+labels[k]+'　'+old[k]+' → '+c[k]:'新增角色 '+c.name
        return '<label><input type="checkbox" data-character-change value="'+x(c.character_id+'/'+k)+'"> '+x(change)+'</label>'
      })
    })
    if(!fields.length)return '<p>当前角色卡已包含这些建议。</p>'
    return '<p>只采用勾选的差异。未列出的角色和字段会保留。</p>'+fields.join('')+
      button('采用选中差异',async el=>{
        const selected=[...el.closest('details').querySelectorAll('[data-character-change]:checked')].map(v=>v.value)
        if(!selected.length)throw new Error('请勾选要采用的角色差异。')
        const form=document.getElementById('character-cards')
        const edited=form&&readCast(form)
        if(edited&&(edited.length!==cards.data.length||edited.some((row,i)=>Object.keys(row).some(k=>row[k]!==cards.data[i][k]))))throw new Error('请先保存编辑中的角色草稿，再核对制片建议。')
        await write('characters',{producer_patch:{base_ref:cards.ref,job_id:producerSuggestion.id,fields:selected}})
        flash('已采用选中的角色差异，原版本保留。')
      },'small',suggestionNeedsNames)
  }
  const applyCharacters = async (data, description) => {
    if (!await confirmAction('将' + description + '保存为新的角色版本。当前已保存的版本会保留；角色编辑框中未保存的修改会被替换。' + (idea ? '已有创意可能依据旧角色，请检查并按需重新生成。' : '') + '继续吗？')) return false
    await write('characters', { data })
    const form = document.getElementById('character-cards')
    if (form) clearFormDraft(form)
    flash('角色已恢复或采用：' + data.map(c => c.name).join('、') + '。')
    requestAnimationFrame(() => document.getElementById('character-editor-heading')?.scrollIntoView({ behavior:'smooth', block:'start' }))
  }
  const dispatchOp=project.operations?.[dispatch?.operation_id]
  const dispatchLabels = { director:'导演 Agent 正在安排任务', producer:'正在整理需求、提取人物并审核文字', characters:'正在保存角色草稿', creative:'创意 Agent 正在生成方向', review:'角色和创意已准备好' }
  const dispatchStatus = dispatch ? card('<h2>创作进度</h2><p class="text">' + x(dispatchOp?.paused && dispatch.status==='running'?'派工已暂停，已发出的请求仍会收取回执。':dispatch.status === 'running' ? (dispatchLabels[dispatch.step] ?? '处理中') : dispatch.status === 'completed' ? (idea ? (idea.status==='pending_review'?'创意已通过文字审核，请选择方向。':idea.status==='approved'?'创意已确认。':'角色和创意已生成，请编导检查后提交运营选择。') : '此前派工已结束，但当前没有可用的创意草稿。请查看任务与用量，确认是否有结果未知的请求。') : '自动派工暂停：' + (dispatch.error ?? '请查看任务状态。')) + '</p>' +
    (dispatch.dispatch_policy==='fixed'?'<p class="muted">程序派工 · 制片整理 → 人物草稿 → 创意与审核</p>':'')+
    (dispatch.status==='running'?operationControl(dispatchOp):'')+
    (director&&dispatch.status==='failed'&&dispatch.handoff?'<p>请核对以下版本后，再按当前选择手动制作。</p>'+
      [['角色',dispatch.handoff.cast,cards?.ref],['原作事实',dispatch.handoff.choice?.facts,project.producer_choice?.facts],
       ['宣推分析',dispatch.handoff.choice?.analysis,project.producer_choice?.analysis],['创意',dispatch.handoff.concept,idea?.ref]]
        .filter(([,before,after])=>(before??null)!==(after??null)).map(([label,before,after])=>'<p>'+x(label+'　原版本 '+(before??'未选')+'　当前 '+(after??'未选'))+'</p>').join(''):'')+
    (dispatch.handoff_changed&&director&&cards?button('核对当前组合并继续创意',()=>job('creative',{handoff_id:dispatch.operation_id}),'primary'):'')+
    (dispatch.status === 'failed' && !dispatch.handoff_changed && director ? button('重试失败步骤', async () => { const choice=await chooseJobModels('dispatch',{retry:true},'重试可能产生模型费用。确认继续吗？',true); if (!choice) return false; await write('brief-dispatch', { ...choice, auto_dispatch:true, retry:true }) }, 'small') : '') +
    (['failed','awaiting_query'].includes(dispatch.status) || (dispatch.status === 'completed' && !idea) ? button('查看任务与用量', () => switchTab('jobs'), 'small') : '')) : ''
  const startDispatch = async () => {
    const choice=await chooseJobModels('dispatch',{dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty'},'将按固定顺序调用制片、审核和创意模型，可能产生文字费用。确认开始吗？',true); if (!choice) return false
    await write('brief-dispatch', { ...choice, auto_dispatch:true, dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty' })
    flash('已按固定顺序开始准备角色与创意。')
  }
  const editor = director && cur('brief') && (cards||dispatch?.status!=='running') ? card('<h2 id="character-editor-heading">'+(script ? '人物设定' : '人物草稿')+'</h2>' +
    (script ? '<p class="muted">当前剧本 '+x(script.ref)+' 使用：'+x(script.data.characters.map(person=>person.name).join('、'))+
      (cards ? '。当前人物设定 '+x(cards.ref)+'。' : '。')+'</p>' : '<p class="muted">检查人物姓名、关系和动机，再供创意和编剧使用。</p>') +
    (cards?.data?.some(c => invalidCharacterName(c.name)) ? '<p class="job-notice">当前角色的姓名包含身份描述，请填写具体姓名并保存，或重新生成角色建议。</p>' : '') +
    (['queued','running'].includes(producerJob?.state) ? '<p class="job-notice">角色建议正在生成，完成后会出现在下方；你仍可查看和恢复历史角色。</p>' : producerJob?.state === 'awaiting_query' ? '<p class="job-notice">上一次角色生成连接中断，结果未知。请先到“任务与用量”查看记录；如决定重新生成，可能重复计费。</p>' + button('查看任务与用量', () => switchTab('jobs'), 'small') : producerJob?.state === 'failed' ? '<p class="job-notice">上一次角色生成失败：' + x(producerJob.error?.message ?? '请查看任务记录。') + '</p>' : '') +
    (cards?.generation_source === 'assistant_draft' ? '<p class="job-notice">以下人物姓名与设定由助手根据当前 Brief 提议，等待你检查；制片模型的请求结果未知。</p>' : '') +
    (runtime.mode === 'mock' ? '<p class="job-notice">当前工作台处于模拟模式，仅支持既有案例的模拟生成。新 Brief 需要真实文字模型才能生成创意。</p>' : '') +
    (director && cur('brief')?.data.goal==='series_promotion'?'<details><summary>下次创意使用的制片依据</summary><p>更换依据只影响下次创作，已选方案保留原版本。</p>'+
      ['facts','analysis'].map(part=>{
        const title=part==='facts'?'原作事实':'宣推分析'
        const selected=project.producer_choice?.[part]??null
        const choose=id=>write('producer-choice',{part,job_id:id,base_ref:selected,brief:cur('brief').ref})
        return '<h4>'+title+'</h4>'+(project.producer_candidates??[]).filter(c=>['prepare',part].includes(c.intent)).map(c=>{
          const data=part==='facts'?c.data?.facts?.map((f,i)=>(c.evidence?.[i]?.reason==='verified'?'':'[待核，不作为事实传递] ')+f.source_quote).join(' · '):c.data?.promotion_analysis?.core_promise
          const action=c.status==='current'?(c.id===selected?'已选':button('使用本版',()=>choose(c.id),'small')):
            c.status==='review_required'?(project.jobs[c.id]?.actor===session.account?
              button('按新规则复审',()=>job('producer',{resume_review:c.id,refresh_review:true}),'small'):'请原执行人按新规则复审'):'来源已失效，请重新准备'
          return data?'<p>'+x(data)+' '+action+'</p>':''
        }).join('')+(selected?button('取消采用',()=>choose(null),'small'):'')+button('重新准备'+title,()=>{
          const prior=latestJob('producer',j=>j.plan.context?.brief===cur('brief').ref&&j.plan.input?.intent===part&&['succeeded','failed'].includes(j.state))
          return job('producer',{intent:part,use_submitted_brief:true,...(prior?{retry_of:prior.id}:{})})
        },'small')
      }).join('')+'</details>':'')+
    (director?[idea,script].filter(i=>i?.status==='pending_review').map(i=>button('撤回送审 '+i.ref,()=>write('withdraw',{ref:i.ref}),'small')).join(''):'')+
    (director&&cards&&idea&&!idea.basis?.cast&&idea.status!=='pending_review'?button('沿用候选并重绑当前角色',async()=>{
      if(await confirmAction('保留 '+idea.ref+' 的正文和原有事实、分析，绑定 '+cards.ref+' 并另存为待送审草稿？'))await write('concept-rebind',{ref:idea.ref,cast:cards.ref,confirmed:true})
    },'small'):'')+
    (active(1)&&!project.active_basis_valid?'<p>原选案的来源或角色依据失效，仅可回看。请重新核对候选并送审。</p>':'')+
    (director&&cards&&changedParts.length&&!creativeRunning&&chosenBasis?.cast?'<p>已选方案保留原版本。'+x(changedParts.map(k=>{const key=k==='角色'?'cast':k==='原作事实'?'facts':'analysis';return k+' '+(chosenBasis?.[key]??'未采用')+' → '+((key==='cast'?cards.ref:project.producer_choice?.[key])??'已撤回')}).join('、'))+'已有变化，新方案需由运营重新选案。</p>'+generation('creative',{},'按当前选择另做创意'):'')+
    (!dispatch && !cards && !idea ? row(button('开始自动派工', startDispatch, 'primary')) : '') +
    '<details' + (cards && !script ? ' open' : '') + '><summary>' + (cards ? '手动修改人物设定' : '手动填写角色（可选）') + '</summary>' + form('character-cards',
    '<p class="muted">至少保留一个角色。配角和画外音可单独填写，是否需要定妆参考取决于实际入画情况。</p>' +
    '<div class="grid" data-cast>' + castFields(cards?.data?.length ? cards.data : [{character_id:'person_1'}]) +
    '</div>' + row(button('添加角色',el=>resizeCast(el),'ghost') + button('保存角色草稿', async el => {
      if (idea && !await confirmAction('保存后会新建人物设定版本。已选创意和已确认剧本仍使用原先的人物内容。需要采用新设定时，请核对并更新创意或剧本。')) return false
      const saved = await write('characters',{data:readCast(el.closest('form'))})
      flash('角色草稿已保存（' + saved.ref + '）')
    }) + button('重新生成角色建议', async () => {
      if (['queued','running'].includes(producerJob?.state)) throw new Error('角色生成正在进行，请先查看任务状态。')
      const args = { intent:'roles',use_submitted_brief:true, ...(producerJob && ['succeeded','failed','superseded','awaiting_query'].includes(producerJob.state) ? { retry_of:producerJob.id } : {}) }
      const result = await job('producer', args)
      if (result?.state === 'succeeded') flash('角色建议已生成，请查看后选择是否采用。')
    }, 'ghost'))) + '</details>' +
    (producerSuggestion ? '<details><summary>查看模型生成的角色建议</summary><p class="muted">基于当前已提交的 Brief，采用前不会改动当前角色。</p>' +
      (suggestionNeedsNames ? '<p class="job-notice">这次建议缺少具体姓名，请重新生成；也可以直接修改上方姓名并保存。</p>' : '') +
      producerSuggestion.result.data.proposed_characters.map(c => '<div class="list-item"><b>' + x(c.name) + '</b><p>' + x(c.description) + '</p><p>' + x(c.goal) + '</p></div>').join('') +
      characterChanges() + '</details>' : '') +
    '<details><summary>选择案例角色</summary><p class="muted">案例是示例素材，并非根据当前 Brief 生成；请先查看再决定是否采用。</p>' +
      form('character-example', label('案例', select('example', [option('', '请选择案例'), option('station', '旧车站案例：阿哲、小林（两名男性）')])) +
      button('应用所选案例', async el => { if (getForm(el).get('example') !== 'station') throw new Error('请先选择案例'); return applyCharacters((await api('/api/sample')).characters, '所选案例') }, 'small')) + '</details>' +
    (characterVersions.length ? '<details><summary>角色历史版本 · ' + characterVersions.length + '</summary><p class="muted">选择之前的版本恢复，恢复会新建一个版本，不会删除原记录。</p>' +
      characterVersions.map(item => '<div class="list-item"><b>' + x(item.ref) + (item.ref === cards?.ref ? ' · 当前版本' : '') + '</b><p>' + x(item.data.map(c => c.name).join('、')) + '</p><small>' + x(new Date(item.at).toLocaleString('zh-CN')) + (item.generation_source === 'assistant_draft' ? ' · 助手建议' : '') + '</small><details><summary>查看人物设定</summary>' + item.data.map(c => '<p><b>' + x(c.name) + '</b>：' + x(c.description) + '；动机：' + x(c.goal) + '</p>').join('') + '</details>' +
        (item.ref !== cards?.ref ? button('恢复此版本', () => applyCharacters(item.data, item.ref), 'small') : '') + '</div>').join('') + '</details>' : '')) : ''
  const characterRevision = director && cards ? revisionPanel({ref:cards.ref},cards.data.flatMap((person,i)=>
    revisionFields([i],[['name','姓名'],['description','外观和关系'],['goal','动机']],person.name))) : ''
  const chosen = active(1) && active(1).artifact_ref === idea?.ref ? active(1).candidate : null
  const conceptCard = (c, index) => '<div class="list-item concept-card"><div class="spread"><h3>' + x(c.title) + '</h3>' + (chosen === c.concept_key ? tag('已选方向') : '') + '</div>' +
    promoNotes('宣推策略',c.strategy,{angle:'切入角度',viewer_expectation:'观众预期',reveal_order:'揭示顺序',emotional_turn:'情绪转折',next_question:'追看问题'})+
    (shotLanguagePattern.test([c.hook,c.conflict,c.turn,c.ending].join(' ')) ? '<p class="job-notice">这个创意包含景别或镜头语言。建议在这里改回剧情描述，镜头安排留到分镜脚本。</p>' : '') +
    [['开场',c.hook],['冲突',c.conflict],['转折',c.turn],['结尾',c.ending]].map(([name,value]) => '<div class="concept-field"><b>' + name + '</b><p class="text">' + x(value) + '</p></div>').join('') +
    (c.alternate_hook ? '<div class="concept-field"><b>备选开场</b><p class="text">'+x(c.alternate_hook)+'</p>'+
      (director && ['draft','returned'].includes(idea.status) ? button('改用这个开场并保存新版',()=>save('concept',{...idea.data,
        concepts:idea.data.concepts.map((v,i)=>i===index ? {...v,hook:v.alternate_hook,alternate_hook:v.hook} : v)}),'small ghost') : '')+'</div>' : '') +
    (c.new_elements?.length ? '<details><summary>新增的情节设定</summary><p class="text">' + c.new_elements.map(x).join('；') + '</p></details>' : '') +
    (ops && idea.status === 'pending_review' ? approve(1,idea,{candidate:c.concept_key},'选为剧本依据') : '') +
    (director && ['draft','returned'].includes(idea.status) ? '<details><summary>修改这个方向</summary>' + form('concept-edit-'+index,
      [['title','标题'],['hook','开场'],['conflict','冲突'],['turn','转折'],['ending','结尾']].map(([key,name]) => label(name, key === 'title' ? input(key,c[key]) : area(key,c[key]))).join('') +
      button('保存创意修改',el => { const f=getForm(el); const revised=idea.data.concepts.map((item,i) => i !== index ? item : {...item, ...Object.fromEntries(['title','hook','conflict','turn','ending'].map(key => [key,String(f.get(key)).trim()]))}); return save('concept',{...idea.data,concepts:revised}) },'small')) + '</details>' : '') + '</div>'
  const conceptList = idea?.data.concepts.map((c,i) => ({c,i})) ?? []
  const chosenItem = conceptList.find(({c}) => c.concept_key === chosen)
  const concepts = chosenItem ? conceptCard(chosenItem.c,chosenItem.i) + '<details><summary>查看其他创意方向</summary><div class="grid">' + conceptList.filter(({c}) => c.concept_key !== chosen).map(({c,i}) => conceptCard(c,i)).join('') + '</div></details>' : '<div class="grid">' + conceptList.map(({c,i}) => conceptCard(c,i)).join('') + '</div>'
  const choice = card(statusHeading('创意方向', idea) + version(idea) + note(idea) +
    '<p class="muted">' + (chosen ? '已选方案是编写完整剧情剧本的依据。' : '写完整剧本前，先比较不同方案的开场、冲突、转折和结尾，由运营选定一个。') + '</p>' +
    (creativeRunning ? generationProgress(creativeJob, '正在生成创意方向') : canGenerateConcept && creativeRetry?.state === 'awaiting_query' ? '<p class="job-notice">创意任务连接中断，结果未知，请到任务与用量查看，避免重复提交。</p>' : canGenerateConcept && creativeRetry ? '<p class="job-notice">创意生成失败：' + x(creativeRetry.error?.message ?? '请查看任务记录。') + '</p>' : '') +
    (idea ? concepts : '<p class="muted">等待编导生成创意候选。</p>') +
    (chosen ? row(button(script ? '查看完整剧情剧本' : '前往剧情剧本', () => {
      storySection = 'script'
      focus = ''
      requestAnimationFrame(() => document.getElementById('story-section-script')?.focus())
    }, 'small primary')) : '') +
    (director && cards && (canGenerateConcept || idea?.status === 'draft') ? row(
      (canGenerateConcept && !creativeRunning ? generation('creative',{},idea ? '按意见重写创意方向' : creativeRetry ? '重新生成创意方向' : '生成创意方向',creativeRetry) : '') +
      (idea?.status === 'draft' ? button('提交运营选择',() => submit(idea),'primary') : '')) : '') +
    (ops && idea?.status === 'pending_review' ? returnBox(1,idea) : '') +
    (director && ['draft','returned'].includes(idea?.status) ? revisionPanel({ref:idea.ref},idea.data.concepts.flatMap((concept,i)=>
      revisionFields(['concepts',i],[['title','标题'],['hook','开场'],['conflict','冲突'],['turn','转折'],['ending','结尾']],concept.title))) : '') + history('concept'))
  const promo = cur('brief')?.data?.goal === 'series_promotion'
  const preview = data => {
    let ms = 0
    const rows = data.shots.map(shot => {
      const start = ms
      ms += shot.duration_ms
      const line = (shot.dialogue ?? []).map(d => voiceLabel(d)+d.text).join(' / ')
      const time = start/1000 + '–' + ms/1000 + ' 秒'
      return {start,end:ms,html:'<p><b>'+x(time+' · '+shot.shot_id)+'</b><br>'+x(shot.action)+
        (line ? '<br>「'+x(line)+'」' : '')+'<br><small>'+x(shot.continuity)+'</small></p>'}
    })
    const render = list => list.map(r => r.html).join('')
    const mapped = boardCurrent && data.shots.length === script?.data.beats.length &&
      data.shots.every((shot,i) => shot.beat_ids?.length === 1 && shot.beat_ids[0] === script.data.beats[i].beat_id)
    return (mapped ? '<p class="job-notice">每段都只对应一镜。请检查是否有跨场闪回、反打或物证插入需要单独拆镜。</p>' : '') +
      '<details><summary>文字预演 · 开头与结尾</summary><p>按整镜展示与时间区间相交的内容，核对台词能否说完。</p>'+
      '<h4>前三秒 · 哪件事让人停下来？</h4>'+render(rows.filter(r => r.start < 3000))+
      '<h4>最后七秒 · 观众还想知道什么？</h4>'+render(rows.filter(r => r.end > ms-7000))+'</details>'
  }
  const opening = script?.data?.beats?.[0]
  const openingPreview = promo && opening ?
    '<div class="list-item"><b>只看开头'+(opening.budget_ms?' · 约 '+x(opening.budget_ms/1000)+' 秒':'')+'</b><p>'+x(opening.action)+'</p>'+
    '<p>听见　'+x([opening.sound,...opening.dialogue.map(line=>line.text)].join(' / '))+'</p>'+
    '<small>不看简介，能从这一刻说出谁遇到了什么麻烦吗？</small></div>' : ''
  const reviewDraft = item => {
    if (!director || !promo || !item) return ''
    const last = latestJob('director', j => j.plan.input?.artifact_refs?.includes(item.ref))
    if (['running','queued'].includes(last?.state)) return generationProgress(last,'导演正在审稿')
    const actions = last?.state === 'succeeded' && last.plan.input.review_material && last.result?.response?.result?.actions
    if (!actions?.length) return generation('director',{ref:item.ref},item.type === 'script' ? '导演审读宣推稿' : '导演审读分镜',
      last && ['failed','awaiting_query'].includes(last.state) ? last : undefined)
    if (!['draft','returned'].includes(item.status)) return ''
    const writing = item.type === 'script'
    if (writing ? active(2) : active(3) || [item.data.keyframes,item.data.references,item.data.production,project.selected]
      .some(m=>Object.keys(m ?? {}).length)) return '<p>已确认或绑定素材，请按导演意见局部修改。</p>'
    const task = writing ? 'writer' : 'storyboard'
    const prior = latestJob(task,j=>j.plan.director_job_id === last.id)
    if (['queued','running'].includes(prior?.state)) return generationProgress(prior,'正在按导演意见改稿')
    return form('director-changes-'+item.type,'<fieldset><legend>选择要采纳的导演意见</legend>' +
      actions.map((a,i)=>'<label class="label-inline"><input type="checkbox" name="advice" value="'+i+'"> '+x(a)+'</label>').join('')+
      '<p class="muted">仅发送勾选项和当前稿。文字审核通过后保存为新草稿，旧稿保留在历史中。</p>'+
      (prior?.error ? '<p class="job-notice">'+x(prior.error.message)+'</p>' : '')+
      button(writing ? '交给编剧修改' : '交给分镜修改',async el=>{
        const action_indexes=getForm(el).getAll('advice').map(Number)
        if (!action_indexes.length) throw new Error('请先勾选要采纳的意见')
        return job(task,{director_job_id:last.id,action_indexes,...(prior ? {retry_of:prior.id} : {})})
      },'small primary')+'</fieldset>')
  }
  const story = card(statusHeading(promo ? '宣推视听稿' : '完整剧情剧本',script) + version(script) + note(script) +
    (writerRunning ? generationProgress(writerJob, '正在生成剧情剧本') : canGenerateScript && writerRetry?.state === 'awaiting_query' ? '<p class="job-notice">剧情剧本生成中断，结果未知。重新生成可能重复计费，请先查看任务记录。</p>' : canGenerateScript && writerRetry ? '<p class="job-notice">剧情剧本生成失败：' + x(writerRetry.error?.message ?? '请查看任务记录。') + '</p>' : '') +
    (promo ? '<p class="job-notice">先看前三秒的冲突，再核对中段的新证据和结尾悬念。段落估时选填。确认后锁定剧情和对白，由分镜安排每组镜头与时长。</p>' :
      '<p class="job-notice">这一步只确认剧情：场景、人物动作、情绪和对白。景别、机位、运镜、镜头时长与承接属于下一步“分镜脚本”。</p>') +
    openingPreview + directorReadback(script) + reviewDraft(script) +
    (script?.data.beats.some(beat => shotLanguagePattern.test(String(beat.scene ?? '') + ' ' + String(beat.action ?? ''))) ? '<p class="job-notice">当前版本包含历史镜头语言。已确认内容不会自动改写；如需规范，请修改剧情剧本并保存新版本，系统会阻止继续提交含镜头语言的剧情。</p>' : '') +
    (script ? '<h3>' + x(script.data.title) + '</h3><p>' + x(script.data.logline) + '</p><div class="list">' +
      script.data.beats.map(beat => '<div class="list-item"><b>' + x(beat.beat_id + ' · ' + beat.scene + (beat.budget_ms ? ' · 约 ' + beat.budget_ms/1000 + ' 秒' : '')) + '</b><p>' + x(beat.action) + '</p>' +
        promoNotes('段落作用与转场',beat.audience_arc,{dramatic_function:'作用',audience_question:'观众疑问',emotional_shift:'情绪变化',transition_intent:'转场意图'})+
        (beat.sound!=null ? '<p>声音　'+x(beat.sound)+'</p><p>观众得知　'+x(beat.reveal)+'</p><small>依据　'+x(beat.source_event)+'</small>' : '') +
        beat.dialogue.map(line => '<p class="muted">' + x(voiceLabel(line) + (script.data.characters.find(c => c.character_id === line.speaker_id)?.name ?? line.speaker_id) + ' · ' + line.text) + '</p>').join('') + '</div>').join('') + '</div>' : !active(1) ? '<p class="muted">运营选定创意后开放剧本。</p>' : !writerRunning && !writerRetry ? '<p class="muted">创意已选定，可以生成完整剧情剧本。</p>' : '') +
    (director && active(1) && (canGenerateScript || script?.status === 'draft') ? row(
      (canGenerateScript && !writerRunning ? generation('writer',{},promo ? (script ? '按意见重写宣推稿' : '生成宣推视听稿') : script ? '按意见重写剧情剧本' : writerRetry ? '重新生成剧情剧本' : '生成完整剧情剧本',writerRetry) : '') +
      (script?.status === 'draft' ? button('提交剧情剧本确认',() => submit(script),'primary') : '')) : '') +
    (director && script && active(1) ? '<details><summary>修改完整剧情剧本</summary><p>这里修改剧情段落和对白，不填写景别、机位或镜头时长。保存后生成新版本' + (active(2) ? '，已确认的剧情和分镜需要重新确认。' : '，提交后由运营确认。') + '</p>' + form('script-edit',
      label('标题',input('title',script.data.title)) + label('一句话简介',area('logline',script.data.logline)) +
      '<div class="grid">' + label('开场钩子',area('hook',script.data.hook)) + label('核心冲突',area('conflict',script.data.conflict)) + label('转折',area('turn',script.data.turn)) + label('结尾',area('ending',script.data.ending)) + '</div>' +
      script.data.beats.map((beat,i) => '<div class="list-item"><h3>第 ' + (i+1) + ' 段</h3>' + label('场景',area('scene'+i,beat.scene)) + label('剧情动作',area('action'+i,beat.action)) +
        (beat.sound!=null ? label('预估秒数（选填，分镜时可调整）',input('budget'+i,beat.budget_ms?beat.budget_ms/1000:'','number')) + label('声音',area('sound'+i,beat.sound)) +
          label('观众得知',area('reveal'+i,beat.reveal)) + label('原作依据',area('source'+i,beat.source_event)) : '') + beat.dialogue.map((line,j) => '<div class="grid">' + (promo ? label('声音来源',select('voice'+i+'_'+j,[option('','未标记',!line.audio_source),...Object.entries(audioSources).map(([k,t])=>option(k,t,line.audio_source===k))])) : '') + label('说话人',select('speaker'+i+'_'+j,script.data.characters.map(c=>option(c.character_id,c.name,line.speaker_id===c.character_id)))) + label('对白',area('line'+i+'_'+j,line.text)) + '</div>').join('') + '</div>').join('') +
      '<label><input type="checkbox" name="independent"> 独立重写，确认全部改写故事正文、动作和对白，只沿用当前①的角色和依据。需重新送审。</label>'+
      button('保存剧情剧本修改',async el => {const f=getForm(el);
        if (active(2) && !await confirmStageChange('保存新版剧本','剧情、分镜、画面、语言素材和成片确认')) return false
        return save('script',{...script.data,title:String(f.get('title')).trim(),logline:String(f.get('logline')).trim(),hook:String(f.get('hook')).trim(),conflict:String(f.get('conflict')).trim(),turn:String(f.get('turn')).trim(),ending:String(f.get('ending')).trim(),beats:script.data.beats.map((beat,i) => ({...beat,...(beat.sound!=null ? {budget_ms:f.get('budget'+i)?Math.round(Number(f.get('budget'+i))*1000):undefined,sound:String(f.get('sound'+i)).trim(),reveal:String(f.get('reveal'+i)).trim(),source_event:String(f.get('source'+i)).trim()} : {}),scene:String(f.get('scene'+i)).trim(),action:String(f.get('action'+i)).trim(),dialogue:beat.dialogue.map((line,j) => ({...line,...(promo ? {audio_source:f.get('voice'+i+'_'+j) || undefined} : {}),speaker_id:String(f.get('speaker'+i+'_'+j)),text:String(f.get('line'+i+'_'+j)).trim()}))}))},{rework:active(2) ? 'story' : undefined,...(f.get('independent')?{independent:{parent:script.ref,approval:active(1).ref,confirmed:true}}:{})})},'small')) + '</details>' : '') +
    (director && script && active(1) ? revisionPanel({ref:script.ref},scriptRevisionFields(script)) : '') +
    (ops && script?.status === 'pending_review' ? row(approve(2,script)) + returnBox(2,script) : '') + history('script'))
  const boardCurrent = board && board.upstream === active(2)?.ref
  const boardRunning = ['queued','running'].includes(boardJob?.state)
  const boardRetry = ['failed','awaiting_query'].includes(boardJob?.state) ? boardJob : undefined
  const conversion = active(2) ? card('<div id="storyboard-conversion"></div>' + '<div class="spread"><h2>分镜脚本</h2>' + tag(board ? board.status : '待转换') + '</div>' +
    (boardCurrent && !boardRunning ? '<div class="completion-notice"><b>✓ 分镜脚本已生成</b><span>已根据当前确认的剧本生成 ' + x(board.data.shots.length) + ' 个视频段。可准备人物、场景和道具参考，检查文字分镜后按段制作视频。</span></div>' : '<p class="muted">完整剧情剧本已经确认。下一步由编导把场景、动作和对白转换为可拍摄的镜头：补充景别、机位、起始画面、结束画面、镜头时长和前后承接。</p>') +
    (board && board.upstream !== active(2).ref ? '<p class="job-notice">以下分镜基于上一版剧本，新确认的剧本尚未转换。请重新转换；旧版分镜会保留在历史记录中。</p>' : '') +
    (['queued','running'].includes(boardJob?.state) ? generationProgress(boardJob, '正在转换分镜脚本') : boardJob?.state === 'awaiting_query' ? '<p class="job-notice">上次分镜生成中断，结果未知；重新生成可能重复计费。</p>' : boardJob?.state === 'failed' ? '<p class="job-notice">分镜转换失败：' + x(boardJob.error?.message ?? '请查看任务记录。') + '</p>' : '') +
    (boardCurrent ? directorReadback(board) + reviewDraft(board) : '') +
    (board ? '<div class="storyboard-script-summary"><p><b>' + x(board.ref) + '</b> · ' + x(boardDurationLabel(board.data.shots,board.data.total_duration_ms)) + '</p>' +
      (promo ? preview(board.data) : '') + '<div class="storyboard-script-shots">' + board.data.shots.map(shot=>'<div><b>'+x(shot.shot_id)+'</b><span>'+x(shot.framing+' · '+shot.duration_ms/1000+' 秒')+'</span><small>'+x(shot.action)+'</small>'+(promo ? '<details><summary>看起幅、运镜和切点</summary><p>'+[shot.purpose,shot.start_state,shot.camera,shot.end_state,shot.continuity].map(x).join('<br>')+'</p></details>' : '')+'</div>').join('')+'</div>' +
      (boardCurrent && !boardRunning ? row(button('检查文字分镜',()=>{shotSection='script';switchTab('shots')},'small primary') + button('选配素材',()=>switchTab('assets'),'small ghost')) : '') : '') +
    (director && !boardRunning && (!boardCurrent || board?.status === 'needs_recheck') ? row(
      generation('storyboard',{},board || boardRetry ? '重新生成分镜脚本' : '生成分镜脚本',boardRetry) +
      (!board ? button('从剧本手动创建分镜',async()=>{await save('storyboard',manualStoryboardDraft(script.data));flash('已从剧本创建分镜草稿')},'small ghost') : '')) : '')) : ''
  const peopleSummary = script || cards ? card('<h2>'+ (script ? '当前剧本使用的人物设定' : '当前人物设定')+'</h2>'+
    '<p class="muted">'+x(script?.ref ?? cards?.ref)+'</p>'+
    '<div class="grid">'+(script?.data.characters ?? cards?.data ?? []).map(person=>'<div class="list-item"><h3>'+x(person.name)+'</h3>'+
      '<p>'+x(person.description)+'</p><small>动机 · '+x(person.goal)+'</small></div>').join('')+'</div>') : ''
  const basisCandidate=project.producer_candidates?.find(c=>c.id===(idea?.basis?idea.basis.facts:project.producer_choice?.facts))
  const prepared=basisCandidate?.data
  const preparation=prepared?.normalized_brief?'<details class="brief-readback"><summary>制片整理 · 查看故事依据与创作建议</summary>'+
    versionField('故事前提',prepared.normalized_brief.premise)+versionField('目标受众',prepared.normalized_brief.audience)+
    versionField('保留悬念',prepared.normalized_brief.ending_constraint)+
    (prepared.facts??[]).map((f,i)=>'<p><b>'+(f.origin==='provided'?(basisCandidate.evidence?.[i]?.reason==='verified'?'原文依据':'待运营核对'):'AI 建议')+'</b>　'+x(f.text??f)+' '+(f.source_quote?'<small>「'+x(f.source_quote)+'」</small>':'')+'</p>').join('')+
    (ops?button('修改创作要求',async()=>{
      if(active(1)&&!await confirmStageChange('修改创作要求','创意、剧本、分镜、画面、语言素材和成片确认'))return false
      switchTab('brief');briefEditing=true
    },'small ghost'):'')+'</details>':''
  const characters = (script || !director ? peopleSummary : '') + dispatchStatus + (script && editor ?
    '<details><summary>修改人物设定</summary>'+editor+characterRevision+'</details>' : editor+characterRevision)
  if (section === 'characters') return characters
  if (section === 'concept') return preparation + choice
  if (section === 'script') return story + conversion
  return characters + preparation + choice + story + conversion
}
const shotFieldLabels = {
  purpose:'剧情目的', scene:'场景', scene_group_id:'场景组 ID', framing:'景别与构图', camera:'机位与运镜', start_state:'起始画面',
  action:'动作', end_state:'结束画面', continuity:'镜间承接', duration_ms:'时长（秒）', location:'场景参考', prop:'道具参考', wardrobe:'服装版本',
}
const issueLabels = {
  identity:'人物身份', wardrobe:'服装造型', action:'动作', continuity:'镜间承接',
  prop:'道具', dialogue:'对白', emotion:'情绪', other:'其他',
}
function shotEditor(board, shot, candidates) {
  const fields = Object.keys(shotFieldLabels).filter(key => Object.hasOwn(shot,key))
  const observations = candidates.flatMap(candidate => (candidate.observations ?? []).map(item =>
    option(item.id, candidate.ref + ' · ' + issueLabels[item.category] + ' · ' + item.actual)))
  const revision = Object.values(project.artifacts).reverse().find(item => item.shot_revision?.shot_id === shot.shot_id)
  const recent = revision ? '<p class="muted">最近修改 · ' + x(revision.ref) + '</p>' +
    Object.entries(revision.shot_revision.changes).map(([key, change]) =>
      '<p class="text"><b>' + x(shotFieldLabels[key]) + '</b><br>' +
      x('原：' + shotFieldValue(key, change.before)) + '<br>' +
      x('新：' + shotFieldValue(key, change.after)) + '</p>').join('') : ''
  return '<details data-disclosure="edit-' + x(shot.shot_id) + '"><summary>修改此镜制作单</summary>' + recent +
    form('shot-edit-' + shot.shot_id, '<div class="grid">' + fields.map(key =>
      label(shotFieldLabels[key], key === 'duration_ms'
        ? '<input name="duration_ms" type="number" min="0.001" step="0.001" value="' + x(shot[key] / 1000) + '">'
        : key === 'scene_group_id' ? input(key, shot[key]) : area(key, shot[key]))).join('') + '</div>' +
      (observations.length ? label('关联问题', select('observation_id', [option('','请选择'), ...observations])) : '') +
      row(button('保存此镜修改', async el => {
        const values = getForm(el)
        const changes = {}
        for (const key of fields) {
          const raw = String(values.get(key) ?? '').trim()
          const next = key === 'duration_ms' ? Math.round(Number(raw) * 1000) : raw
          if (next !== shot[key]) changes[key] = next
        }
        const result = await write('shots/' + encoded(shot.shot_id) + '/edit', {
          board_ref: board.ref, changes, observation_id: values.get('observation_id') || null,
        })
        flash(result.data.keyframes[shot.shot_id] ? '已保存，请确认新版分镜。' : '已保存，请确认新版分镜。严格首帧模式需另选首帧。')
      },'small'))) + revisionPanel({ref:board.ref},revisionFields(['shots',board.data.shots.findIndex(item=>item.shot_id === shot.shot_id)],
      fields.filter(field=>field !== 'scene_group_id').map(field=>[field,shotFieldLabels[field]]))) + '</details>'
}
function shotFieldValue(key, value) {
  if (key === 'wardrobe') return Object.values(value ?? {}).join('、') || '未设置'
  if (key === 'duration_ms') return value / 1000
  return value ?? '未设置'
}
const arrangementFields = [
  ['purpose','剧情作用'],['scene','场景'],['scene_group_id','场景组 ID'],['framing','景别与构图'],['camera','机位与运镜'],
  ['start_state','起始画面'],['action','核心动作'],['end_state','结束画面'],['continuity','与相邻镜头的承接'],
]
const arrangementKeyframeFields = new Set(['scene','framing','start_state'])
function shotLines(shot, script) {
  const beats = new Map(script.beats.map(beat => [beat.beat_id, beat]))
  return shot.beat_ids.flatMap(id => beats.get(id)?.dialogue ?? [])
}
function shotArrangementCard(shot, index, script, board) {
  const keyframe = board.data.keyframes?.[shot.shot_id]
  const people = script.characters.map(person =>
    '<label class="shot-choice"><input type="checkbox" data-field="character_ids" value="' + x(person.character_id) + '"' +
    (shot.character_ids?.includes(person.character_id) ? ' checked' : '') + '> <span>' + x(person.name) + '</span></label>').join('')
  const beats = script.beats.map(beat =>
    '<label class="shot-choice shot-beat-choice"><input type="checkbox" data-field="beat_ids" value="' + x(beat.beat_id) + '"' +
    (shot.beat_ids?.includes(beat.beat_id) ? ' checked' : '') + '> <span><b>' + x(beat.beat_id) + '</b> ' + x(beat.scene) + '</span></label>').join('')
  const lines = shot.dialogue
  return '<article class="shot-arrange-card" data-shot-card data-shot-id="' + x(shot.shot_id) + '">' +
    '<header class="shot-arrange-head"><div><div class="shot-arrange-title"><span class="shot-sequence" data-shot-sequence>镜头 ' + (index + 1) + '</span><code data-shot-id-label>' + x(shot.shot_id) + '</code>' +
    '<span class="shot-duration" data-shot-duration>' + x(shot.duration_ms / 1000) + ' 秒</span></div><p data-shot-summary>' + x(shot.framing + ' · ' + shot.action) + '</p></div>' +
    '<div class="shot-order-actions" aria-label="调整镜头顺序"><button type="button" class="btn small ghost" data-shot-command="up" aria-label="上移镜头 ' + (index + 1) + '">↑ 上移</button>' +
    '<button type="button" class="btn small ghost" data-shot-command="down" aria-label="下移镜头 ' + (index + 1) + '">↓ 下移</button>' +
    '<button type="button" class="btn small danger-ghost" data-shot-command="delete" aria-label="删除镜头 ' + (index + 1) + '">删除</button></div></header>' +
    '<div class="row" data-group-edit></div><div class="shot-card-meta"><span>首帧：' + x(keyframe || '未选（可选）') + '</span><span>出场：' + x(script.characters.filter(person => shot.character_ids?.includes(person.character_id)).map(person => person.name).join('、') || '无人物入画') + '</span><span data-shot-lines>' + (lines.length ? lines.length + ' 句对白' : '无对白') + '</span></div>' +
    '<details data-disclosure="arrange-' + x(shot.shot_id) + '"><summary>编辑镜头内容、人物与剧本段落</summary>' +
      '<div class="shot-field-grid">' + arrangementFields.map(([field, labelText], fieldIndex, values) =>
        label(labelText, field === 'scene_group_id'
          ? '<input data-field="scene_group_id" name="shot_' + x(shot.shot_id) + '_scene_group_id" value="' + x(shot[field] ?? '') + '">'
          : area('shot_' + shot.shot_id + '_' + field, shot[field] ?? '', 'shot-field' + (fieldIndex === values.length - 1 ? ' shot-field-wide' : '')).replace('<textarea ', '<textarea data-field="' + field + '" '))).join('') +
        label('时长（秒）','<input data-field="duration_ms" name="shot_' + x(shot.shot_id) + '_duration_ms" type="number" min="0.001" step="0.1" value="' + x(shot.duration_ms / 1000) + '">') +
      '</div>' +
      '<div class="shot-choice-groups"><fieldset><legend>入画人物（可多选，空镜留空，纯画外音不勾选）</legend><div class="row">' + people + '</div></fieldset>' +
      '<fieldset><legend>对应剧本段落</legend><p class="muted">段落决定本镜能使用的对白。需要改台词时，请回到剧本修改并重新确认。</p><div class="shot-beats">' + beats + '</div></fieldset></div>' +
      '<div class="shot-dialogue-preview" data-shot-dialogue>' + (lines.length ? lines.map(line => '<p><b>' + x(script.characters.find(person => person.character_id === line.speaker_id)?.name ?? line.speaker_id) + '</b> · ' + x(line.text) + '</p>').join('') : '<p class="muted">本镜没有对白。</p>') + '</div>' +
    '</details></article>'
}
function manualStoryboardDraft(script) {
  const count = Math.max(1, script.beats.length)
  const total = cur('brief')?.data.target_duration_ms ?? 24000
  const perShot = Math.max(2000, Math.round(total / count / 1000) * 1000)
  const duration = script.beats.reduce((ms, beat) => ms + (beat.budget_ms ?? perShot), 0)
  return {
    shots: script.beats.map((beat, index) => ({
      shot_id: 'S' + String(index + 1).padStart(2, '0'),
      order: index + 1,
      beat_ids: [beat.beat_id],
      purpose: beat.reveal || beat.emotion || '推进当前剧情',
      character_ids: [...new Set(beat.dialogue.filter(line=>!line.audio_source || line.audio_source==='live').map(line => line.speaker_id))],
      scene: beat.scene,
      scene_group_id: stableSceneGroupId(sceneGroupName(beat.scene) || beat.beat_id),
      framing: '中景',
      camera: '固定机位，9:16 竖屏',
      start_state: beat.action,
      action: beat.action,
      end_state: beat.action,
      continuity: index ? '延续上一镜的人物位置、服装、道具和光线' : '建立人物、空间与关键道具',
      duration_ms: beat.budget_ms ?? perShot,
      dialogue: beat.dialogue,
    })),
    total_duration_ms: duration,
  }
}
function shotArrangement(board, script) {
  const shots = board.data.shots.map(shot => ({ scene_group_id:sceneGroupForShot(shot), ...shot }))
  const maxShotCount = cur('brief')?.data.max_shot_count
  return '<details class="shot-arrangement" data-disclosure="shot-arrangement"><summary><span>编排分镜 · ' + x(boardDurationLabel(shots,board.data.total_duration_ms)) + '</span><small>合并、拆分和调整视频顺序</small></summary>' +
    '<form id="shot-arrangement-form" class="shot-arrangement-form" data-board-ref="' + x(board.ref) + '">' +
      '<textarea hidden name="snapshot" data-shot-snapshot>' + x(JSON.stringify(shots)) + '</textarea>' +
      '<div class="shot-arrangement-toolbar"><div><h3>视频分组</h3><p class="muted">一组生成一条视频。可合并同场景相邻组，或在整秒切镜处拆分，每组 2–45 秒。拆分后请核对起幅、人物和场景素材。' +
      (maxShotCount ? x('Brief 镜头数上限：' + maxShotCount + ' 镜。') : '') + '</p></div>' +
      '<button type="button" class="btn small" data-shot-command="add">＋ 新增视频组</button></div>' +
      '<div class="shot-arrange-list" data-shot-cards>' + shots.map((shot,index) => shotArrangementCard(shot,index,script,board)).join('') + '</div>' +
      '<template data-new-shot-template>' + shotArrangementCard({ shot_id:'NEW', order:shots.length + 1, beat_ids:[], character_ids:[], purpose:'补充镜头', scene:'', framing:'中景', camera:'固定机位，竖屏 9:16', start_state:'', action:'', end_state:'', continuity:'', duration_ms:5000, dialogue:[] }, shots.length, script, board).replace(/data-shot-id="NEW"/, 'data-shot-id=""') + '</template>' +
      '<div class="shot-impact" data-shot-impact role="status" aria-live="polite">展开卡片修改内容，或用上移、下移调整顺序。保存后会生成新的分镜版本。</div>' +
      '<p class="shot-save-note">保存不会覆盖历史分镜、已确认版本或已有成片。改动后会进入新版分镜复核；仅受影响的首帧和视频需要重做。</p>' +
      row('<button type="button" class="btn small primary" data-shot-command="save">保存分镜新版本</button>') +
    '</form></details>'
}
const reuseCaption = ref => {
  const source = project.assets[ref]?.reuse
  return source ? '<small>' + x('沿用《' + source.episode_title + '》 · ' + source.version) + '</small>' : ''
}
function wardrobeControls(board, shot, characters, canEdit = is('director')) {
  const choices = board.data.production?.[shot.shot_id]?.wardrobe ?? {}
  return characters.filter(person => shot.character_ids.includes(person.character_id)).map(person => {
    const id = person.character_id
    const current = project.wardrobes?.[choices[id]]
    const versions = Object.values(project.wardrobes ?? {}).filter(version => version.character_id === id)
    const path = 'shots/' + encoded(shot.shot_id)
    return '<details data-disclosure="wardrobe-' + x(shot.shot_id + '-' + id) + '"><summary>' + x(person.name + '服装 · ' + (current?.ref ?? '可选')) + '</summary>' +
      (current ? '<p class="text">' + x(current.description) + '</p>' +
        (current.source ? '<small>' + x('来源《' + current.source.episode_title + '》 · ' + current.source.version) + '</small>' : '') : '') +
      (canEdit ? form('wardrobe-' + shot.shot_id + '-' + id,
        (versions.length ? label('服装版本', select('version', [option('', '请选择'), ...versions.map(v => option(v.ref, v.ref + ' · ' + v.description, current?.ref === v.ref))])) +
          button('应用到此镜', async el => {
            const version = getForm(el).get('version')
            if (!version) throw new Error('请选择服装版本')
            await write(path + '/edit', { board_ref: board.ref, changes: { wardrobe: { [id]: version } } })
            flash('已为 '+shot.shot_id+' 应用 '+person.name+' 服装：'+version)
          },'small') : '') +
        label('新服装描述', area('description', current?.description ?? '')) +
        button('另存服装版本并应用到此镜', async el => {
          const result=await write(path + '/wardrobe', {
            board_ref: board.ref, character_id: id, description: getForm(el).get('description'),
          })
          flash('已保存并应用 '+person.name+' 新服装：'+(result?.ref ?? '完成'))
        }, 'small')) : '') + '</details>'
  }).join('')
}
function candidateIssues(asset, canEdit = is('director')) {
  const marks = (asset.observations ?? []).map(item => '<li class="text">' +
    button((item.start_ms / 1000).toFixed(2) + '–' + (item.end_ms / 1000).toFixed(2) + ' 秒', el => {
      const player = el.closest('.shot-candidate').querySelector('video')
      player.currentTime = item.start_ms / 1000
      player.focus()
      return false
    }, 'small ghost') + ' ' + x(issueLabels[item.category]) + '<br>预期：' + x(item.expected) + '<br>实际：' + x(item.actual) + '</li>').join('')
  const editor = canEdit ? form('issue-' + asset.ref, label('问题类型', select('category',
    Object.entries(issueLabels).map(([key,value]) => option(key,value)))) + '<div class="grid shot-times">' +
    label('开始（秒）','<input name="start" type="number" min="0" step="0.001">') +
    label('结束（秒）','<input name="end" type="number" min="0" step="0.001">') + '</div>' +
    label('预期表现', area('expected','')) + label('实际表现', area('actual','')) +
    button('保存问题', async el => {
      const values = getForm(el)
      if (!values.get('start') || !values.get('end')) throw new Error('请填写标注的开始和结束时间')
      await write('shots/' + encoded(asset.shot_id) + '/observations', {
        ref: asset.ref, category: values.get('category'),
        start_ms: Math.round(Number(values.get('start')) * 1000), end_ms: Math.round(Number(values.get('end')) * 1000),
        expected: values.get('expected'), actual: values.get('actual'),
      })
      flash('已保存此候选的问题')
    }, 'small')) : ''
  return marks || editor ? '<details data-disclosure="issues-' + x(asset.ref) + '"><summary>问题标注' +
    (marks ? ' · ' + asset.observations.length : '') + '</summary>' + (marks ? '<ul class="shot-issues">' + marks + '</ul>' : '') + editor + '</details>' : ''
}
function characterReferenceState(characterId) {
  const job = latestJob('reference', j => !j.plan.prompt_only && j.plan.character_id === characterId)
  let status = ''
  if (['queued','running'].includes(job?.state)) status = generationProgress(job, '人物参考图生成中')
  else if (job?.state === 'awaiting_query') status = '<p class="job-notice">上次生图连接中断，结果未知，请在任务与用量核对原任务。</p>'
  else if (job?.state === 'failed') status = '<p class="job-notice">人物参考图生成失败：' + x(job.error?.message ?? '请查看任务记录。') + '</p>'
  else if (job?.state === 'superseded') status = '<p class="job-notice">生成期间项目内容发生变化，本次图片为历史结果，请检查后再选用。</p>'
  else if (job?.state === 'succeeded' && job.config?.adapter === 'mock') status = '<p class="job-notice">⚠ 已生成模拟占位图。它只用于流程测试，不作为真实人物参考或成片质量依据；真实素材需在百炼模式重新生成。</p>'
  return status
}
function characterReferenceCandidates(characterId, board = cur('storyboard')) {
  const current = board?.data.references?.[characterId]
  return Object.values(project.assets).filter(asset=>asset.kind === 'image' && (
    asset.ref === current || asset.character_id === characterId ||
    (project.jobs[asset.job_id]?.plan.task === 'reference' && project.jobs[asset.job_id].plan.character_id === characterId) ||
    (asset.reuse?.kind === 'character' && asset.reuse.character_id === characterId)
  ))
}
function characterReferenceLabel(person, asset) {
  return materialImageLabel(asset,person.name)
}
function materialImageLabel(asset, title) {
  return title+' · '+(assetIsMock(asset) ? '模拟占位图 · ' : '')+(asset.filename ? asset.filename+' · ' : '')+asset.ref
}
function materialAssetTab(asset) {
  const task = project.jobs[asset.job_id]?.plan.task
  if (asset.reference_kind === 'prop' || asset.reuse?.kind === 'prop' || task === 'prop_reference') return 'props'
  if (['location','layout'].includes(asset.reference_kind) || asset.reuse?.kind === 'location' ||
    ['location_reference','location_view','blocking_plan','layout_render'].includes(task)) return 'scenes'
  const bindings = Object.values(cur('storyboard')?.data.production ?? {})
  if (bindings.some(binding=>binding.prop === asset.ref || Object.values(binding.props ?? {}).includes(asset.ref))) return 'props'
  if (bindings.some(binding=>binding.location === asset.ref || binding.layout === asset.ref)) return 'scenes'
  return 'characters'
}
function sceneImageLabel(asset) {
  const task = project.jobs[asset.job_id]?.plan.task
  const title = ({primary:'场景主视角',overhead:'俯视场景图',entrance:'进门视角',reverse:'反向视角',left:'左侧视角',right:'右侧视角'}[asset.scene_view_role]) ??
    (task === 'blocking_plan' ? '本镜调度图' : asset.reference_kind === 'layout' ? '技术俯视坐标图' : '场景主视角')
  return materialImageLabel(asset,title)
}
function propImageLabel(asset) {
  const plan = latestJob('prop_plan',job=>job.state === 'succeeded'&&job.plan.context?.board===cur('storyboard')?.ref&&job.plan.context?.check2===active(2)?.ref)
  const props = plan?.result?.data?.props ?? plan?.result?.response?.result?.props ?? []
  const prop = props.find(item=>item.prop_id === propIdForAsset(asset.ref))
  return materialImageLabel(asset,[prop?.name??'道具图',asset.prop_view].filter(Boolean).join(' · '))
}
function characterFeedbackChoices() {
  const board = cur('storyboard')
  const people = project.artifacts[active(2)?.artifact_ref]?.data.characters ?? []
  const choices = new Map()
  for (const person of people) {
    const bound = board?.data.references?.[person.character_id]
    for (const asset of characterReferenceCandidates(person.character_id,board)) {
      const entry = choices.get(asset.ref) ?? { asset, names:[], bound:false }
      entry.names.push(person.name)
      entry.bound ||= asset.ref === bound
      choices.set(asset.ref,entry)
    }
  }
  return [...choices.values()].sort((a,b)=>Number(b.bound)-Number(a.bound)).map(entry=>({
    ref:entry.asset.ref,
    label:characterReferenceLabel({name:entry.names.join('、')},entry.asset)+(entry.bound ? ' · 已绑定' : ''),
  }))
}
function updateCharacterReferences() {
  if (view !== 'project' || tab !== 'assets') return
  for (const node of root.querySelectorAll('[data-character-result]')) {
    const characterId = node.dataset.characterResult
    const html = characterReferenceState(characterId)
    if (node.innerHTML !== html) node.innerHTML = html
    const picker = node.closest('[data-character-card]')?.querySelector('select[name="asset"]')
    if (!picker) continue
    const known = new Set([...picker.options].map(option => option.value))
    const person = project.artifacts[active(2)?.artifact_ref]?.data.characters.find(item=>item.character_id === characterId)
    if (person) for (const asset of characterReferenceCandidates(characterId)) {
      if (!known.has(asset.ref)) picker.add(new Option(characterReferenceLabel(person,asset),asset.ref))
    }
  }
  updateGenerationClocks()
}
function assetPreparation(board = cur('storyboard'), script = project.artifacts[active(2)?.artifact_ref]) {
  const propPlanJob = latestJob('prop_plan', job => job.state === 'succeeded'&&job.plan.context?.board===board?.ref&&job.plan.context?.check2===active(2)?.ref)
  const propPlanData = propPlanJob?.result?.data ?? propPlanJob?.result?.response?.result
  const independentProps = (propPlanData?.props ?? []).filter(prop => prop.needs_generation)
  const people = script?.data.characters ?? [], shots = board?.data.shots ?? []
  const visible = new Set(shots.flatMap(shot=>shot.character_ids ?? []))
  const onScreen = people.filter(person=>visible.has(person.character_id))
  const characterCount = onScreen.filter(person => board?.data.references?.[person.character_id]).length
  const sceneCount = shots.filter(shot => board?.data.production?.[shot.shot_id]?.location).length
  const propCount = independentProps.filter(prop => shots.some(shot => boundPropReference(shot.shot_id,prop.prop_id))).length
  const ready = Boolean(board && script && shots.length && propPlanData &&
    characterCount === onScreen.length && sceneCount === shots.length && propCount === independentProps.length)
  return { propPlanJob, propPlanData, independentProps, characterCount, sceneCount, propCount, ready, onScreen }
}
function assetsPage(readOnly = false, feedbackTargets = new Map()) {
  const board = cur('storyboard'), script = project.artifacts[active(2)?.artifact_ref], director = is('director') && !readOnly
  if (!board || !script) return card('<h2>素材</h2><p class="muted">确认剧情剧本并转换成分镜脚本后，在这里制作和选择人物、场景、道具与调度图。</p>' + button(!script ? '去确认剧情剧本' : '去转换分镜脚本',() => switchTab(!script ? 'story' : 'shots'),'small'))
  if (!['characters','scenes','props'].includes(assetTab)) assetTab = 'characters'
  const registerImages = (section, items, labelFor, bound = '') => {
    if (assetTab !== section) return
    for (const asset of items) {
      if (asset?.kind !== 'image') continue
      const previous = feedbackTargets.get(asset.ref)
      feedbackTargets.set(asset.ref,{ label:labelFor(asset), bound:previous?.bound || asset.ref === bound })
    }
  }
  if (assetTab === 'characters') {
    for (const choice of characterFeedbackChoices()) feedbackTargets.set(choice.ref,{label:choice.label})
  }
  const images = Object.values(project.assets).filter(a => a.kind === 'image' && a.purpose === 'reference')
  const promptEditor = readOnly ? () => '' : promptPlanEditor
  const preparation = assetPreparation(board,script)
  const {onScreen} = preparation
  const unseen = script.data.characters.filter(person=>!onScreen.includes(person))
  const roles = script.data.characters.map(person => {
    if (!onScreen.includes(person) && !board.data.references?.[person.character_id]) return ''
    const current = board.data.references?.[person.character_id]
    const previous = latestJob('reference', j => !j.plan.prompt_only && j.plan.character_id === person.character_id)
    const promptAttempt = latestJob('reference', j => j.plan.prompt_only && j.plan.character_id === person.character_id)
    const layout = promptAttempt ? promptAttempt.plan.input?.portrait_layout || 'three' : 'four'
    const candidates = characterReferenceCandidates(person.character_id,board)
    return '<div class="list-item" data-character-card="' + x(person.character_id) + '"><h3>' + x(person.name) + '</h3><p>' + x(person.description) + '</p>' +
      '<div data-character-result="' + x(person.character_id) + '">' + characterReferenceState(person.character_id) + '</div>' +
      (director ? '<div class="asset-primary-actions">'+'<label>下次定妆版式<select data-portrait-layout><option value="four"'+(layout==='four'?' selected':'')+'>四视图 · 胸像、正面、侧面、背面</option><option value="three"'+(layout==='three'?' selected':'')+'>三栏 · 正身、正脸、背面</option></select></label>'+preparePromptButton('reference',el=>({character_id:person.character_id,portrait_layout:el.closest('[data-character-card]').querySelector('[data-portrait-layout]').value}),'生图','人物',{label:(promptAttempt?'更新':'准备')+'人物提示词',className:promptAttempt?'small ghost':'small primary'})+'</div>' : '') +
      previewPanel(taskPreviewKey('reference',{character_id:person.character_id})) + promptEditor('reference',{character_id:person.character_id}) +
      form('asset-person-' + person.character_id,
        '<p class="muted">' + (current ? '已绑定版本 · ' + x(current) : '尚未绑定人物参考图') + '</p>' +
        imagePicker('asset',current,candidates,previous?.result?.asset_ref,{
          linkOriginal:true,fieldLabel:'人物参考版本',labelFor:asset=>characterReferenceLabel(person,asset),
        }) +
        (director ? button('保存人物选版',async el=>{
          const ref=getForm(el).get('asset')
          if(!ref) throw new Error('请先选择人物参考图')
          if (ref === current) return false
          if (assetIsMock(project.assets[ref]) && !await confirmAction('这是模拟占位图，只用于流程测试，不能作为真实人物参考。仍要保存吗？',{title:'保存模拟占位图？',confirmLabel:'仍然保存'})) return false
          await write('characters/'+encoded(person.character_id)+'/reference',{board_ref:board.ref,ref})
          flash('已保存 '+person.name+' 的人物参考：'+ref)
        },'small',!candidates.some(asset=>asset.ref !== current) || Boolean(current),'data-save-character-reference') +
        (current ? button('解除人物绑定',async()=>{
          if (!await confirmAction('解除绑定会清除新版分镜中该角色相关的首帧选版，已有图片保留。继续吗？')) return false
          await write('characters/'+encoded(person.character_id)+'/reference',{board_ref:board.ref,ref:null})
        },'small ghost') : '') +
        label('上传人物参考','<input type="file" name="image" accept="image/png,image/jpeg,image/webp">') + button('上传并选用',async el=>{const ref=(await fileUpload(el,'image','reference',{character_id:person.character_id})).ref;await write('characters/'+encoded(person.character_id)+'/reference',{board_ref:board.ref,ref});flash('已上传并选用 '+person.name+' 的人物参考：'+ref)},'small') : '')) + '</div>'
  }).join('')
  const sceneGroups = new Map()
  for (const shot of board.data.shots) {
    const group = sceneGroupForShot(shot)
    if (!sceneGroups.has(group)) sceneGroups.set(group, [])
    sceneGroups.get(group).push(shot)
  }
  const propAttempt = latestJob('prop_plan',j=>j.plan.context?.board===board?.ref)
  const { propPlanJob, propPlanData, independentProps, characterCount, sceneCount, propCount } = preparation
  const plannedProps = propPlanData?.props ?? []
  const fixedProps = plannedProps.filter(prop => !prop.needs_generation)
  const propAnalysis = director ? form('prop-ai-analysis',
    label(propPlanJob ? '用自然语言修改道具分类' : '让 AI 从剧本中整理道具', area('instruction', propPlanJob
      ? '保持已经正确的道具和使用镜头，只修改：'
      : '根据已确认剧情剧本和全部分镜，整理唯一剧情道具。只依据人物动作、对白、持物和道具状态变化判断，不得从场景固定陈设反推不存在的剧情道具。场景固定陈设标记为不生成；手持物、特写物、状态变化物和跨镜复用道具标记为需要生成。同一实物只列一次。按组内时间检查可见面和变化，注明哪些表面需配图、哪些用文字足够。写明外形与材质，并为每个道具只选择真正需要独立参考的镜头：特写、手持、触碰、状态变化或识别关键镜头；不要因为同一场景就绑定全部镜头。')) +
    '<div class="asset-primary-actions">'+button(propPlanJob?'按修改意见重新分析':'AI 分析道具',async el=>{
      const instruction=String(getForm(el).get('instruction') ?? '').trim()
      if(!instruction) throw new Error('请说明道具分析要求或修改意见')
      showInlineActionProgress(el,'正在分析剧情道具','美术 Agent 正在从剧本和分镜整理唯一道具及使用镜头。')
      try { await job('prop_plan',{shot_id:board.data.shots[0].shot_id,task_request:instruction,...(propAttempt?{retry_of:propAttempt.id}:{})}) }
      finally { clearInlineActionProgress() }
    },'small primary')+'</div>') : ''
  const propGenerationPrompt = prop => '生成「'+prop.name+'」的通用道具参考图。外观依据：'+prop.description+
    '。从以上描述提取稳定外观，保留道具的真实数量、形状、比例、材质、颜色和识别标记。同一条目如果是一组配套实物，在同一画面显示整组。某镜的盛装内容、使用动作、人物和桌面摆放由具体分镜处理。指定视图时，只呈现该面实际可见的标记；如果道具本身是食物或饮品，保留其自身外观。使用干净背景，不出现手部、无关物品，不要拼贴、分屏或多阶段状态对比。'
  const propCards = independentProps.map(prop => {
    const previous = latestJob('prop_reference', job => !job.plan.prompt_only && job.plan.input?.prop_id === prop.prop_id)
    const promptAttempt = latestJob('prop_reference', job => job.plan.prompt_only && job.plan.input?.prop_id === prop.prop_id)
    const candidates = Object.values(project.assets).filter(asset => asset.kind === 'image' && asset.reference_kind === 'prop' && (
      asset.prop_id === prop.prop_id || (asset.job_id && project.jobs[asset.job_id]?.plan.input?.prop_id === prop.prop_id)
    ))
    const allShotIds = board.data.shots.map(shot => shot.shot_id)
    const boundShotIds = allShotIds.filter(id => boundPropReference(id,prop.prop_id))
    const defaultTargetIds = boundShotIds.length ? boundShotIds : prop.shot_ids
    const current = boundShotIds.map(id => boundPropReference(id,prop.prop_id)).find(Boolean) || ''
    const propPicker = imagePicker('asset',current,candidates,previous?.result?.asset_ref,{
      fieldLabel:'选用道具图',linkOriginal:true,labelFor:propImageLabel,
    })
    registerImages('props',candidates,propImageLabel,current)
    const generationRequest = propGenerationPrompt(prop)
    const request = {prop_plan_job_id:propPlanJob.id,shot_id:prop.shot_ids[0],prop_id:prop.prop_id,prop_shot_ids:prop.shot_ids,task_request:generationRequest}
    const bind = async el => {
      const targetShotIds = getForm(el).getAll('target_shot')
      if(!targetShotIds.length) throw new Error('请至少选择一个需要绑定该道具的镜头')
      const asset = getForm(el).get('asset') || current || previous?.result?.asset_ref || candidates[0]?.ref
      if(!asset) throw new Error('请先选择要绑定的道具图')
      const production = { ...board.data.production }
      for (const shotId of allShotIds) production[shotId] = targetShotIds.includes(shotId)
        ? withPropBinding(production[shotId],prop.prop_id,asset)
        : withoutPropBinding(production[shotId],prop.prop_id)
      await save('storyboard', { ...board.data, production })
      flash('“'+prop.name+'”已绑定到 '+targetShotIds.length+' 个分镜：'+targetShotIds.join('、'))
    }
    const targetChoices = board.data.shots.map(shot => '<label class="prop-target-option"><input type="checkbox" name="target_shot" value="'+x(shot.shot_id)+'"'+(defaultTargetIds.includes(shot.shot_id)?' checked':'')+'> <span><b>'+x(shot.shot_id)+'</b><small>'+x(shot.framing)+' · '+x(shot.action)+'</small></span></label>').join('')
    if (readOnly) return '<article class="prop-plan-card" data-asset-prop="'+x(prop.prop_id)+'"><h3>'+x(prop.name)+'</h3><p class="text">'+x(prop.description)+'</p>' +
      '<p class="muted">'+x(boundShotIds.length ? '已绑定镜头：'+boundShotIds.join('、') : '暂无已绑定镜头。')+'</p>' +
      propPicker+'</article>'
    return '<article class="prop-plan-card" data-asset-prop="'+x(prop.prop_id)+'"><div class="spread"><div><h3>'+x(prop.name)+'</h3><p>'+x(prop.description)+'</p><small>Agent 建议参考镜头：'+x(prop.shot_ids.join('、'))+'</small></div>'+tag(previous?.state ?? 'draft')+'</div>' +
      (['queued','running'].includes(previous?.state) ? generationProgress(previous,'道具图生成中') : '') +
      (previous?.state === 'failed' || previous?.state === 'awaiting_query' ? '<p class="job-notice">上次生成'+x(previous.state === 'failed' ? '失败：' : '结果未知，请先查询任务。')+x(previous.error?.message ?? '')+'</p>' : '') +
      form('prop-plan-prompt-'+prop.prop_id,label('道具生成要求（可手动编辑）',area('description',generationRequest)) +
        label('视图或状态（默认生成主图）',input('prop_view',promptAttempt?.plan.input.prop_view??''))+
        label('补图依据',select('master_ref',[option('','独立设计主图'),...candidates.map(a=>option(a.ref,(a.prop_view||'主图')+' · '+a.ref,promptAttempt?.plan.input.master_ref===a.ref))]))+
        '<div class="asset-primary-actions">'+preparePromptButton('prop_reference',el=>({...request,prop_view:getForm(el).get('prop_view'),master_ref:getForm(el).get('master_ref'),task_request:getForm(el).get('description')}),'生图','道具',{label:(promptAttempt?'更新':'准备')+'道具提示词',className:'small primary'})+'</div>') +
      promptPlanEditor('prop_reference',{shot_id:request.shot_id,prop_id:prop.prop_id}) +
      propViewsPanel(board,prop,candidates) +
      form('prop-plan-bind-'+prop.prop_id,
        '<div class="prop-binding-summary"><div><b>Agent 建议 '+prop.shot_ids.length+' 个镜头 · 当前已绑定 '+boundShotIds.length+' 个</b><p class="muted">只勾选真正需要这张道具参考的镜头：道具特写、手持、状态变化或视觉识别关键镜头；背景里顺带出现不一定要绑定。</p></div><span class="tag '+(boundShotIds.length?'approved':'')+'">'+(boundShotIds.length?'已设置':'未绑定')+'</span></div>' +
        '<details class="prop-target-picker" open><summary>选择要绑定的镜头 · '+allShotIds.length+' 个分镜</summary><div class="prop-target-list">'+targetChoices+'</div></details>' +
        propPicker + button('确认绑定到所选镜头',bind,'small primary') +
        label('或上传道具图','<input type="file" name="image" accept="image/png,image/jpeg,image/webp">') +
        button('上传并绑定到所选镜头',async el=>{const targetShotIds=getForm(el).getAll('target_shot');if(!targetShotIds.length)throw new Error('请至少选择一个需要绑定该道具的镜头');const ref=(await fileUpload(el,'image','reference',{reference_kind:'prop',prop_id:prop.prop_id})).ref;const production={...board.data.production};for(const shotId of allShotIds)production[shotId]=targetShotIds.includes(shotId)?withPropBinding(production[shotId],prop.prop_id,ref):withoutPropBinding(production[shotId],prop.prop_id);await save('storyboard',{...board.data,production});flash('“'+prop.name+'”已上传并绑定到 '+targetShotIds.join('、'))},'small') +
        button('去分镜和画面核对',()=>switchTab('shots'),'small ghost')) +
      previewPanel(taskPreviewKey('prop_reference',request)) +
      '</article>'
  }).join('')
  const legacyProps = assetTab === 'props' ? Object.values(project.assets).filter(asset=>asset.kind === 'image' &&
    materialAssetTab(asset) === 'props' && !feedbackTargets.has(asset.ref)) : []
  const boundPropRefs = board.data.shots.flatMap(shot=>boundPropReferences(shot.shot_id))
  const legacyPropRef = boundPropRefs.find(ref=>legacyProps.some(asset=>asset.ref === ref)) ?? legacyProps[0]?.ref
  registerImages('props',legacyProps,propImageLabel,boundPropRefs.includes(legacyPropRef) ? legacyPropRef : '')
  const legacyPropPanel = legacyProps.length ? card('<h2>已有道具图片</h2>'+
    imagePicker('legacy_prop',legacyPropRef,legacyProps,'',{fieldLabel:'查看已有道具图',linkOriginal:true,labelFor:propImageLabel})) : ''
  const propPanel = (propPlanJob
    ? card('<h2>道具清单</h2><p class="muted">美术 Agent 已根据剧本和分镜整理唯一道具。场景固定物不重复生成，只有独立剧情道具需要制作。</p>' +
        (fixedProps.length?'<details open><summary>已包含在场景中 · '+fixedProps.length+'</summary><div class="prop-chip-list">'+fixedProps.map(prop=>'<span>'+x(prop.name)+'</span>').join('')+'</div></details>':'') +
        (independentProps.length?'<div class="prop-plan-list">'+propCards+'</div>':'<p class="job-notice">当前没有需要单独生成的道具。</p>') +
        (readOnly ? '' : revisionPanel({job_id:propPlanJob.id},plannedProps.flatMap((prop,i)=>revisionFields(['props',i],[['name','名称'],['description','描述']],prop.name)))) +
        (propAnalysis ? '<details class="asset-advanced"><summary><b>修改道具清单</b><span>用自然语言补充或调整分类</span></summary><div class="asset-advanced-body">'+propAnalysis+'</div></details>' : ''))
    : card('<h2>道具清单</h2><p class="job-notice">还没有道具分析结果。无需先生成场景布局，AI 会直接读取已确认剧本和分镜整理道具。</p>' +
        (['queued','running'].includes(propAttempt?.state) ? generationProgress(propAttempt,'正在分析剧情道具') : '') +
        (propAttempt && ['failed','awaiting_query'].includes(propAttempt.state) ? '<p class="job-notice">上次道具分析失败：'+x(propAttempt.error?.message ?? '请查看任务记录。')+'</p>' : '') + propAnalysis)) + legacyPropPanel
  const sceneGroupLeads = []
  const seenSceneGroups = new Set()
  for (const shot of board.data.shots) {
    const group = sceneGroupForShot(shot)
    if (!seenSceneGroups.has(group)) {
      seenSceneGroups.add(group)
      sceneGroupLeads.push(shot)
    }
  }
  const shownShots = assetTab === 'scenes' ? sceneGroupLeads : board.data.shots
  const locations = shownShots.map(shot => {
    const selected = board.data.production?.[shot.shot_id] ?? {}
    const scenePrimaryRef = selected.location || ''
    const shotSceneGroup = sceneGroupForShot(shot)
    const sceneMembers = board.data.shots.filter(candidate => sceneGroupForShot(candidate) === shotSceneGroup)
    const viewPlan = suggestSceneViews(sceneMembers)
    const sceneSlotCount = 1 + Number(viewPlan.needsOverhead) + Number(viewPlan.needsEntrance) + Number(viewPlan.needsReverse)
    const shotSceneGroupSize = sceneMembers.length
    const allLayoutAssets=images.filter(a=>a.reference_kind==='layout' && a.scene_group_id===shotSceneGroup && a.layout_spec?.confirmed)
    const latestLayoutPlan=latestJob('layout_plan',j=>j.state==='succeeded' && j.plan.input?.layout_context?.scene_group_id===shotSceneGroup)
    const latestLayoutAttempt=latestJob('layout_plan',j=>j.plan.input?.layout_context?.scene_group_id===shotSceneGroup)
    const layoutTaskRunning=Boolean(latestLayoutAttempt && ['queued','running'].includes(latestLayoutAttempt.state))
    const layoutPlan=latestLayoutPlan?.result?.data?.layout ?? latestLayoutPlan?.result?.response?.result?.layout
    const layoutPlanPrimaryRef=latestLayoutPlan?.plan?.input?.layout_context?.primary_view?.asset_ref ?? null
    const layoutPlanIssues=latestLayoutPlan?.result?.response?.issues ?? []
    const layoutCameraConflict=layoutPlanIssues.some(issue=>issue.code==='camera_target_conflict')
    const layoutReviewIssues=layoutPlanIssues.filter(issue=>['conflicting_input','continuity_risk'].includes(issue.code))
    const layoutClearanceMissing=Boolean(layoutPlan && !(Array.isArray(layoutPlan.clearance_zones) && layoutPlan.clearance_zones.length))
    const layoutPlanCalibrated=Boolean(layoutPlan && latestLayoutPlan?.vision_calibrated === true && layoutPlanPrimaryRef===scenePrimaryRef && !layoutCameraConflict &&
      Array.isArray(layoutPlan.clearance_zones) && layoutPlan.clearance_zones.length > 0)
    const layoutAssets=allLayoutAssets.filter(asset=>layoutIsCalibrated(asset,scenePrimaryRef))
    const calibratedLayoutRef=layoutAssets.some(asset=>asset.ref===selected.layout) ? selected.layout : ''
    const waitingForAutomaticLayout=Boolean(!layoutTaskRunning && viewPlan.needsTechnicalLayout && layoutPlanCalibrated && !allLayoutAssets.some(asset=>asset.layout_plan_job_id===latestLayoutPlan.id))
    const automaticLayoutRequest='读取随本次请求提供的主视觉图片，以画面像素中的门、柜台、纸箱、通道、遮挡和左右关系为事实源，再结合已确认剧本与分镜补足画外空间。不得另造房间，不得重复规划剧情道具；所有机位朝向必须符合 N=+y、S=-y、E=+x、W=-x。'
    const layoutSummary=layoutPlan ? '<div class="scene-layout-summary"><b>AI 空间方案摘要</b><span>固定物：'+x(layoutPlan.objects.map(object=>object.name).join('、'))+'</span><span>服务/通行净空：'+x(layoutPlan.clearance_zones?.map(zone=>zone.name).join('、') || '缺失')+'</span><span>镜头机位：'+x(layoutPlan.shots.length)+' 个</span><small>'+x(layoutPlan.room.note)+'</small></div>'+show(layoutPlan,'查看完整结构化布局') : ''
    const aiLayoutForm=director ? form('layout-ai-'+shot.shot_id,
      (!layoutPlanCalibrated ? '<p class="muted">无需填写坐标或修改说明。点击下方按钮后，视觉模型会直接读取主视角 '+x(scenePrimaryRef || '未选择')+' 并自动生成可核对的布局。</p>' : '') +
      (layoutPlanCalibrated ? label('布局修改要求（可选，留空则按主视觉重新核对）',area('instruction','')) : '<details class="asset-advanced"><summary><b>补充说明（可选）</b><span>有额外要求时才填写</span></summary><div class="asset-advanced-body">'+label('额外要求',area('instruction',''))+'</div></details>') +
      (layoutPlan ? (layoutPlanCalibrated && !layoutTaskRunning ? layoutSummary : '<details class="asset-advanced"><summary><b>查看上一版空间方案</b><span>仅供参考，不是当前有效技术图</span></summary><div class="asset-advanced-body">'+layoutSummary+'</div></details>') : '') +
      (latestLayoutAttempt && ['queued','running'].includes(latestLayoutAttempt.state) ? generationProgress(latestLayoutAttempt,'正在分析场景空间布局') : '') +
      (latestLayoutAttempt?.state === 'failed' ? '<p class="job-notice">上次空间布局失败：'+x(latestLayoutAttempt.error?.message ?? '请查看任务记录。')+'</p>' :
        latestLayoutAttempt?.state === 'awaiting_query' ? '<p class="job-notice">上次视觉布局结果未知：'+x(latestLayoutAttempt.error?.message ?? '流式响应未完整返回。')+' 这不是仍在运行，需要重新读取主视角。</p>' : '') +
      (layoutPlan && !layoutPlanCalibrated && !layoutTaskRunning ? '<p class="job-notice">'+(layoutClearanceMissing
        ? '当前技术布局没有服务站立区或通行净空，无法保证柜台内侧还能站人。请用视觉模型重新读取主视角并补全净空区。'
        : '当前技术空间方案没有由视觉模型读取主视角 '+x(scenePrimaryRef || '未选择')+' 的图片'+(layoutCameraConflict?'，并检测到机位与目标位置的方向冲突':'')+'。旧技术图不会作为关键帧或新视角的有效参考，请用视觉模型重新读取主视角。')+'</p>' : '') +
      (layoutPlanCalibrated && layoutReviewIssues.length && !layoutTaskRunning ? '<div class="job-notice"><b>技术图可生成，但空间方案还有 '+layoutReviewIssues.length+' 条待人工核对</b><span>'+x(layoutReviewIssues.map(issue=>issue.message).join('；'))+'</span></div>' : '') +
      (waitingForAutomaticLayout ? '<p class="job-notice">空间方案已就绪，可按需生成技术坐标图。</p>'+row(button('使用已有布局生成技术坐标图',()=>job('layout_render',{
        shot_id:latestLayoutPlan.plan.shot_id,layout:layoutPlan,layout_plan_job_id:latestLayoutPlan.id,primary_ref:layoutPlanPrimaryRef,
      }),'small')) : '') +
      '<div class="asset-primary-actions">'+button(layoutTaskRunning?'布局正在校准中…':layoutPlan?(layoutPlanCalibrated?'按修改意见重新生成布局':'用视觉模型重新读取主视角'):'分析空间并生成技术图',async el=>{
        const extra=String(getForm(el).get('instruction') ?? '').trim()
        const instruction=extra ? automaticLayoutRequest+' 额外要求：'+extra : automaticLayoutRequest
        showInlineActionProgress(el,'正在生成空间布局','AI 正在整理固定物、镜头机位和人物动线。')
        try {
          const planned=await job('layout_plan',{shot_id:shot.shot_id,task_request:instruction,...(latestLayoutAttempt?{retry_of:latestLayoutAttempt.id}:{})})
          if(!planned) return false
          const proposal=planned.result?.data?.layout ?? planned.result?.response?.result?.layout
          if(planned.state!=='succeeded' || !proposal) return false
          await job('layout_render',{shot_id:shot.shot_id,primary_ref:scenePrimaryRef,layout_plan_job_id:planned.id,layout:proposal})
          flash('空间布局已生成，技术俯视坐标图已更新。')
        } finally { clearInlineActionProgress() }
      },'small primary',layoutTaskRunning)+'</div>') : ''
    const layoutForm=director && viewPlan.needsTechnicalLayout ? aiLayoutForm : ''
    const layoutRevision=layoutForm && layoutPlan ? revisionPanel({job_id:latestLayoutPlan.id},layoutRevisionFields(layoutPlan)) : ''
    const controls = (assetTab === 'props' ? ['prop'] : ['location']).map(kind => {
      const title = kind === 'location' ? '场景' : '道具', ref=selected[kind]
      const currentAsset=project.assets[ref]
      const legacyReference=ref && !currentAsset?.reference_kind && !currentAsset?.reuse
      const candidates=images.filter(a=>a.ref===ref || a.reference_kind===kind || a.reuse?.kind===kind)
      const previous=latestJob(kind === 'location' ? 'location_reference' : 'prop_reference',j=>!j.plan.prompt_only && j.plan.shot_id===shot.shot_id)
      const task=kind === 'location' ? 'location_reference' : 'prop_reference'
      const group=kind === 'location' ? sceneGroupForShot(shot) : ''
      const groupName=kind === 'location' ? (sceneGroupName(shot.scene) || group) : ''
      const groupShots=kind === 'location' ? sceneMembers : []
      const multiUse=groupShots.length > 1
      const isMasterJob=job=>!multiUse || job?.plan?.input?.scene_view_role==='primary'
      const masterPrevious=kind==='location' && multiUse ? latestJob('location_reference',j=>!j.plan.prompt_only && j.plan.shot_id===groupShots[0]?.shot_id && isMasterJob(j)) : null
      const preferredReference=kind==='location' && multiUse ? masterPrevious?.result?.asset_ref : previous?.result?.asset_ref
      const sceneCandidates=kind==='location' && multiUse
        ? images.filter(a=>a.ref===ref || a.reuse?.kind===kind || (a.job_id && isMasterJob(project.jobs[a.job_id]) && project.jobs[a.job_id]?.plan.task==='location_reference' && project.jobs[a.job_id]?.plan.shot_id===groupShots[0]?.shot_id))
        : candidates
      const inventory=kind==='location'&&project.scene_inventory?.find(g=>g.group===group)
      const conflict=inventory?.status==='blocked'
      const availableSceneCandidates=conflict?images.filter(a=>!inventory.invalid.includes(a.ref)&&(inventory.refs.includes(a.ref)||sceneCandidates.includes(a))):sceneCandidates
      const bindLabel=kind==='location' && multiUse ? '绑定到本组 '+groupShots.length+' 个镜头' : '绑定到此镜'
      const boundLocationRefs=[...new Set(groupShots.map(member=>board.data.production?.[member.shot_id]?.location).filter(Boolean))]
      const bindReference=async el=>{
        const assetRef=getForm(el).get('asset') || (!conflict&&(ref || preferredReference || availableSceneCandidates[0]?.ref))
        if(conflict&&(!availableSceneCandidates.some(a=>a.ref===assetRef)||!await confirmAction('将 '+assetRef+' 设为本组唯一主视角？')))return
        if(!assetRef) throw new Error('请先选择要绑定的'+title+'图')
        if(kind==='location' && multiUse){
          const production={...board.data.production}
          for(const member of groupShots) production[member.shot_id]={...(production[member.shot_id]??{}),location:assetRef}
          await save('storyboard',{...board.data,production})
          flash('“'+groupName+'”场景主视角 '+assetRef+' 已绑定到 '+groupShots.length+' 个分镜：'+groupShots.map(member=>member.shot_id).join('、'))
          return
        }
        await write('shots/'+encoded(shot.shot_id)+'/edit',{board_ref:board.ref,changes:{[kind]:assetRef}})
        flash(title+'参考 '+assetRef+' 已绑定到 '+shot.shot_id)
      }
      const uploadAndBind=async el=>{
        const assetRef=(await fileUpload(el,'image','reference',{reference_kind:kind})).ref
        if(kind==='location' && multiUse){
          const production={...board.data.production}
          for(const member of groupShots) production[member.shot_id]={...(production[member.shot_id]??{}),location:assetRef}
          await save('storyboard',{...board.data,production})
          flash('“'+groupName+'”场景主视角 '+assetRef+' 已上传并绑定到 '+groupShots.map(member=>member.shot_id).join('、'))
          return
        }
        await write('shots/'+encoded(shot.shot_id)+'/edit',{board_ref:board.ref,changes:{[kind]:assetRef}})
        flash(title+'参考 '+assetRef+' 已上传并绑定到 '+shot.shot_id)
      }
      const generationRequest=el=>{
        const description=String(getForm(el).get('description') ?? '').trim()
        if(!description) throw new Error(kind === 'location' ? '请先描述要生成的场景' : '请先描述要生成的道具')
        const noPeople='只生成无人空间参考，不出现人物、手部、人物倒影或人物剪影；人物由分镜单独安排。'
        return multiUse ? scenePrimaryRequest(groupName,groupShots.length) + ' 空间依据：' + description + ' ' + noPeople : description + ' ' + noPeople
      }
      const promptAttempt=latestJob(task,j=>j.plan.prompt_only && j.plan.shot_id===shot.shot_id)
      const referenceNote=legacyReference ? '<p class="job-notice">这是历史上传的通用参考，系统无法仅凭文件信息判断' + x(kind==='location'?'是否为空景、是否包含人物':'是否只包含该道具') + '。请人工核对，必要时重新生成专用参考。</p>' : ''
      const promptActionLabel=(promptAttempt?'更新':'准备')+(kind==='location'?'场景主视角提示词':'道具提示词')
      const primaryPromptControl=director ? form('asset-'+kind+'-prompt-'+shot.shot_id,label(kind === 'location' ? (multiUse ? '场景主视角要求（只生成空间，不生成人物）' : '场景补充要求（只生成空间，不生成人物）') : '道具生成依据',area('description',kind === 'location' ? shot.scene : '')) +
        (kind === 'location' ? '<p class="muted">“两人之间”等描述只作为空间尺度与位置参照，不会把人物生成进场景图；人物位置在俯视布局中标记，人物在分镜中安排。</p>' : '') +
        '<div class="asset-primary-actions">' + preparePromptButton(task,el=>({shot_id:shot.shot_id,task_request:generationRequest(el)}),'生图',kind==='location'?'场景主视角':'道具',{label:promptActionLabel,className:'small primary'}) + '</div>') : ''
      const primaryPicker=conflict?'<p>主视角冲突或失效，已暂停本组自动准备。请选择一个版本或上传新图。</p><select name="asset"><option value="">请选择主视角</option>'+availableSceneCandidates.map(a=>'<option value="'+x(a.ref)+'">'+x(a.ref)+'</option>').join('')+'</select>':imagePicker('asset',ref,availableSceneCandidates,preferredReference,{
        fieldLabel:kind==='location' && multiUse ? '选用场景组主视角' : '选用参考素材',linkOriginal:true,labelFor:sceneImageLabel,
      })
      if (kind === 'location' && board.data.production) registerImages('scenes',availableSceneCandidates,sceneImageLabel,ref)
      const primaryAssetControl=director ? form('asset-'+kind+'-bind-'+shot.shot_id,
        (kind==='location' && multiUse ? '<div class="prop-binding-summary"><div><b>绑定目标 · '+groupShots.length+' 个分镜</b><div class="prop-chip-list">'+groupShots.map(member=>'<span>'+x(member.shot_id)+'</span>').join('')+'</div><p class="muted">当前已绑定的场景主视角：'+x(boundLocationRefs.join('、') || '未绑定')+'</p></div><span class="tag '+(boundLocationRefs.length===1?'approved':'')+'">'+(boundLocationRefs.length===1?'已统一绑定':boundLocationRefs.length?'存在多个版本':'未绑定')+'</span></div>' : '') +
        '<div class="asset-bind-row">' + primaryPicker + button(kind==='location' && multiUse ? '确认绑定到本组 '+groupShots.length+' 个镜头' : bindLabel,bindReference,'small primary') + '</div>' +
        '<div class="asset-upload-row">' + label('或上传'+title+'图','<input type="file" name="image" accept="image/png,image/jpeg,image/webp">') + button('上传并绑定',uploadAndBind,'small') + '</div>') : primaryPicker
      const primaryPrompt=previewPanel(taskPreviewKey(task,{shot_id:shot.shot_id})) + promptEditor(task,{shot_id:shot.shot_id,subject:kind==='location'?'场景主视角':'道具'})
      const primaryState = kind==='location' && ['queued','running'].includes(previous?.state)
        ? generationProgress(previous,'场景主视角生成中')
        : kind==='location' && previous?.state === 'failed' ? '<p class="job-notice">场景主视角生成失败：'+x(previous.error?.message ?? '请查看任务记录。')+'</p>'
          : kind==='location' && previous?.state === 'awaiting_query' ? '<p class="job-notice">场景主视角结果未知，请先查询原任务。</p>' : ''
      const sceneViewAttempt=viewRole=>latestJob('location_view',j=>!j.plan.prompt_only && j.plan.input?.scene_view_role===viewRole && j.plan.input?.scene_context?.scene_group_id===group)
      const sceneViewJob=viewRole=>latestJob('location_view',j=>j.state==='succeeded' && !j.plan.prompt_only && j.plan.input?.scene_view_role===viewRole && j.plan.input?.scene_context?.scene_group_id===group)
      const primaryChoices=[...new Map([...images.filter(a=>a.reference_kind==='location' && a.scene_view_role==='primary' && a.scene_group_id===group), ...(project.assets[ref]?.kind==='image'?[project.assets[ref]]:[])].map(a=>[a.ref,a])).values()]
      const layoutChoices=layoutAssets
      const topChoices=images.filter(a=>a.reference_kind==='location' && a.scene_view_role==='overhead' && a.scene_group_id===group)
      const referencePicker=(name,fieldLabel,current,items)=>{
        if (!readOnly) registerImages('scenes',items,sceneImageLabel)
        return imagePicker(name,current,items,current,{fieldLabel,linkOriginal:true,showPreview:false,labelFor:sceneImageLabel})
      }
      const sceneResult = (asset,title) => {
        if (!asset) return ''
        registerImages('scenes',[asset],sceneImageLabel)
        return '<div><small>'+x(sceneImageLabel(asset))+'</small>'+picture(asset.ref,title)+'</div>'
      }
      const viewRequest=(viewRole,{topRef='',layoutRef=''}={})=>{
        const geometry='已提供俯视场景图和技术坐标图时，用它们核对位置、纵深、遮挡和左右互换；'
        const missing=!topRef || !layoutRef
          ? '当前俯视参考不完整，画外空间只能根据主视角和已确认场景/分镜文字保守推断，不得凭空新增门窗、固定物或改变空间结构，无法确认的部分不要伪装成事实。'
          : ''
        return viewRole==='overhead'
          ? '从正上方俯拍这间完整房间，只生成一张有材质、光线、家具和空间体积感的整屋俯视场景图。画面必须覆盖完整房间边界、地面、四向墙面、门窗、主要通道、全部已确认固定物和光照方向，不能只生成局部地面。必须保留技术布局中的服务站立区和通行区：柜台、桌子内侧或 L 形内凹处必须是连续、可站人的真实地面，不能被柜体、家具、阴影、暗角或纹理填满。以主视角确认空间关系、材质、光线和固定物身份；'+geometry+'不要生成白底 CAD、平面线稿、拼贴、分屏、人物、文字或标注。'+missing
          : viewRole==='entrance'
            ? '从场景主入口看向店内，只生成进门视角这一张完整图片。以主视角为视觉母版，保持门窗、柜台、纸箱等固定物的数量、材质、光源和时间一致；'+geometry+'不要生成拼贴、四宫格、人物或文字。'+missing
            : '从与主视角相同的站点旋转180度拍摄反向视角，只生成反向视角这一张完整图片。以主视角为视觉母版，推演左右互换与遮挡关系，保持门窗、固定物数量、材质、光源和时间一致；'+geometry+'不要生成拼贴、四宫格、人物或文字。'+missing
      }
      const viewSlot=(viewRole,title,description)=>{
        const viewAttempt=sceneViewAttempt(viewRole),viewJob=sceneViewJob(viewRole),viewed=project.assets[viewJob?.result?.asset_ref]
        const promptAttempt=latestJob('location_view',j=>j.plan.prompt_only && j.plan.input?.scene_view_role===viewRole && j.plan.input?.scene_context?.scene_group_id===group)
        const viewState = ['queued','running'].includes(viewAttempt?.state)
          ? generationProgress(viewAttempt,title+'生成中')
          : viewAttempt?.state === 'failed' ? '<p class="job-notice">'+x(title)+'生成失败：'+x(viewAttempt.error?.message ?? '请查看任务记录。')+'</p>'
            : viewAttempt?.state === 'awaiting_query' ? '<p class="job-notice">'+x(title)+'结果未知，请先查询原任务。</p>' : ''
        const viewArgs=el=>{
          const values=getForm(el),mainRef=values.get('main_ref'),topRef=values.get('top_ref'),layoutRef=values.get('layout_ref')
          if(!mainRef)throw new Error('请选择主视角参考')
          return {shot_id:shot.shot_id,view_role:viewRole,main_ref:mainRef,...(topRef?{top_ref:topRef}:{}),...(layoutRef?{layout_ref:layoutRef}:{}),task_request:viewRequest(viewRole,{topRef,layoutRef})}
        }
        const hasRequiredReference=primaryChoices.length>0
        const selectedMain=ref || primaryChoices[0]?.ref || ''
        const selectedTop=topChoices[0]?.ref || ''
        const selectedLayout=calibratedLayoutRef || layoutChoices[0]?.ref || ''
        const selections =
          referencePicker('main_ref','主视角参考 · 仅制作补充视角时必选',selectedMain,primaryChoices) +
          referencePicker('top_ref','俯视场景图参考 · 可选',selectedTop,topChoices) +
          referencePicker('layout_ref','技术坐标图 · 可选',selectedLayout,layoutChoices)
        const optionalReferenceHint=!topChoices.length || !layoutChoices.length
          ? '<p class="muted">没有完整俯视参考也可以生成；系统会以主视角和场景文字为准，未知画外空间要求保守推断。</p>'
          : ''
        const promptAction = hasRequiredReference
          ? '<div class="asset-primary-actions">'+preparePromptButton('location_view',viewArgs,'生图',title,{label:(promptAttempt?'更新':'准备')+title+'提示词',className:'small primary'})+'</div>'
          : '<p class="muted">至少需要选择主视角参考。</p>'
        const viewForm = readOnly ? '' : form('scene-view-'+viewRole+'-'+shot.shot_id, selections + optionalReferenceHint + promptAction)
        return '<section class="scene-view-slot"><div class="scene-view-slot-head"><div><b>'+x(title)+'</b><p>'+x(description)+'</p></div><span class="tag '+(viewed?'approved':'')+'">'+(viewed?'已生成':'待生成')+'</span></div>' +
          viewState + viewForm + (hasRequiredReference ? previewPanel(taskPreviewKey('location_view',{shot_id:shot.shot_id,view_role:viewRole})) + promptEditor('location_view',{shot_id:shot.shot_id,view_role:viewRole,subject:title,main_ref:selectedMain,top_ref:selectedTop,layout_ref:selectedLayout,task_request:viewRequest(viewRole,{topRef:selectedTop,layoutRef:selectedLayout})}) : '') +
          (viewed?sceneResult(viewed,title):'<div class="scene-view-placeholder">提示词确认并按此生成后，这里会出现独立的一张 '+x(title)+'。</div>') + '</section>'
      }
      const overheadAttempt=sceneViewAttempt('overhead'),overheadJob=sceneViewJob('overhead'),overheadViewed=project.assets[overheadJob?.result?.asset_ref]
      const overheadPromptAttempt=latestJob('location_view',j=>j.plan.prompt_only && j.plan.input?.scene_view_role==='overhead' && j.plan.input?.scene_context?.scene_group_id===group)
      const overheadArgs=el=>{const values=getForm(el),mainRef=values.get('main_ref'),layoutRef=values.get('layout_ref');if(!mainRef)throw new Error('请选择主视角参考');return {shot_id:shot.shot_id,view_role:'overhead',main_ref:mainRef,...(layoutRef?{layout_ref:layoutRef}:{}),task_request:viewRequest('overhead',{layoutRef})}}
      const canGenerateOverhead=primaryChoices.length>0
      const overheadState = ['queued','running'].includes(overheadAttempt?.state)
        ? generationProgress(overheadAttempt,'俯视场景图生成中')
        : overheadAttempt?.state === 'failed' ? '<p class="job-notice">俯视场景图生成失败：'+x(overheadAttempt.error?.message ?? '请查看任务记录。')+'</p>'
          : overheadAttempt?.state === 'awaiting_query' ? '<p class="job-notice">俯视场景图结果未知，请先查询原任务。</p>' : ''
      const overheadSelections =
        referencePicker('main_ref','主视角参考 · 仅制作补充视角时必选',ref,primaryChoices) +
        referencePicker('layout_ref','技术俯视坐标图 · 可选',calibratedLayoutRef,layoutChoices)
      const overheadHint=!layoutChoices.length ? '<p class="muted">没有技术坐标图也可以生成，系统会根据主视角和场景文字推导，未知空间保持保守。</p>' : ''
      const staleLayoutHint=selected.layout && !calibratedLayoutRef ? '<p class="job-notice">旧的未校准技术图已从可选参考中移除，不会用于生成整屋俯视场景。</p>' : ''
      const overheadPrompt = canGenerateOverhead
        ? '<div class="asset-primary-actions">'+preparePromptButton('location_view',overheadArgs,'生图','俯视场景图',{label:(overheadPromptAttempt?'更新':'准备')+'俯视场景图提示词',className:'small primary'})+'</div>'
        : '<p class="muted">至少需要完成主视角。</p>'
      const overheadForm = readOnly ? '' : form('scene-overhead-'+shot.shot_id, overheadSelections + overheadHint + overheadPrompt)
      const comparison = kind==='location' && ref && sceneSlotCount>1 ? [
        ['primary','主视角'],['reverse','反向'],['overhead','俯视'],['entrance','进门'],
      ].map(([role,title])=>{
        const match=role==='primary' ? project.assets[ref] : project.assets[latestJob('location_view',j=>
          j.state==='succeeded' && !j.plan.prompt_only && j.plan.input?.scene_view_role===role &&
          j.plan.input?.scene_context?.scene_group_id===group && j.plan.production?.references?.location===ref)?.result?.asset_ref]
        return {title,match}
      }) : []
      const scenePackageSlots=kind==='location' ? '<div class="scene-package">' +
        '<div class="scene-package-head"><div><h4>'+(viewPlan.needsTechnicalLayout?'空间场景包 · 按需生成':'场景 · 单视图优先')+'</h4><p>'+x(viewPlan.reason)+'</p></div><span class="tag">'+groupShots.length+' 个分镜</span></div>' +
        (comparison.filter(v=>v.match).length>1 ? '<details class="scene-check"><summary>并排核对场景视角</summary><p>仅展示沿用当前主视角的图。核对门窗、通路、家具和主光位置。缺少的机位可按需补充。</p><div>'+
          comparison.map(({title,match})=>'<figure><figcaption>'+title+'</figcaption>'+(match?'<a href="'+x(media(match.ref))+'" target="_blank" rel="noopener">'+picture(match.ref,title)+'</a>':'<span>无匹配版本</span>')+'</figure>').join('')+'</div></details>' : '') +
        '<div class="scene-package-slots'+(sceneSlotCount===1?' single':'')+'">' +
          '<section class="scene-view-slot"><div class="scene-view-slot-head"><div><b>主视角</b><p>绑定到本组的视觉母版，其他透视视角以它为人物、材质和光线基准。</p></div><span class="tag '+(ref?'approved':'')+'">'+(ref?'已生成':'待生成')+'</span></div>' +
            primaryState + primaryPromptControl + primaryPrompt + referenceNote + primaryAssetControl + '</section>' +
          (sceneSlotCount > 1 ? '<details class="asset-advanced"><summary>空间布局与补充视角</summary><div class="asset-advanced-body">' +
          (viewPlan.needsOverhead ? '<section class="scene-view-slot"><div class="scene-view-slot-head"><div><b>俯视场景图</b><p>真实空间的正上方视图；技术坐标图只用于约束几何。</p></div><span class="tag '+(overheadViewed?'approved':'')+'">'+(overheadViewed?'已生成':'待生成')+'</span></div>' +
            overheadState + staleLayoutHint + overheadForm + (canGenerateOverhead ? previewPanel(taskPreviewKey('location_view',{shot_id:shot.shot_id,view_role:'overhead'})) + promptEditor('location_view',{shot_id:shot.shot_id,view_role:'overhead',subject:'俯视场景图',main_ref:ref,layout_ref:calibratedLayoutRef,task_request:viewRequest('overhead',{layoutRef:calibratedLayoutRef})}) : '') +
            (overheadViewed?sceneResult(overheadViewed,'俯视场景图'):'<div class="scene-view-placeholder">准备提示词并确认生成后，这里会出现完整房间的真实俯视场景图。</div>') +
            sceneResult(project.assets[calibratedLayoutRef],'技术俯视坐标图') +
            layoutForm + layoutRevision + '</section>' : '') +
          (viewPlan.needsEntrance ? viewSlot('entrance','进门视角','从入口看进店内，验证入口位置与纵深。') : '') +
          (viewPlan.needsReverse ? viewSlot('reverse','反向视角','从原机位旋转180度，验证左右互换和背后空间。') : '') +
          '</div></details>' : '') +
        '</div></div>' : ''
      const sceneDirections=kind==='location' && ref ? '<div class="scene-group-directions"><h4>本组镜头机位与调度</h4><p class="muted">母版只绑定一次；以下内容只记录各分镜自己的机位、固定物状态和人物动线。</p>' +
        groupShots.map(member => {
          const memberBlocking=latestJob('blocking_plan',j=>!j.plan.prompt_only && j.plan.shot_id===member.shot_id)
          const memberBlockingPrompt=latestJob('blocking_plan',j=>j.plan.prompt_only && j.plan.shot_id===member.shot_id)
          const memberBlockingAsset=project.assets[memberBlocking?.result?.asset_ref]
          const directionForm='scene-direction-'+member.shot_id
          const blockingRequest=el=>'制作俯视平面调度示意图，结合已绑定场景母版，以标记和箭头说明固定物、人物起点终点、路线与机位。画面不可见的区域标为待核对。本镜调度：'+getForm(el).get('blocking')
          return '<details class="asset-advanced scene-direction"><summary><b>'+x(member.shot_id)+'</b><span>'+x(member.framing)+'</span></summary><div class="asset-advanced-body">' +
            '<p class="text">'+x(member.action)+'</p>' +
            (readOnly ? '' : form(directionForm,
              label('本镜固定物与人物动线',area('blocking',member.start_state + '；' + member.action)) +
              '<div class="asset-primary-actions">' +
                preparePromptButton('blocking_plan',el=>({shot_id:member.shot_id,task_request:blockingRequest(el)}),'生图','本镜调度',{label:(memberBlockingPrompt?'更新':'准备')+'本镜调度提示词',className:'small primary'}) +
              '</div>')) +
            previewPanel(taskPreviewKey('blocking_plan',{shot_id:member.shot_id})) + promptEditor('blocking_plan',{shot_id:member.shot_id}) +
            sceneResult(memberBlockingAsset,'本镜调度图') +
            '</div></details>'
        }).join('') + '</div>' : ''
      return '<div class="list-item asset-task"><div class="asset-task-head"><div><h4>' + title + '</h4>' + (ref ? '<p class="asset-bound-ref">' + x(ref) + '</p>' : '<p class="muted">尚未绑定正式参考</p>') + '</div></div>' +
        (kind==='location' ? scenePackageSlots : primaryPromptControl + primaryPrompt + referenceNote + primaryAssetControl) + sceneDirections + '</div>'
    }).join('')
    return '<details data-asset-scene="'+x(shotSceneGroup)+'"><summary>' + x(assetTab === 'scenes' && shotSceneGroupSize > 1 ? '场景组：' + (sceneGroupName(shot.scene) || shotSceneGroup) + ' · ' + shotSceneGroupSize + ' 个镜头' : shot.shot_id + ' · ' + shot.scene) + '</summary>' +
      (assetTab === 'scenes' ? '<p class="scene-group-note">场景组：' + x(sceneGroupName(shot.scene) || '未命名') + ' · ' + x(viewPlan.reason) + '</p>' +
        (shotSceneGroupSize > 1 ? '<div class="scene-group-shots">' + sceneMembers.map(member => '<div><b>' + x(member.shot_id) + '</b><span>' + x(member.framing) + '</span><small>' + x(member.action) + '</small></div>').join('') + '</div>' : '') : '') +
      '<div class="grid">' + controls + '</div></details>'
  }).join('')
  const sectionButton = (value, title, ready, total, state = ready + '/' + total) =>
    button(desktopWorkspace.matches ? title : title + ' · ' + ready + '/' + total, () => {
      assetTab = value
      if (desktopWorkspace.matches) requestAnimationFrame(() => document.getElementById('asset-tab-'+value)?.focus())
    }, 'asset-section-tab ' + (assetTab === value ? 'active' : ''), false,
    'id="asset-tab-'+value+'" role="tab" aria-controls="asset-section-panel" aria-selected="' + (assetTab === value) + '" tabindex="' + (assetTab === value ? '0' : '-1') + '"',
    desktopWorkspace.matches ? state : '')
  const sectionTabs = '<div class="asset-section-tabs" role="tablist" aria-label="素材分类">' +
    sectionButton('characters','人物',characterCount,onScreen.length, '已绑定 '+characterCount+'/'+onScreen.length+' 人') +
    sectionButton('scenes','场景',sceneCount,board.data.shots.length, '已绑定 '+sceneCount+'/'+board.data.shots.length+' 镜') +
    sectionButton('props','道具',propCount,independentProps.length,!propPlanData ? (legacyProps.length ? '有旧图 · 清单待分析' : '待分析') : !independentProps.length ?
      '无独立道具' : '已绑定 '+propCount+'/'+independentProps.length+' 件') + '</div>'
  const sectionPanel = assetTab === 'characters'
    ? card('<h2>人物素材</h2><p class="muted">入画人物可选定妆参考，供不同镜头复用。</p>' +
      (unseen.length ? '<p class="muted">未入画，无需定妆 · '+x(unseen.map(person=>person.name).join('、'))+'</p>' : '') + '<div class="grid">' + roles + '</div>')
    : assetTab === 'props' ? propPanel
    : card('<h2>场景素材</h2><p class="muted">' +
      '同一场景组使用一个场景包：俯视布局、主视角、进门视角和反向视角分别生成与复核，再由各分镜引用。</p>' +
      (!board.data.production && director ? button('启用逐镜制作',async()=>{await save('storyboard',{...board.data,production:{}});flash('已启用逐镜制作')},'small') : '') +
      (board.data.production ? locations : '<p>请先启用逐镜制作。</p>'))
  const content = '<div id="asset-section-panel" role="tabpanel" aria-labelledby="asset-tab-'+assetTab+'">' + sectionPanel + '</div>'
  const mockWarning = runtime.mode === 'mock' ? '<div class="mock-warning" role="alert"><b>当前是模拟模式</b><span>这里的“生成”只会创建带“模拟分镜”字样的占位图，不会调用百炼，也不能作为真实人物、场景、道具或关键帧使用。</span></div>' : ''
  const guidance = '<p class="muted">人物、场景和道具参考均可跳过。确认文字分镜无需配图。制作视频时，严格首帧模式需选起始图，多素材模式需选至少一张参考图。</p>'
  const goToShots = button('前往分镜和画面', () => switchTab('shots'), 'small primary')
  if (desktopWorkspace.matches) {
    const missing = {
      characters: onScreen.filter(person => !board.data.references?.[person.character_id]).map(person =>
        [person.name, '[data-character-card="'+CSS.escape(person.character_id)+'"]']),
      scenes: Array.from(sceneGroups).flatMap(([group, shots]) => {
        const unbound = shots.filter(shot => !board.data.production?.[shot.shot_id]?.location)
        return unbound.length ? [[(sceneGroupName(shots[0].scene) || group) + ' · '+unbound.length+' 镜',
          '[data-asset-scene="'+CSS.escape(group)+'"]']] : []
      }),
      props: independentProps.flatMap(prop => {
        const unbound = prop.shot_ids.filter(id => board.data.shots.some(shot => shot.shot_id === id) && !boundPropReference(id,prop.prop_id))
        return unbound.length ? [[prop.name + ' · '+unbound.length+' 个建议镜头',
          '[data-asset-prop="'+CSS.escape(prop.prop_id)+'"]']] : []
      }),
    }[assetTab]
    const missingLabel = '可选参考'
    const missingItems = missing.map(([name,selector]) => button(name, () => {
      const node = document.querySelector(selector)
      if (node?.tagName === 'DETAILS') node.open = true
      node?.scrollIntoView({block:'start'})
      return false
    },'small ghost')).join('')
    const summary = missing.length ? '<div class="asset-shortages" aria-label="'+missingLabel+'"><b>'+missingLabel+'</b>'+missingItems+'</div>' :
      '<p class="muted asset-complete">'+(assetTab === 'props' && !propPlanData ? (legacyProps.length ? '可查看已有道具图，当前清单待分析。' : '道具尚未分析，整理清单后会显示建议参考。') :
        assetTab === 'props' && !independentProps.length ? '当前清单无需独立道具参考。' : '当前分类暂无建议参考。')+'</p>'
    return card('<div class="spread"><h2>素材准备</h2>'+goToShots+'</div>'+guidance+sectionTabs+summary+mockWarning,'asset-workspace-overview') + content
  }
  return card('<h2>素材准备步骤</h2>' + mockWarning +
    guidance +
    sectionTabs + row(goToShots)) + content
}
function shotPage(readOnly = false) {
  const script = project.artifacts[active(2)?.artifact_ref]
  const board = cur('storyboard')
  const approved = project.artifacts[active(3)?.artifact_ref]
  const cut = cur('cut')
  const cutCurrent = Boolean(cut && active(3) && cut.upstream === active(3).ref)
  const currentCut = cutCurrent ? cut : null
  const director = is('director') && !readOnly
  const keys = board?.data.keyframes || {}
  const allVideos = Object.values(project.assets).filter(asset => asset.kind === 'video' && !asset.localized).reverse()
  const adoptableVideos = new Set(project.adoptable_videos)
  const possible = (task, key, value) => Object.values(project.jobs).filter(j => j.plan.task === task && j.plan[key] === value && j.result?.asset_ref).map(j => project.assets[j.result.asset_ref])
  const addBoardAsset = async (key, target, asset, message) => {
    if (!asset) throw new Error('请先选择要采用的素材')
    await save('storyboard', { ...board.data, [key]: { ...board.data[key], [target]:asset } })
    flash(message + '：' + asset)
  }
  const assetPick = (name, current, assets, preferredRef = '') => imagePicker(name,current,assets,preferredRef)
  const boardJob = latestJob('storyboard')
  const boardProtection = boardJob?.dialogue_protection ?? boardJob?.provider_receipts?.agent_raw?.dialogue_protection ?? []
  const boardControls = (director && board && !board.data.production ? button('启用逐镜制作与人工质检',async() => {await save('storyboard',{...board.data,production:{}});flash('已启用逐镜制作与人工质检')},'small') : '') +
    (director && board && !board.data.join_checks ? button('启用接镜检查',async () => {await save('storyboard',{...board.data,join_checks:true});flash('已启用接镜检查')},'small') : '') +
    (director && script && board ? button('查看分镜生成前输入',()=>showTaskPreview('storyboard','storyboard'),'small ghost') : '')
  const cutNotice = board?.director_cut?.length ? '<details class="job-notice"><summary>导演已删去 ' + board.director_cut.length +
    ' 句对白，原剧本已保留</summary>' + board.director_cut.map(c => '<p><b>' + x(c.shot_id + ' · ' + c.line_id) +
    '</b>　' + x(c.text) + '</p><p>' + x(c.reason) + '</p>').join('') + '</details>' : ''
  const stagingNotice=board?.director_staging?.length?'<details class="job-notice"><summary>导演拍摄调整 · '+board.director_staging.length+
    ' 处（原剧本已保留）</summary>'+board.director_staging.map(row=>'<p><b>'+x(row.shot_id+' · '+row.beat_id+' · '+row.kind)+
      '</b></p><p>原动作　'+x(row.from)+'</p><p>拍摄动作　'+x(row.to)+'</p><p>'+x(row.reason)+'</p>').join('')+'</details>':''
  const boardNotices = stagingNotice + cutNotice + directorReadback(board) + (boardJob && ['failed','awaiting_query'].includes(boardJob.state) ? '<div class="job-notice"><b>' + x(boardJob.state === 'failed' ? '分镜 Agent 未完成，已保留失败回执。' : '分镜结果未知，请先查询原任务。') + '</b><span>' + x(boardJob.error?.message ?? '') + '</span>' +
      (boardJob.provider_receipts?.agent_raw?.plan ? show(boardJob.provider_receipts.agent_raw.plan,'查看失败原始回执') : '') +
      (boardProtection.length ? show(boardProtection,'查看对白保护记录') : '') + '</div>' : '') +
    previewPanel('storyboard') + generatedPromptReport('storyboard','storyboard')
  const keyframeJob = shot => latestJob('keyframe',j => !j.plan.prompt_only && j.plan.shot_id === shot.shot_id)
  const keyframeStatus = (ref, state) => ref ? ['approved','已选关键帧'] :
    ({ queued:['queued','关键帧生成中'], running:['running','关键帧生成中'],
      awaiting_query:['awaiting_query','关键帧待查询'], failed:['failed','关键帧失败'] }[state] ?? ['pending_review','待选关键帧'])
  const renderKeyframe = (shot, index, inline = false) => {
      const ref = keys[shot.shot_id]
      const available = Object.values(project.assets).filter(asset => asset.purpose === 'keyframe' &&
        (!inline || asset.ref === ref || !asset.shot_id || asset.shot_id === shot.shot_id))
      const assets = possible('keyframe','shot_id',shot.shot_id).concat(possible('repaint','shot_id',shot.shot_id),available)
      const previous = keyframeJob(shot)
      const keyframePromptAttempt = latestJob('keyframe',j => j.plan.prompt_only && j.plan.shot_id === shot.shot_id)
      const repaintPromptAttempt = latestJob('repaint',j => j.plan.prompt_only && j.plan.shot_id === shot.shot_id)
      const prior = board.data.shots[index - 1], priorVideo = prior && project.selected[prior.shot_id]
      const forceShotOpen = [...openedPromptEditors].some(key => key.includes(shot.shot_id)) || ['queued','running'].includes(previous?.state)
      const [state,status] = keyframeStatus(ref,previous?.state)
      const comparisons = !inline && prior ? '<details><summary>接镜设计与首帧对照 · ' + x(prior.shot_id + ' → ' + shot.shot_id) + '</summary><div class="grid shot-comparison"><div><h4>上一镜结束画面</h4><p>' + x(prior.end_state) + '</p>' + (priorVideo ? video(media(priorVideo), priorVideo) + button('查看上一镜尾部',el => { const v=el.parentElement.querySelector('video'); v.currentTime=Math.max(0,project.assets[priorVideo].duration_ms/1000-0.2); return false },'small') : '<p>尚未选定上一镜视频</p>') + '</div><div><h4>本镜起始画面与承接</h4><p>' + x(shot.start_state) + '</p><p>' + x(shot.continuity) + '</p>' + (ref ? picture(ref,shot.shot_id + '已选首帧') : '<p>尚未选定首帧</p>') + '</div></div><details><summary>查看关键帧候选</summary><div class="grid">' + [...new Map(assets.filter(Boolean).filter(a => a.shot_id === shot.shot_id).map(a => [a.ref,a])).values()].map(a => '<div><b>' + x(a.ref) + '</b>' + picture(a.ref,a.ref) + '</div>').join('') + '</div></details></details>' : ''
      const controls = (ref ? picture(ref,shot.shot_id + '关键帧') : '<small>'+x(status)+'</small>') +
        (director ? form('key-' + shot.shot_id,
          '<div class="asset-primary-actions">'+preparePromptButton('keyframe',()=>({shot_id:shot.shot_id}),'生图','关键帧',{label:(keyframePromptAttempt?'更新':'准备')+'关键帧提示词',className:'small primary'})+'</div>' +
          label('选定关键帧', assetPick('asset',ref,assets,previous?.result?.asset_ref)) + button('保存选版',el => addBoardAsset('keyframes',shot.shot_id,getForm(el).get('asset'),'已采用 '+shot.shot_id+' 关键帧'),'small') +
          '<p class="muted">选定后即可按此图制作本镜的严格首帧视频。更换关键帧后，请重新核对本镜视频。</p>' +
          label('或上传关键帧','<input type="file" name="image" accept="image/png,image/jpeg,image/webp">') +
          button('上传并选用', async el => addBoardAsset('keyframes',shot.shot_id,(await fileUpload(el,'image','keyframe')).ref,'已上传并采用 '+shot.shot_id+' 关键帧'),'small')) +
          (ref ? '<details><summary>局部重绘已选关键帧</summary><p class="muted">只修改指定问题区域，其他人物、手部、服装、构图、背景和光线保持不变。</p>' +
            form('repaint-'+shot.shot_id,label('只修改什么、必须保持不变什么',area('task_request','例如：只修正前景多出来的一只手；保持两名人物身份、照片、构图、光线和其他手部不变。')) +
              '<div class="asset-primary-actions">'+preparePromptButton('repaint',el=>({shot_id:shot.shot_id,task_request:getForm(el).get('task_request')}),'生图','局部重绘',{label:(repaintPromptAttempt?'更新':'准备')+'局部重绘提示词',className:'small primary'})+'</div>') + '</details>' +
            promptPlanEditor('repaint',{shot_id:shot.shot_id}) : '') +
          shotEditor(board, shot, allVideos.filter(asset => asset.shot_id === shot.shot_id)) : '') +
        previewPanel(taskPreviewKey('keyframe',{shot_id:shot.shot_id})) + (readOnly ? '' : promptPlanEditor('keyframe',{shot_id:shot.shot_id}))
      if (inline) return controls
      return '<details class="shot-plan-item" data-disclosure="shot-plan-'+x(shot.shot_id)+'"'+(forceShotOpen?' open':'')+'><summary><span class="shot-plan-summary"><b>'+x(shot.shot_id+' · '+shot.framing)+'</b><small>'+x(shot.action)+'</small></span><span class="tag '+state+'">'+x(status)+'</span></summary><div class="list-item"><div class="spread"><h3>' + x(shot.shot_id + ' · ' + shot.framing) + '</h3><small>' + shot.duration_ms/1000 + ' 秒</small></div><p>' + x(shot.action) + '</p>' + comparisons + controls + '</div></details>'
  }
  const renderVideo = (shot, index, shots, inline = false) => {
    const videoBoard = approved ?? board
    const selected = project.selected[shot.shot_id]
    const versions = allVideos.filter(a => a.shot_id === shot.shot_id)
    const eligible = a => adoptableVideos.has(a.ref)
    const currentCandidates = versions.filter(eligible)
    const previousCandidates = versions.filter(a => !eligible(a))
    const firstCandidate = inline && versions.find(asset => asset.ref === selected)
    const compare = [...new Map([firstCandidate, ...currentCandidates, ...previousCandidates.slice(0, 1)]
      .filter(Boolean).map(asset => [asset.ref,asset])).values()]
    const older = previousCandidates.filter(asset => !compare.includes(asset))
    const forShot = j => !j.plan.language && j.plan.shot_id === shot.shot_id && j.plan.context.board === videoBoard.ref
    const prev = latestJob('video',j => !j.plan.prompt_only && forShot(j))
    const videoPromptAttempt = latestJob('video',j => j.plan.prompt_only && forShot(j))
    const candidate = a => '<div class="list-item shot-candidate"><b>' + x(a.ref) + '</b> <small>' + a.duration_ms/1000 + ' 秒</small>' +
      (selected === a.ref ? ' ' + tag('已选用') : !eligible(a) ? ' ' + tag('历史对照') : '') + video(media(a.ref),a.ref) +
      (a.derived_from ? '<p class="muted">' + x('由 ' + a.derived_from + ' 裁切右缘 ' + a.crop_right_percent + '%') + '</p>' : '') +
      videoDependencyNotice(a) +
      (a.human_review ? '<p>' + x((a.human_review.decision === 'accept' ? '人工通过 · ' : '退回重做 · ') + a.human_review.note) + '</p>' : '') +
      (director && eligible(a) && videoBoard.data.production ? form('review-'+a.ref,label('看片结论',area('note',a.human_review?.note ?? '')) +
        row(['accept','reject'].map(decision => button(decision === 'accept' ? '看片通过并采用' : '退回此候选',el =>
          selectShotCandidate(el,shot.shot_id,a.ref,decision),'small')).join('')))
        : director && eligible(a) && selected !== a.ref ? button('采用此版本',() => write('shots/' + encoded(shot.shot_id) + '/select',{ref:a.ref}),'small') : '') +
      (director && eligible(a) && approved && !a.derived_from && !revised ? '<details><summary>裁切右缘</summary>' +
        form('crop-' + a.ref, label('裁切百分比（1–20）','<input name="right" type="number" min="1" max="20" step="1">') +
          button('另存裁切版',el => job('crop',{asset_ref:a.ref,crop_right_percent:Number(getForm(el).get('right'))}),'small')) + '</details>' : '') +
      candidateIssues(a,director) + '</div>'
    const neighbors = [shots[index - 1], shots[index + 1]].flatMap((adjacent, i) => {
      if (!adjacent) return []
      const ref = project.selected[adjacent.shot_id]
      const side = i === 0 ? '上一镜' : '下一镜'
      return '<div><h4>' + x(side + ' · ' + adjacent.shot_id) + '</h4><p class="text">' +
        x(i === 0 ? adjacent.end_state : adjacent.start_state) + '</p>' + (ref ? video(media(ref),side + ' ' + ref) : '') + '</div>'
    })
    const keyframe = videoBoard.data.keyframes?.[shot.shot_id]
    const revised = approved && board?.ref !== videoBoard.ref && board?.has_shot_rework
    const bound = videoBoard.data.production?.[shot.shot_id] ?? {}
    const sources = [keyframe && {ref:keyframe,role:'镜头画面参考'},...shot.character_ids.map(id=>({ref:videoBoard.data.references[id],role:'人物 '+id})),
      bound.location && {ref:bound.location,role:'场景视角'},...propSources(bound),bound.layout && {ref:bound.layout,role:'俯视调度图，只参考空间和路线，不照搬图表或增加画外人物'}].filter(a=>a?.ref)
    const primary = [...new Map(sources.map(a=>[a.ref,a])).values()]
    const primaryRefs = new Set(primary.map(a=>a.ref))
    const extras = Object.values(project.assets).filter(a=>a.kind==='image' && !primaryRefs.has(a.ref)).map(a=>({ref:a.ref,
      role:a.purpose==='visual_board'?'视觉分镜，仅参考画面顺序，不复制网格':a.reference_kind==='location' ? '补充场景视角' : a.reference_kind==='prop' ? '补充道具' : a.reference_kind==='layout' ? '补充调度图，只参考布局，不照搬图表或增加画外人物' : '补充画面参考'}))
    const settingsId = 'video-options-'+shot.shot_id
    const videoArgs = el => ({shot_id:shot.shot_id,...currentVideoSettings(el.closest('form'))})
    const savedRefs=videoPromptAttempt?.plan.video_references
    const referenceCheckbox = (a,checked = false) => '<label class="label-inline"><input type="checkbox" name="reference_image" value="'+x(a.ref)+'" data-video-reference-role="'+x(a.role)+'"'+((savedRefs?.length?savedRefs.some(r=>r.ref===a.ref):checked)?' checked':'')+'> '+x(a.role+' · '+a.ref)+'</label>'
    const progress = (approved && board.ref!==approved.ref && !revised?'<p class="job-notice">视频沿用已确认分镜。若要使用新绑定的素材或首帧，请先确认新版分镜。</p>':'')+(inline && !revised && ['queued','running'].includes(prev?.state) ? generationProgress(prev,'本镜视频生成中') : '') +
      (inline && ['failed','awaiting_query'].includes(prev?.state) ? '<p class="job-notice">'+x(prev.error?.message ?? '请查看本镜视频任务。')+'</p>' : '') +
      (director && revised ? '<p class="muted">请确认上方修改后的分镜，再按新版生成。</p>' : '')
    const settings = (director && !revised ? form(settingsId,label('生成模式',select('video_mode',[option('first_frame','严格首帧'),option('references','多素材参考（不锁定首帧）',(videoPromptAttempt?.plan.video_mode??(keyframe?'first_frame':'references'))==='references')])) +
        '<p class="muted" data-video-strict>本次首帧：'+x(keyframe || '尚未选定')+'。本模式只发送起始图，后续道具变化依靠文字。如需引用多个视图，请切换多素材。</p>'+
        '<div data-video-reference-picker hidden><p class="muted">请选择 1 至 10 张参考图。布局图用于核对几何关系。</p>'+
        primary.map(a=>referenceCheckbox(a,true)).join('') +
        (extras.length ? '<details><summary>添加其他参考图片</summary>' + extras.map(a=>referenceCheckbox(a)).join('') + '</details>' : '') + '</div>' +
        '<div class="asset-primary-actions">'+preparePromptButton('video',videoArgs,'视频','逐镜视频',{label:(videoPromptAttempt?'更新':'准备')+'逐镜视频提示词',className:'small primary'})+'</div>') : '') +
      (inline && director && !revised && board.ref===videoBoard.ref && !readOnly ? '<details id="frame-'+x(settingsId)+'" data-disclosure="frame-'+x(settingsId)+'"'+(!keyframe?' open':'')+'><summary>严格首帧 · 生成、上传或选用</summary>'+renderKeyframe(shot,index,true)+'</details>':'')+
      previewPanel('video:'+shot.shot_id) +
      (readOnly || (inline && revised) ? '' : promptPlanEditor('video',{shot_id:shot.shot_id},settingsId)) +
      generatedPromptReport('video:'+shot.shot_id,'video',forShot)
    const candidates = (compare.length ? '<div class="grid shot-comparison">' + compare.map(candidate).join('') + '</div>' :
        inline ? '<p class="muted">本镜暂无视频候选。</p>' : '') +
      (older.length ? '<details data-disclosure="older-' + x(shot.shot_id) + '"><summary>更早的候选</summary><div class="grid shot-comparison">' +
        older.map(candidate).join('') + '</div></details>' : '')
    if (inline) return '<p class="muted">视频依据 · '+x(videoBoard.ref)+'</p>'+progress+
      (compare.length && settings ? candidates + '<details class="shot-video-settings" data-disclosure="shot-video-settings-'+x(shot.shot_id)+'"><summary>视频生成设置与提示词</summary>'+settings+'</details>' :
        settings + candidates)
    return '<details data-disclosure="review-' + x(shot.shot_id) + '"><summary>' + x(shot.shot_id + ' · ' + (selected || '待选视频')) + '</summary>' +
      '<p class="text">' + x(shot.action) + '</p>' + progress + settings + candidates +
      '<details data-disclosure="context-' + x(shot.shot_id) + '"><summary>本镜首帧与接镜连续性 · 仅用于核对</summary><p class="muted">首帧是当前镜头自己的已选关键帧。上一镜和下一镜只用于核对动作、视线、道具与切点连续性，不作为本镜的首帧或生成参考。</p><div class="grid shot-comparison">' +
      (keyframe ? '<div><h4>已选首帧</h4>' + picture(keyframe,shot.shot_id + '首帧') + '</div>' : '') + neighbors.join('') + '</div></details></details>'
  }
  const selectedKeyframes = board ? board.data.shots.filter(shot => board.data.keyframes?.[shot.shot_id]).length : 0
  const defaultOrder = approved?.data.shots.map(s => s.shot_id) ?? []
  const requestedOrder = currentCut?.data.options?.order ?? defaultOrder
  const orderedIds = [...new Set([...requestedOrder, ...defaultOrder])].filter(shotId => defaultOrder.includes(shotId))
  const cutCards = orderedIds.map((shotId,index) => {
    const shot = approved.data.shots.find(item => item.shot_id === shotId)
    const asset = project.assets[project.selected[shotId]], saved = currentCut?.data.options?.trims?.[shotId]
    if (!shot || !asset) return ''
    return '<article class="cut-arrange-card" data-cut-shot="' + x(shotId) + '"><div class="cut-arrange-head"><div><div class="cut-arrange-title"><span data-cut-sequence>镜头 ' + (index+1) + '</span><code>' + x(shotId) + '</code><small>' + x(asset.ref) + '</small></div>' +
      '<p>' + x(shot.framing + ' · ' + shot.action) + '</p></div><div class="cut-order-actions">' +
      button('↑ 上移',el => moveCutCard(el,-1),'small ghost',index===0,'aria-label="上移镜头 '+(index+1)+'"') +
      button('↓ 下移',el => moveCutCard(el,1),'small ghost',index===orderedIds.length-1,'aria-label="下移镜头 '+(index+1)+'"') + '</div></div>' +
      '<details><summary>调整入点、出点</summary><div class="grid">' +
      label('入点（秒）','<input name="in_' + x(shotId) + '" type="number" min="0" step="0.001" value="' + (saved?.in_ms ?? 0)/1000 + '">') +
      label('出点（秒）','<input name="out_' + x(shotId) + '" type="number" min="0" step="0.001" value="' + (saved?.out_ms ?? asset.duration_ms)/1000 + '">') + '</div></details></article>'
  }).join('')
  const moveCutCard = (element,direction) => {
    const form = element.closest('form'), card = element.closest('[data-cut-shot]'), list = form?.querySelector('[data-cut-order-list]')
    if (!form || !card || !list) return false
    const sibling = direction < 0 ? card.previousElementSibling : card.nextElementSibling
    if (!sibling) return false
    if (direction < 0) list.insertBefore(card,sibling)
    else list.insertBefore(sibling,card)
    ;[...list.querySelectorAll('[data-cut-shot]')].forEach((item,index) => {
      item.querySelector('[data-cut-sequence]').textContent = '镜头 ' + (index+1)
      const up=item.querySelector('button[aria-label^="上移"]'), down=item.querySelector('button[aria-label^="下移"]')
      up.disabled=index===0; down.disabled=index===list.children.length-1
      up.setAttribute('aria-label','上移镜头 '+(index+1)); down.setAttribute('aria-label','下移镜头 '+(index+1))
    })
    form.querySelector('[data-cut-order-value]').value = JSON.stringify([...list.querySelectorAll('[data-cut-shot]')].map(item => item.dataset.cutShot))
    ;(direction < 0 ? card.querySelector('button[aria-label^="上移"]') : card.querySelector('button[aria-label^="下移"]'))?.focus()
    return false
  }
  const missingCutShots = defaultOrder.filter(id=>!adoptableVideos.has(project.selected[id]))
  const editCutForm = approved && director ? form('cut-edit',
    '<input type="hidden" name="order" data-cut-order-value value="' + x(JSON.stringify(orderedIds)) + '">' +
    '<div class="cut-arrangement"><div class="spread"><div><h3>最终镜头顺序</h3><p class="muted">用上下移动调整播放顺序；保存前不会影响当前版本。</p></div><span class="label">' + orderedIds.length + ' 个镜头</span></div>' +
    '<div class="cut-arrange-list" data-cut-order-list>' + cutCards + '</div></div>' +
    approved.data.shots.flatMap(s => s.dialogue).map(line => label(line.line_id + ' · ' + line.speaker_id, input('line_' + line.line_id,currentCut?.data.options?.dialogue?.[line.line_id] ?? line.text))).join('') +
    label('改动类型',select('rework',[option('tech','画面顺序或源对白技术修订'),option('story','改对白原意，退回剧本')])) +
    button('保存剪辑草稿', async el => {
      if (active(4) && !await confirmStageChange('保存新的剪辑草稿','画面、语言素材和各语种的成片确认')) return false
      const f = getForm(el)
      const dialogue = Object.fromEntries([...f].filter(([key]) => key.startsWith('line_')).map(([key,value]) => [key.slice(5),value]))
      const trims = Object.fromEntries(approved.data.shots.filter(s => f.has('in_' + s.shot_id)).map(s => [s.shot_id,{in_ms:Math.round(Number(f.get('in_' + s.shot_id))*1000),out_ms:Math.round(Number(f.get('out_' + s.shot_id))*1000)}]))
      const result = await save('cut',{order:JSON.parse(f.get('order')),dialogue,trims},{rework:f.get('rework')})
      if (result.type === 'script') switchTab('story')
    },'small primary',missingCutShots.length > 0)) : ''
  const editCut = currentCut?.status === 'approved' && editCutForm
    ? '<details data-disclosure="edit-approved-cut"><summary>修改已确认剪辑</summary>'+editCutForm+'</details>' : editCutForm
  const renderJoin = (left, right) => {
    const saved = project.join_reviews?.[left.shot_id + ':' + right.shot_id]
    const leftAsset = project.assets[left.video_ref], rightAsset = project.assets[right.video_ref]
    if (!leftAsset || !rightAsset) return '<p class="job-notice">此切点缺少已选视频，暂时无法连播。</p>'
    const end = left.out_ms ?? leftAsset.duration_ms, start = right.in_ms ?? 0
    const matches = saved && saved.board_ref === approved.ref && saved.left_ref === left.video_ref && saved.right_ref === right.video_ref && saved.left_out_ms === end && saved.right_in_ms === start
    let stopPlayback
    return '<div class="list-item join-review"><h4>' + x(left.shot_id + ' → ' + right.shot_id) + '</h4><p class="muted">' + x(left.video_ref + ' @ ' + end/1000 + ' 秒 → ' + right.video_ref + ' @ ' + start/1000 + ' 秒') + '</p>' +
      '<div class="grid">' + video(media(left.video_ref),left.shot_id) + video(media(right.video_ref),right.shot_id) + '</div>' +
      button('连播前后两秒', async el => {
        const [a,b] = el.closest('.join-review').querySelectorAll('video')
        stopPlayback?.()
        const controller = new AbortController()
        const { signal } = controller
        stopPlayback = () => { controller.abort(); a.pause(); b.pause() }
        a.pause(); b.pause(); a.currentTime = Math.max(left.in_ms ?? 0,end - 2000)/1000
        const disclosure = el.closest('details')
        disclosure?.addEventListener('toggle', () => { if (!disclosure.open) stopPlayback() }, {signal})
        const runNext = () => {
          if (!a.isConnected) return stopPlayback()
          if (a.currentTime < end/1000 && !a.ended) return
          a.removeEventListener('timeupdate',runNext)
          a.removeEventListener('ended',runNext)
          a.pause()
          b.currentTime = start/1000
          const stopAt = Math.min(start+2000,right.out_ms ?? rightAsset.duration_ms)/1000
          b.addEventListener('timeupdate', () => { if (!b.isConnected || b.currentTime >= stopAt) stopPlayback() }, {signal})
          b.addEventListener('ended', stopPlayback, {once:true,signal})
          b.play().catch(error => { if (!signal.aborted && error.name !== 'AbortError' && b.isConnected) flash('无法播放下一镜。',true) })
        }
        a.addEventListener('timeupdate',runNext,{signal})
        a.addEventListener('ended',runNext,{once:true,signal})
        try { await a.play() } catch (error) {
          stopPlayback()
          if (error.name !== 'AbortError') throw new Error('无法播放上一镜。')
        }
        return false
      },'small') + (saved ? '<p>' + x((!matches ? '历史结论，当前切点须重新检查：' : saved.decision === 'accept' ? '已通过：' : '需修改：') + saved.note) + '</p>' : '') +
      (director && currentCut.status === 'draft' ? form('join-' + left.shot_id, label('接镜意见',area('note',saved?.note ?? '')) + row(['accept','reject'].map(decision => button(decision === 'accept' ? '接镜通过' : '接镜退回',el => write('joins/' + encoded(left.shot_id),{cut_ref:currentCut.ref,next_shot_id:right.shot_id,left_ref:left.video_ref,right_ref:right.video_ref,left_out_ms:end,right_in_ms:start,decision,note:getForm(el).get('note')}),'small')).join(''))) : '') + '</div>'
  }
  const desktopShots = Boolean(board?.data.shots.length)
  const cutPairs = approved?.data.join_checks && currentCut && (desktopShots || currentCut.status === 'draft') ?
    currentCut.data.cut.slice(0,-1).map((left,i) => [left, currentCut.data.cut[i+1]]) : []
  const cutPanel = card('<div id="shot-stitching" tabindex="-1">'+statusHeading('分镜拼接与接镜',currentCut) + version(currentCut) +
    '<p class="muted">用已选镜头视频调整顺序和入出点，保存画面基准后，就能生成整段拼接预览。</p>' +
    (cut && !cutCurrent ? '<p class="job-notice">上一版分镜已更新，旧画面基准不能继续使用。保存新的画面基准后会按当前镜头顺序重新检查接镜；旧版仍保留在历史版本中。</p>' : '') +
    (!approved ? '<p class="job-notice">请先确认分镜脚本并选用各镜头的视频。</p>' :
      missingCutShots.length ? '<p class="job-notice">待选用视频：'+x(missingCutShots.join('、'))+'</p>'+row(
        missingCutShots.map(id=>button('去选 '+id,()=>{selectedShotId=id;shotSection='video';requestAnimationFrame(()=>document.getElementById('shot-inspector')?.scrollIntoView({block:'start'}))},'small ghost')).join('')) :
      !currentCut ? '<p class="job-notice">已选齐镜头。调整顺序和入出点并保存剪辑草稿后，可以生成拼接预览。</p>' : '') +
    (currentCut ? '<p class="muted">采用 ' + currentCut.data.cut.length + ' 镜 · ' + currentCut.data.duration_ms/1000 + ' 秒 · ' +
      (currentCut.data.preview_ref ? '已有整段预览' : '待生成整段预览') +
      (Math.abs(currentCut.data.duration_ms - (cur('brief')?.data.target_duration_ms ?? 36000)) > 3000 ? ' · 请核对与目标时长的差异' : '') + '</p>' : '') +
    (currentCut?.data.preview_ref ? video(media(currentCut.data.preview_ref),'画面拼接预览') : '') +
    (director && currentCut?.status === 'draft' ? row(generation('rough',{},currentCut.data.preview_ref ? '重新生成拼接预览' : '生成拼接预览')) : '') +
    '</div>' + editCut + (cutPairs.length ? '<div class="shot-join-checks"><h3>逐个检查切点</h3>'+cutPairs.map(([left,right]) =>
      '<details id="cut-join-'+x(left.shot_id)+'-'+x(right.shot_id)+'"><summary>'+x(left.shot_id+' → '+right.shot_id)+'</summary>'+renderJoin(left,right)+'</details>').join('')+'</div>' : '')+
    (director && currentCut?.status === 'draft' && currentCut.data.preview_ref ? row(approve(4,currentCut,{},'确认当前画面与接镜')) : '') +
    history('cut',null,{readOnly}), 'cut-workspace')
  const arrangement = director && board && script ? shotArrangement(board, script.data) : ''
  const confirmBoard = director && board?.status === 'draft' ? row(approve(3,board)) : ''
  const boardHistory = history('storyboard',null,{readOnly})
  const stitchLink = button('分镜拼接', () => {
    const panel = document.getElementById('shot-stitching')
    panel?.scrollIntoView({block:'start'})
    panel?.focus({preventScroll:true})
    return false
  },'small ghost',false,'aria-controls="shot-stitching"')
  if (!desktopShots) {
    const plan = card(statusHeading('分镜与视频',board) + version(board) + row(stitchLink) + boardControls + boardNotices +
      (!script ? '<p class="muted">剧情剧本确认后开放分镜脚本转换。</p>' : '') +
      (board ? '<div class="list">'+board.data.shots.map((shot,index) => renderKeyframe(shot,index)).join('')+'</div>' : '') +
      arrangement + confirmBoard + boardHistory)
    return plan + cutPanel
  }
  const draftShots = board.data.shots

  const approvedShots = approved?.data.shots ?? []
  const draftById = new Map(draftShots.map(shot => [shot.shot_id,shot]))
  const approvedById = new Map(approvedShots.map(shot => [shot.shot_id,shot]))
  const shots = draftShots.concat(approvedShots.filter(shot => !draftById.has(shot.shot_id)))
  const selected = selectedShotId==null ? shots[0] : shots.find(shot => selectedShotId === shot.shot_id)
  if (!selected) return card('<p>原镜头已失效，请重新选择。</p>'+row(shots.map(shot =>
    button(shot.shot_id,()=>{selectedShotId=shot.shot_id},'small')).join('')))
  const sections=String(selected.action ?? '').split(/(?=\[\d+(?:\.\d+)?-\d+(?:\.\d+)?s\])/).map(s=>s.trim()).filter(Boolean)
  let cameraIndex=0
  const actionView=sections.length>1 && sections.every(s=>/^\[\d+(?:\.\d+)?-\d+(?:\.\d+)?s\]/.test(s))
    ? '<div class="group-cuts"><strong>本组 '+groupCount(selected)+' 镜 · '+sections.length+' 个时段 · 同一次视频生成</strong><ol>'+
      sections.map(s=>{
        const end=s.indexOf(']')
        if(!s.slice(end+1).trim().startsWith('延续'))cameraIndex++
        return '<li><span>'+x(s.slice(1,end-1).replace('-','–'))+' 秒</span>'+x('镜头 '+cameraIndex+' · '+s.slice(end+1).trim())+'</li>'
      }).join('')+'</ol></div>'
    : '<p class="muted text">'+x(selected.action)+'</p>'
  const selectedId = selected.shot_id
  const selectedDraft = draftById.get(selectedId)
  const selectedApproved = approvedById.get(selectedId)
  const shotBoard = selectedDraft ? board : approved
  const keyframe = shotBoard.data.keyframes?.[selectedId]
  const comparisonShots = shotBoard.data.shots
  const index = comparisonShots.findIndex(shot => shot.shot_id === selectedId)
  const videoState = shot => {
    if (project.selected[shot.shot_id]) return '已选视频'
    const videoBoard = approved ?? board

    const previous = latestJob('video',job => !job.plan.prompt_only && !job.plan.language && job.plan.shot_id === shot.shot_id && job.plan.context.board === videoBoard.ref)
    return { queued:'视频排队中',running:'视频生成中',awaiting_query:'视频待查询',failed:'视频失败' }[previous?.state] ??
      (allVideos.some(asset => asset.shot_id === shot.shot_id && adoptableVideos.has(asset.ref)) ? '有视频待选' : '待生成视频')
  }
  const list = '<nav class="shot-list" aria-label="镜头列表">' +
    shots.map((shot,position) => button('视频组 '+(position+1)+' · '+shot.shot_id, () => {
      selectedShotId = shot.shot_id
      requestAnimationFrame(() => {
        const workspace = document.querySelector('.shot-workspace')
        const header = document.querySelector('.site-header')
        if (workspace && header && workspace.getBoundingClientRect().top < header.getBoundingClientRect().bottom)
          workspace.scrollIntoView({block:'start'})
        document.getElementById('shot-choice-'+shot.shot_id)?.focus({preventScroll:true})
      })
    }, 'shot-choice-button '+(shot.shot_id === selectedId ? 'active' : 'ghost'), false,
    'id="shot-choice-'+x(shot.shot_id)+'" aria-pressed="'+(shot.shot_id === selectedId)+'" aria-controls="shot-inspector"',
    groupCount(shot)+' 镜 · '+shot.duration_ms/1000+' 秒' +
      ' · '+videoState(shot))).join('')+'</nav>'
  const sectionTabs = '<nav class="shot-section-tabs" aria-label="当前镜头制作" role="tablist">' +
    Object.entries({script:'文字分镜',visual:'视觉分镜',video:'视频制作',join:'接镜'}).map(([key,title]) => button(title, () => {
      shotSection = key
      requestAnimationFrame(() => document.getElementById('shot-section-'+key)?.focus({preventScroll:true}))
    },'small '+(key === shotSection ? 'active' : 'ghost'), false,
    'id="shot-section-'+key+'" role="tab" aria-selected="'+(key === shotSection)+'" aria-controls="shot-inspector" tabindex="'+(key === shotSection ? '0' : '-1')+'"')).join('')+'</nav>'
  let section
  if (shotSection === 'video') {
    const videoShot = selectedApproved ?? (!approved ? selectedDraft : null)
    const videoShots = approved ? approvedShots : draftShots
    section = videoShot ? renderVideo(videoShot,videoShots.indexOf(videoShot),videoShots,true) :
      '<div class="preview-lock"><b>本镜视频尚未开放</b><p>'+x('请先确认包含本段的新版分镜。')+'</p></div>'
  } else if (shotSection === 'join') {
    const neighbor = (adjacent, previous) => {
      if (!adjacent) return ''
      const side = previous ? '上一镜' : '下一镜'
      const ref = project.selected[adjacent.shot_id]
      return '<div class="list-item"><h4>'+x(side+' · '+adjacent.shot_id)+'</h4><p class="text">'+x(previous ? adjacent.end_state : adjacent.start_state)+'</p>' +
        (ref ? video(media(ref),side+' '+ref) : '<p class="muted">该镜暂无已选视频。</p>')+'</div>'
    }
    const relevantPairs = cutPairs.filter(pair => pair.some(shot => shot.shot_id === selectedId))
    const joinChecks = relevantPairs.length ? '<div class="shot-join-checks"><h4>画面基准接镜</h4>'+relevantPairs.map(([left,right]) =>
      button('查看切点 '+left.shot_id+' → '+right.shot_id,()=>{
        const detail = document.getElementById('cut-join-'+left.shot_id+'-'+right.shot_id)
        if (detail) { detail.open=true;detail.scrollIntoView({block:'start'}) }
        return false
      },'small ghost')).join('')+'</div>' : ''
    section = '<p class="muted">接镜参考 · '+x(shotBoard.ref)+'。相邻镜头只供对照。</p><div class="shot-continuity-grid">'+
      neighbor(comparisonShots[index-1],true)+'<div class="list-item"><h4>本镜起始画面与承接</h4><p class="text">'+x(selected.start_state)+'</p><p class="text">'+x(selected.continuity)+'</p>' +
      (keyframe ? picture(keyframe,selectedId+'已选首帧') : '<p class="muted">本镜尚未选择关键帧。</p>')+'</div>' +
      neighbor(comparisonShots[index+1],false)+'</div>'+joinChecks
  } else {
    if(shotSection==='visual'){
      const images=Object.values(project.assets).filter(a=>['visual_board','visual_panel'].includes(a.purpose)&&a.shot_id===selectedId)
      const grids=images.filter(a=>a.purpose==='visual_board')
      section='<p class="muted">按时间顺序预览整段构图和动作。可在视频制作中选作参考，预览图不会自动成为首帧。</p>'+
        images.map(a=>picture(a.ref,a.ref)+(director&&!readOnly&&selectedDraft&&a.purpose==='visual_panel'?button('选作严格首帧',()=>addBoardAsset('keyframes',selectedId,a.ref,'已选用单格'),'small ghost'):'')).join('')+
        (director&&selectedDraft&&!readOnly?form('visual-'+selectedId,
          label('预览方式',select('layout',['按切镜分格','连续动作分格',...(grids.length?['单格重绘']:[])].map(t=>option(t,t))))+
          label('排版',select('grid',['按内容安排','2×2','3×3','4×4','5×5'].map(t=>option(t,t))))+
          (grids.length?label('单格重绘依据（仅重绘时使用）',select('panel_source',grids.reverse().map(a=>option(a.ref,a.ref)))):'')+
          label('画面要求或重绘格号',area('notes',''))+
          preparePromptButton('visual_board',el=>{
            const f=getForm(el),single=f.get('layout')==='单格重绘'
            if(single&&!f.get('notes').trim())throw new Error('请指定重绘格号或时刻')
            return {shot_id:selectedId,...(single?{panel_source:f.get('panel_source')}:{}),task_request:[f.get('layout'),single?'只输出一幅画面':f.get('grid'),f.get('notes')].join('。')}
          },'生图','视觉分镜'))+promptPlanEditor('visual_board',{shot_id:selectedId}):'')
    }else{
      section=actionView+[['运镜',selected.camera],['对白',(selected.dialogue??[]).map(l=>l.speaker_id+' · '+l.text).join(' / ')],['起始',selected.start_state],['结束',selected.end_state],['衔接',selected.continuity],['道具',propSources(shotBoard.data.production?.[selectedId]??{}).map(a=>a.role).join('、')]]
        .filter(([,value])=>value).map(([name,value])=>'<p><strong>'+name+'</strong>　'+x(value)+'</p>').join('')+
        (selectedDraft?'<details><summary>本段服装</summary>'+wardrobeControls(board,selectedDraft,script.data.characters,director)+'</details>':'')
    }
  }
  const arrangeLink = arrangement ? button('编排分镜', () => {
    const editor = document.querySelector('.shot-arrangement')
    if (editor) editor.open = true
    editor?.scrollIntoView({block:'start'})
    return false
  },'small ghost') : ''
  const tools = boardControls ? '<details class="shot-board-tools" data-disclosure="shot-board-tools"><summary>分镜操作</summary>'+boardControls+'</details>' : ''
  return card(statusHeading('分镜和画面',board) + '<div class="shot-board-summary"><div>'+version(board)+'<span class="muted">'+x(boardDurationLabel(draftShots,board.data.total_duration_ms)+' · 已选首帧 '+selectedKeyframes)+'</span></div>' +
    '<div class="row">'+arrangeLink+stitchLink+confirmBoard+'</div></div>'+boardNotices+
    '<div class="shot-workspace">' + list + '<div class="shot-selected"><div class="spread"><h3>'+x(selectedId+' · '+selected.framing)+'</h3><small>'+x(selected.duration_ms/1000+' 秒')+'</small></div>' +
    sectionTabs+
    '<section id="shot-inspector" data-inspected-shot="'+x(selectedId)+'" role="tabpanel" aria-labelledby="shot-section-'+shotSection+'">'+section+'</section></div></div>'+tools,
    'shot-desk-card')+arrangement+cutPanel+boardHistory
}
function languageTabs() {
  return '<div class="row actions" aria-label="目标语种">' +
    productionLanguages().map(lang => button(languageLabel(lang),() => { language=lang; focus='' },
      lang === language ? 'active' : 'ghost',false,'aria-pressed="'+(lang===language)+'"',
      languageProgress(lang))).join('') + '</div>'
}
function waitingForChineseMaster() {
  return languageTabs() + card('<h2>'+x(languageLabel(language))+' · 待中文母版验收</h2>'+
    '<p class="muted">中文成片通过验收后，将开放该语种的译文确认、视频制作和成片验收。</p>'+
    row(button('查看中文母版进度',()=>{language='zh-CN';switchTab(active(5,'zh-CN') ? 'delivery' : 'language')},'small primary')))
}
function languagePage(readOnly = false) {
  const cut = active(4)
  const cutData = cut ? project.artifacts[cut.artifact_ref]?.data?.cut : null
  const item = cur('language', language)
  const usable = item?.upstream === cut?.ref && item?.status !== 'needs_recheck'
  const director = is('director') && !readOnly
  const confirmed = active(5,language)
  const lockedVersion = item?.status === 'approved'
  const editable = director && !lockedVersion
  if (!productionLanguages().length) return card('<h2>交付语种</h2><p class="muted">等待运营在需求页选择交付语种。</p>')
  if (language !== 'zh-CN' && !active(6,'zh-CN')) return waitingForChineseMaster()
  const options = Object.values(project.assets).filter(a => a.kind === 'audio' && a.language === language)
  const board = project.artifacts[active(3)?.artifact_ref]
  const localizedVideos = Object.values(project.assets).filter(a => a.kind === 'video' && a.localized && a.language === language)
  const adoptable = new Set(project.adoptable_videos)
  const localizedReady = language === 'zh-CN' || Boolean(board?.data.shots.length) && board.data.shots.every(shot => adoptable.has(project.localized_selected?.[language]?.[shot.shot_id]))
  const currentMusic = item?.data.preview_manifest?.music?.asset_ref
  const musicAssets = Object.values(project.assets).filter(asset => asset.purpose === 'music' || asset.ref.startsWith('bgm@'))
  const localizedPanel = editable && language !== 'zh-CN' && cut && usable && item?.data.reviewed === true ? (() => {
    const selectedCount = board?.data.shots.filter(shot => adoptable.has(project.localized_selected?.[language]?.[shot.shot_id])).length ?? 0
    return card('<div class="spread"><h2>' + x(langs[language] + '专属对白视频') + '</h2><span class="tag ' + (selectedCount === board?.data.shots.length ? 'approved' : 'pending_review') + '">' + x(selectedCount + ' / ' + (board?.data.shots.length ?? 0) + ' 已选用') + '</span></div>' +
      '<p class="muted">每个语言单独生成视频。系统会把该语言已经校对的对白写入视频提示词，由所选视频模型生成对应语言的表演和原生声音；不要用中文视频再做翻译配音。</p>' +
      row(button('批量生成'+languageLabel(language)+'镜头',async()=>{
        const selectedLanguage=language
        const choice=await chooseJobModels('video',{localized_batch:true,language:selectedLanguage,video_mode:board.data.shots.some(s=>localizedMode(s.shot_id).video_mode==='references')?'references':'first_frame'},'将提交尚无可用候选的'+languageLabel(selectedLanguage)+'镜头，可能产生视频费用。已选或正在生成的镜头会跳过。',true); if (!choice) return false
        const {result:ids,operation_id}=await writeDetailed('jobs/localized-batch',{language:selectedLanguage,...choice})
        const failed=project?.operations?.[operation_id]?.items?.filter(i=>i.state==='creation_failed').length??0
        for (const id of ids) watchBackgroundJob(id,'video')
        if(failed)return flash('已排队 '+ids.length+' 项，创建失败 '+failed+' 项。请在任务与用量中核对批次。')
        flash(ids.length ? '已提交 '+ids.length+' 个'+languageLabel(selectedLanguage)+'镜头，请看片后选用。' : '当前没有需要补生成的镜头。')
      },'small primary',runtime.text_only || localizedReady)) +
      (board ? '<div class="list">' + board.data.shots.map(shot => {
        const selected = project.localized_selected?.[language]?.[shot.shot_id]
        const selectedCurrent = selected && adoptable.has(selected) ? selected : null
        const versions = localizedVideos.filter(asset => asset.shot_id === shot.shot_id && adoptable.has(asset.ref))
        const dialogue = item.data.lines.filter(line => line.shot_id === shot.shot_id).map(line => line.target_text).join(' / ')
        const previous = latestJob('video', job => job.plan.language === language && job.plan.shot_id === shot.shot_id)
        return '<div class="list-item"><div class="spread"><h3>' + x(shot.shot_id + ' · ' + shot.framing) + '</h3><span class="tag ' + (selectedCurrent ? 'approved' : 'draft') + '">' + x(selectedCurrent ? '已选用 ' + selectedCurrent : selected ? '旧选版需重做' : '待生成/选用') + '</span></div>' +
          '<p class="text">' + x(dialogue || '本镜无对白，仅保留环境声与表演声音') + '</p>' +
          form('localized-video-'+language+'-'+shot.shot_id,
            row(button('生成'+langs[language]+'视频',()=>job('video',{shot_id:shot.shot_id,language,...localizedMode(shot.shot_id)}),(previous?.state === 'failed' ? 'ghost small' : 'small'),runtime.text_only) +
              promptTools('video',()=>({shot_id:shot.shot_id,language}),'视频'))) +
          previewPanel(taskPreviewKey('video',{shot_id:shot.shot_id,language})) +
          promptPlanEditor('video',{shot_id:shot.shot_id,language}) +
          generatedPromptReport('video:'+language+':'+shot.shot_id,'video',job=>job.plan.language===language&&job.plan.shot_id===shot.shot_id) +
          '<div class="grid shot-comparison">' + versions.map(version => '<div class="list-item"><div class="spread"><b>' + x(version.ref) + '</b><span>' + x((version.duration_ms/1000)+' 秒') + '</span></div>' +
            video(media(version.ref),version.ref) +
            (version.human_review ? '<p class="muted">' + x((version.human_review.decision === 'accept' ? '已通过：' : '已退回：') + version.human_review.note) + '</p>' : '') +
            form('localized-review-'+version.ref,label('看片结论',area('note',version.human_review?.note ?? '', 'small')) +
              row(button('看片通过并采用',el=>selectShotCandidate(el,shot.shot_id,version.ref,'accept',language),'small') +
                button('退回此版本',el=>selectShotCandidate(el,shot.shot_id,version.ref,'reject',language),'small ghost'))) +
            '</div>').join('') + (versions.length ? '' : '<p class="muted">还没有该语言的视频候选。</p>') + '</div></div>'
      }).join('') + '</div>' : '<p class="muted">当前还没有已确认的分镜。</p>') +
      (selectedCount !== (board?.data.shots.length ?? 0) ? '<p class="job-notice">完成每个镜头的该语言视频选用后，才能生成同步预览并做' + checkpointName(5) + '。</p>' : ''))
  })() : ''
  const lineEditor = usable && item ? item.data.lines.map((line,index) => {
    const latest = latestJob('dubbing',j => j.plan.language === language && j.plan.line?.line_id === line.line_id)
    const shot = cutData?.find(entry => entry.shot_id === line.shot_id)
    const sourceVideo = language === 'zh-CN' ? shot?.video_ref : project.localized_selected?.[language]?.[line.shot_id]
    const nativeAudio = project.assets[sourceVideo]?.audio && !item.data.lines.some(entry => entry.shot_id === line.shot_id && entry.audio_ref)
    const waveRef = line.audio_ref || project.localized_selected?.[language]?.[line.shot_id] || project.selected[line.shot_id]
    const start = shot?.start_ms ?? 0, duration = shot?.duration_ms ?? 1
    const left = Math.max(0, Math.min(100, (line.subtitle_start_ms - start) / duration * 100))
    const width = Math.max(2, Math.min(100 - left, (line.subtitle_end_ms - line.subtitle_start_ms) / duration * 100))
    const dubbingControls = label('配音片段', select('audio' + index, [option('','请选择'), ...options.filter(a => a.purpose === 'dubbing' || a.ref.includes('_' + line.line_id + '_')).map(a => option(a.ref,a.ref + ' · ' + a.duration_ms/1000 + ' 秒', a.ref === line.audio_ref))])) +
      label('配音起点（毫秒）',input('as'+index,line.audio_start_ms,'number')) +
      row(generation('dubbing',{language,line_id:line.line_id},'生成配音',latest && ['succeeded','failed'].includes(latest.state) ? latest : undefined)) +
      (language === 'th' ? label('上传备用配音','<input type="file" name="fallback'+index+'" accept="audio/*">') +
        button('上传泰语片段', el => fileUpload(el,'fallback'+index,'dubbing'),'small') : '')
    const voiceEditor = language !== 'zh-CN' && !item.data.reviewed ? '' : nativeAudio
      ? '<details><summary>沿用原生音轨，可在音轨不可用时补录</summary>' + dubbingControls + '</details>'
      : dubbingControls
    const timeline = '<div class="audio-wave" data-waveform-src="' + x(waveRef ? media(waveRef) : '') + '"><div class="audio-wave-bars"></div><i class="audio-wave-range" data-bar-left="'+left+'" data-bar-width="'+width+'"></i></div>' +
      '<div class="grid timeline-controls">' +
        label('字幕起点', '<input name="ss'+index+'" type="range" min="'+start+'" max="'+(start+duration-10)+'" step="10" value="'+line.subtitle_start_ms+'">') +
        label('字幕终点', '<input name="se'+index+'" type="range" min="'+(start+1)+'" max="'+(start+duration)+'" step="10" value="'+line.subtitle_end_ms+'">') +
      '</div><p class="muted">镜头 '+x(shot?.shot_id ?? line.shot_id)+'：'+x(start/1000+'–'+(start+duration)/1000+' 秒')+'；拖动字幕起止点，保存时校验不跨镜。</p>'
    const speaker = project.artifacts[active(2)?.artifact_ref]?.data.characters?.find(person=>person.character_id === line.speaker_id)?.name ?? line.speaker_id
    return '<div class="list-item"><div class="spread"><h3>' + x(line.shot_id + ' · ' + speaker) + '</h3><small>' + x(line.line_id) + '</small></div><p>' + x(line.source_text) + '</p>' +
      timeline +
      (editable ? label('配音文本',language === 'zh-CN' ? '<p>' + x(line.target_text) + '</p>' : input('text' + index,line.target_text)) +
        label('字幕文字', input('sub' + index,line.subtitle_text ?? line.target_text)) +
        voiceEditor : '<p class="muted">字幕 · ' + x(line.subtitle_text ?? line.target_text) + '</p>') +
      (line.audio_ref ? audio(line.audio_ref,line.line_id + ' 已保存配音') : '') + '</div>'
  }).join('') : ''
  const editor = item && usable ? (editable ?
    form('language-edit','<div class="list">' + (lineEditor || '<p>本片无对白。确认后可继续制作语言版本。</p>') + '</div>' + row(button(language === 'zh-CN' ? '保存字幕与音轨' : item.data.reviewed ? '保存并重新确认'+languageLabel(language)+'译文' : '确认'+languageLabel(language)+'译文',el => {
      const f = getForm(el)
      const lines = item.data.lines.map((line,i) => {
        const ref = f.get('audio'+i)
        return { ...line, target_text:f.get('text'+i) ?? line.target_text, subtitle_text:f.get('sub'+i), audio_ref:ref || null, audio_duration_ms:project.assets[ref]?.duration_ms ?? null,
          audio_start_ms:f.has('as'+i) ? Number(f.get('as'+i)) : line.audio_start_ms, subtitle_start_ms:Number(f.get('ss'+i)), subtitle_end_ms:Number(f.get('se'+i)) }
      })
      return save('language',{lines,reviewed:true},{language})
    },'primary'))) : '<div id="language-edit"><div class="list">' + lineEditor + '</div></div>') : ''
  const reopen = director && lockedVersion && usable && item ? '<p class="muted">'+
    (confirmed && !confirmed.delivery_manifest ? '旧语言确认缺少本轮合成清单。沿用现有对白和字幕新建草稿后，生成并确认一次同步预览即可继续合成。' :
      '此版本已确认。如需修改对白、音轨或字幕，请新建稿件并重新确认同步预览。')+'</p>'+
    row(button(confirmed && !confirmed.delivery_manifest ? '沿用已有语言素材新建草稿' : '修改已确认语言素材',async()=>{
      if (!await confirmStageChange('新建'+languageLabel(language)+'语言素材草稿','该语种的同步预览和成片确认')) return false
      await save('language',{lines:item.data.lines,reviewed:item.data.reviewed},{language})
    },'small ghost')) : ''
  const previewControls = editable && usable && item?.status === 'draft' && item.data.reviewed === true ?
    card('<h2>同步预览与语言确认</h2>'+
    (!localizedReady ? '<p class="job-notice">请先在上方为每个镜头选用'+x(languageLabel(language))+'视频，再生成整段同步预览。</p>' : '')+
    form('language-preview', label('背景音乐 · 可选', select('music_ref', [
      option('', '不使用背景音乐'), ...musicAssets.map(asset => option(asset.ref, asset.filename ?? asset.ref, asset.ref === currentMusic)),
    ])) +
    label('上传背景音乐 · 可选', '<input type="file" name="musicfile" accept="audio/*">') +
    row(button('上传音乐', el => fileUpload(el, 'musicfile', 'music'), 'small') +
      (runtime.mode === 'mock' ? generation('music', {}, '生成模拟音乐') : '') +
      button('生成同步预览', el => job('preview', { language, music_ref:getForm(el).get('music_ref') }), 'small', !localizedReady))) +
    '<p class="muted">未选择背景音乐时，保留各镜头对白、环境声和动作声。</p>' +
    (item.data.preview_ref ? video(media(item.data.preview_ref),languageLabel(language)+'同步预览') : '') +
    (item.data.preview_manifest ? row(approve(5,item,{preview_ref:item.data.preview_ref},'确认'+languageLabel(language)+'同步预览')) : '')) : ''
  return languageTabs() + card(statusHeading(languageLabel(language) + '语言素材',item) + version(item) +
    (!cut ? '<p class="muted">' + checkpointName(4) + '完成后开放中文制作。</p>' : director && (!item || !usable)
      ? row(generation('translate',{language},language === 'zh-CN' ? '载入中文对白' : '开始'+languageLabel(language)+'制作 · 生成译文')) : '') +
    (language !== 'zh-CN' && usable && item && !item.data.reviewed ? '<p class="job-notice">请逐句核对并确认译文。确认后开放该语种的镜头生成和合成。</p>' : '') +
    (lockedVersion && usable && item.data.preview_ref ? video(media(item.data.preview_ref), languageLabel(language) + '同步预览') : '') +
    reopen + editor + (editable && usable && item ? revisionPanel({ref:item.ref},item.data.lines.flatMap((line,i)=>revisionFields(['lines',i],
      language === 'zh-CN' ? [['subtitle_text','字幕']] : [['target_text','译文'],['subtitle_text','字幕']],line.line_id))) : '') +
    history('language',language,{readOnly:!director})) + localizedPanel + previewControls
}
function deliveryReviewForm(item) {
  return form('delivery-review-' + item.ref,
    '<label class="label-inline"><input type="checkbox" name="content_checked">已看片并确认内容可交付</label>' +
    label('审核意见（退回时必填）',area('note','')) +
    '<div class="grid">' +
    label('问题开始（秒，可选）','<input name="start" type="number" min="0" step="0.001">') +
    label('问题结束（秒，可选）','<input name="end" type="number" min="0" step="0.001">') + '</div>' +
    row(button('通过此版本',async el => {
      const data = getForm(el)
      await decision(6,item,'approve', {
        file_ref:item.data.file_ref, content_checked:data.has('content_checked'), note:data.get('note'),
      })
      flash('已确认 ' + item.ref)
    },'primary') + button('退回修改',el => {
      const data = getForm(el)
      const milliseconds = name => data.get(name) === '' ? null : Math.round(Number(data.get(name)) * 1000)
      return decision(6,item,'return', {
        file_ref:item.data.file_ref, note:data.get('note'), start_ms:milliseconds('start'), end_ms:milliseconds('end'),
      })
    },'small')))
}
function archivedDeliveries(){
  if(!is('operations'))return ''
  const rows=Object.values(project.artifacts).filter(a=>a.type==='delivery'&&!productionLanguages().includes(a.language)&&a.status==='approved')
  if(!rows.length)return ''
  return '<details><summary>已移出制作范围的历史交付文件</summary>'+rows.map(a=>{
    const right=project.delivery_rights?.[a.ref]
    return '<p>'+x(languageLabel(a.language)+' · '+a.ref)+' '+(right?
      '<a href="'+x(base()+'/deliveries/'+encoded(a.ref)+'/download')+'">下载历史验收版</a> '+revokeDelivery(a):
      '未授权下载')+'</p>'
  }).join('')+'</details>'
}
function revokeDelivery(item){
  return button('撤回此文件交付授权',async()=>{
    if(await confirmAction('撤回 '+item.ref+' 的下载权限？已下载的副本不受影响。'))await write('delivery-revoke',{ref:item.ref,file_ref:item.data.file_ref})
  },'small ghost')
}
function deliveriesPage() {
  const director = is('director')
  if (language !== 'zh-CN' && !active(6,'zh-CN')) return archivedDeliveries()+waitingForChineseMaster()
  const check5 = active(5,language)
  const target = cur('delivery',language)
  const currentDelivery = target?.upstream === check5?.ref ? target : null
  const returnedJob = currentDelivery?.status === 'returned' ? latestJob('assemble', j => j.result?.artifact_ref === currentDelivery.ref && j.state === 'succeeded') : null
  const assemblyJob = latestJob('assemble', j => j.plan.language === language && j.plan.context.check5 === check5?.ref)
  const retryJob = returnedJob ?? (assemblyJob?.state === 'failed' ? assemblyJob : null)
  const all = Object.values(project.artifacts).filter(a => a.type === 'delivery' && a.language === language).reverse()
  const approved = item => Object.values(project.confirmations).some(c =>
    c.step === 6 && c.artifact_ref === item.ref && c.file_ref === item.data.file_ref)
  const accepted = active(6,language)
  const acceptedDelivery = accepted && all.find(item => accepted.artifact_ref === item.ref && accepted.file_ref === item.data.file_ref)
  const confirmedManifest = check5?.delivery_manifest
  const composer = director && productionLanguages().length && (!accepted || completedEdit) && !['draft','pending_review'].includes(currentDelivery?.status)
    ? card('<h2>制作' + languageLabel(language) + '成片</h2>' +
      (!confirmedManifest ? '<p class="muted">'+(check5
        ? '旧语言确认缺少合成清单。已有验收文件仍可查看，重新制作需沿用旧稿生成并确认一次同步预览。'
        : '请先在语言素材页生成并确认整段同步预览。')+'</p>'+
        row(button(check5 ? '返回语言素材更新同步预览' : '去确认同步预览',()=>switchTab('language'),'small primary'))
        : '<p class="muted">使用已确认的剪辑、字幕和音轨。背景音乐 '+
          x(project.assets[confirmedManifest.music?.asset_ref]?.filename ?? confirmedManifest.music?.asset_ref ?? '无')+'。</p>'+
          row(button(retryJob ? '重新合成成片' : '合成成片',()=>job('assemble',{
            language,...(retryJob ? {retry_of:retryJob.id} : {}),
          }),'primary', ['queued','running'].includes(assemblyJob?.state)))), 'delivery-composer') : ''
  const renderDelivery = (item, primary = false) => {
    const href = base() + '/deliveries/' + encoded(item.ref)
    const wasApproved = approved(item)
    const review = item.delivery_review
    const currentBasis = item.upstream === check5?.ref
    const player = video(href + '/preview', langs[language] + '成片 ' + item.ref)
    const reviewNote = (review ? '<p class="muted">' + x('验收文件 ' + review.file_ref +
        (review.range ? ' · 问题时间 ' + review.range.start_ms/1000 + '–' + review.range.end_ms/1000 + ' 秒' : '')) + '</p>' : '') +
      (review?.decision === 'approve' && review.note ? '<p class="text">' + x(review.note) + '</p>' : '')
    const controls = (director && currentDelivery === item && item.status === 'draft' ? row(button(project.members.reviewer ? '提交历史审核验收' : '提交运营验收',() => submit(item),'primary')) : '') +
      (is(project.members.reviewer ? 'reviewer' : 'operations') && currentDelivery === item && item.status === 'pending_review' ? deliveryReviewForm(item) : '')
    const approvedFile=Object.values(project.confirmations).find(c=>c.step===6&&c.artifact_ref===item.ref)
    const granted=approvedFile?.delivery_allowed??project.artifacts[approvedFile?.basis?.brief]?.data?.target_languages?.includes(language)
    const revoked=project.delivery_revocations?.[item.ref]
    const canDownload=!revoked&&is('operations')&&wasApproved&&(project.delivery_rights?.[item.ref]??(granted||project.delivery_grants?.[item.ref]))
    const grant= !canDownload&&is('operations')&&project.languages.includes(language)&&approvedFile&&(revoked||language==='zh-CN'&&approvedFile.delivery_allowed!==true&&project.active['6:zh-CN']===approvedFile.ref)
      ? row(button(revoked?'重新授权此文件':'将此母版转为交付版',async()=>{
        if(await confirmAction('将已验收的 '+item.ref+'（'+item.data.file_ref+'）设为可下载交付版？'))await write('delivery-grant',{ref:item.ref,file_ref:item.data.file_ref})
      },'small')):''
    const download = canDownload ? row('<a class="btn primary" href="' + x(href + '/download') + '">下载验收版 MP4</a>'+revokeDelivery(item)) : grant
    const manifest = show(item.data,'查看合成清单')
    const outdated = !currentBasis ? '<p class="job-notice">历史版本：基于 ' + x(item.upstream ?? '更早确认') + ' 合成，当前语言确认为 ' + x(check5?.ref ?? '待完成') + '。原文件继续保留' + (canDownload ? '，运营仍可下载' : '') + '；本轮需要重新合成。</p>' : ''
    if (primary) {
      const status = item === acceptedDelivery ? '本轮已验收' : wasApproved ? '历史验收版' :
        item === currentDelivery ? '本轮成片' : '历史成片'
      const detail = wasApproved && !acceptedDelivery ? '<p class="muted">此文件已通过历史验收。本轮成片仍待完成验收。</p>' : ''
      return card(statusHeading(languageLabel(language) + '成片预览', null) +
        '<div class="delivery-preview" id="delivery-preview">' + player +
        '<div class="delivery-preview-details"><div class="row"><strong>' + status + '</strong>' + tag(item.status) + '</div>' +
        version(item) + detail + download + controls + note(item) + outdated + reviewNote + manifest + '</div></div>', 'delivery-primary')
    }
    return card(statusHeading(item.ref,item) + version(item) + note(item) + outdated + player + reviewNote +
      controls + download + manifest)
  }
  const empty = '<h2>成片交付</h2><p class="muted">当前语种暂无成片。</p>'
  const languages = archivedDeliveries()+(desktopWorkspace.matches && productionLanguages().length === 1 ? '' : languageTabs())
  if (!desktopWorkspace.matches || !all.length)
    return languages + composer + (all.map(item => renderDelivery(item)).join('') || card(empty))
  const primary = acceptedDelivery ?? currentDelivery ?? all.find(approved) ?? all[0]
  const earlier = all.filter(item => item !== primary)
  const history = earlier.length ? '<details class="delivery-history" data-disclosure="delivery-history-'+x(language)+'"><summary>其他交付版本 · '+earlier.length+'</summary>' +
    earlier.map(item => renderDelivery(item)).join('') + '</details>' : ''
  return languages + renderDelivery(primary, true) + composer + history
}
const usageUnits = { tokens:'Token', images:'图片', video_seconds:'视频秒', speech_characters:'配音字符', input_tokens:'输入 Token', output_tokens:'输出 Token', input_images:'输入图片', videos:'视频' }
const usageJobLabels = { producer:'制片整理', creative:'创意策划', writer:'编剧', storyboard:'分镜', layout_plan:'场景空间方案', prop_plan:'道具规划', reference:'角色参考', location_reference:'场景主视角', visual_board:'视觉分镜', prop_reference:'道具参考', location_view:'场景视角', blocking_plan:'本镜调度', layout_render:'技术俯视坐标图', keyframe:'关键帧', repaint:'关键帧局部重绘', video:'镜头生成', crop:'镜头裁切', rough:'画面预览',
  director:'导演建议', text_review:'文字审核', text_revision:'AI 修改稿', translate:'翻译', dubbing:'配音', preview:'同步预览', assemble:'正式合成', music:'背景音乐' }
const usageTaskFamilies = [
  ['前期策划', ['producer','creative','writer','director','storyboard','text_review','text_revision']],
  ['美术与画面', ['reference','location_reference','prop_reference','visual_board','location_view','blocking_plan','keyframe','repaint']],
  ['镜头生成', ['video','crop','rough']],
  ['声音与语言', ['translate','dubbing','preview']],
  ['合成与交付', ['assemble','music']],
]
const usageTaskFamily = task => usageTaskFamilies.find(([,tasks]) => tasks.includes(task))?.[0] ?? '其他任务'
const usageStateLane = state => ['queued','running'].includes(state) ? 'active' : state === 'awaiting_query' ? 'query' : ['succeeded','superseded'].includes(state) ? 'done' : 'attention'
const usageJobTime = job => Number.isFinite(Date.parse(job?.updated_at ?? job?.created_at)) ? Date.parse(job.updated_at ?? job.created_at) : 0
const usageJobsNewestFirst = jobs => [...jobs].sort((a,b) => usageJobTime(b) - usageJobTime(a))
function usageJobProject(job, p) {
  return { ...job, project_id:p.id, project_title:p.title, pricing:job.price_snapshot ?? p.pricing }
}
function usageText(job) {
  return job.usage?.map(unit => unit.quantity + ' ' + (usageUnits[unit.unit] ?? unit.unit)).join(' / ') || '未提供'
}
function usageCost(job) {
  const pricing = job.pricing
  if (!pricing || !job.usage?.length) return null
  const rate = value => Number.isFinite(value) ? value : null
  const rates = {
    input_tokens: rate(pricing.text_input_per_1k) == null ? null : pricing.text_input_per_1k / 1000,
    output_tokens: rate(pricing.text_output_per_1k) == null ? null : pricing.text_output_per_1k / 1000,
    images: rate(pricing.image_each),
    video_seconds: rate(pricing.video_second),
    speech_characters: rate(pricing.speech_character),
  }
  let amount = 0, priced = 0
  const calls=Object.values(job.provider_receipts??{}).filter(r=>r.usage?.some(u=>u.unit.endsWith('_tokens')))
  const perModel=calls.some(r=>Object.hasOwn(r,'text_cost'))
  if(perModel)for(const receipt of calls){
    if(!Number.isFinite(receipt.text_cost))return null
    amount+=receipt.text_cost
    priced++
  }
  for (const item of job.usage) {
    if(perModel&&item.unit.endsWith('_tokens'))continue
    const rate = rates[item.unit]
    if (!Number.isFinite(rate)) {
      if (job.price_snapshot && Object.hasOwn(rates,item.unit) && Number(item.quantity)>0) return null
      continue
    }
    amount += Number(item.quantity) * rate
    priced += item.quantity
  }
  return priced ? amount : null
}
const usageCostText = job => {
  const cost = usageCost(job)
  return cost == null ? '价格未配置' : '≈ ¥' + cost.toFixed(2)
}
async function refreshUsage() {
  usageOverview = await api('/api/usage')
}
async function queryUsageJob(job) {
  const result = await api('/api/projects/' + encoded(job.project_id) + '/jobs/' + encoded(job.id) + '/query', 'POST', {})
  await refreshUsage()
  if (project?.id === job.project_id) await refreshProject()
  flash('原任务 · ' + (states[result.state] ?? result.state) + (result.error?.message ? ' · ' + result.error.message : ''))
}
function recoveryModels(entry) {
  const c=entry?.config
  if(!['remote','dashscope'].includes(c?.adapter))return ''
  return [...new Set([c.text,c.reviewText,c.directorText,c.agentModels?.review_recheck].filter(Boolean))].join('、')
}
function restartStep(entry){
  const plan=entry.plan
  if(entry.auto_review?.recovery?.completed!==0||entry.auto_review.recovery.stage!=='agent'||
    !['producer','creative','writer','storyboard'].includes(plan?.task)||plan.director_job_id||
    project?.brief_dispatch?.jobs?.[plan.task]===entry.id)return
  // Nothing from this model has been accepted. Let the user use the current
  // default at the same upstream checkpoint, without reviving an old override.
  return {retry_of:entry.id,restart_step:true,task_request:plan.input?.task_request,
    ...(plan.task==='producer'?{brief_source:{kind:plan.input?.sources?.[0]?.ref===plan.context.brief?'submitted':'draft',ref:plan.input?.sources?.[0]?.ref}}:{}),
    ...(plan.task==='creative'?{guard_concept:Object.hasOwn(plan.context,'concept')}:{}),
    ...(plan.input?.segment_seconds?{segment_seconds:plan.input.segment_seconds}:{})}
}
function repairDetails(meta) {
  const rows=meta.repairs
  if(!rows?.length||(!rows.some(r=>r.findings.length)&&!meta.repair_stop))return ''
  const owners={vfx:'视效',art:'美术',storyboard_director:'分镜与编导',binding:'素材绑定或导入',human:'人工核对',
    creative:'创意',writer:'编剧',storyboard:'分镜',producer:'制片',text_revision:'对话修改'}
  const reasons={scope:'越界修改',incomplete:'修改未完成',tradeoff:'有改善也有新增问题',regression:'新增问题',
    hard_regression:'新增或加重的硬错',reopened:'问题复发',tie:'平局，保留基稿',resolved:'原问题减少',suggestions:'建议减少'}
  const next={assign:'按授权字段返工',director:'提交导演复核',human:'转人工核对',deny:'停止修改',deliver:'文字复核完成'}
  const stop=meta.repair_stop
  return '<details><summary>查看问题与返工依据</summary>'+rows.map(r=>{
    const title='第 '+r.attempt+' 稿'+(r.base_attempt?'（基于第 '+r.base_attempt+' 稿）':'')
    return '<p><b>'+x(title)+'</b>　'+x([reasons[r.selection.reason],next[r.decision.action]].filter(Boolean).join(' · '))+'</p>'+
      r.findings.map(f=>{
        const event=r.lifecycle.find(l=>l.id===f.id)
        const status=event?.state==='reopened'?'复发':event?.count>1?'连续 '+event.count+' 次':''
        return '<p>'+x([f.priority,owners[f.owner]||f.owner,status,f.problem].filter(Boolean).join(' · '))+
          '<br>'+x(f.adjustment+'。'+(f.writable.length?'允许修改 '+f.writable.join('、'):f.reason+'。无修改权限'))+
          (!f.writable.length&&f.basis?.length?'<br>核对依据　'+x(f.basis.map(e=>e.source+e.path+(e.verified?'':'（引文不符）')).join('、')):'')+'</p>'
      }).join('')+
      (r.fields||[]).map(f=>'<p>'+x(f.path+'　'+(f.changed?'已变化':'未改动')+
        (f.before!=null&&f.after!=null?'　'+f.before+' 字 → '+f.after+' 字':''))+'</p>').join('')+
      (r.resolved.length?'<p>本轮已解决 '+x(r.resolved.length)+' 项</p>':'')
  }).join('')+(stop?'<p>'+x(next[stop.decision.action]||'暂停')+'　'+x(stop.fields.join('、'))+'。保留稿仍待审核，尚未交付。</p>':'')+'</details>'
}

function reviewStatus(entry) {
  const meta=entry.auto_review
  if(!meta)return ''
  const summary=meta.summary
  const progress=meta.revision_progress
  const refresh=entry.needs_director_recheck
  const recovery=!refresh&&meta.recovery
  const first=recovery?.completed===0&&recovery.stage==='agent'
  const restart=first&&restartStep(entry)
  const resumeModels=recoveryModels(entry)
  const retryLabel=entry.plan?.task==='storyboard'?'从分镜继续生成':'重试'+recovery?.label
  const label=recovery?recovery.label+'中断':meta.review_stage==='human'?'待人工核对 · 候选稿未交付':meta.failure_kind==='review'?'审核异常':meta.failure_kind==='content'?'内容待修改':
    meta.failure_kind==='generation'?'生成或格式异常':meta.phase==='passed'?
      (summary?.suggestions?'已通过，有创作建议':'文字审核已通过'):directorStage(meta,entry.plan?.task)||(progress?'导演正在复核修改':'')
  if(!label)return ''
  const counts=summary?[...summary.rank,summary.suggestions].map((n,i)=>n?'P'+i+' × '+n:'').filter(Boolean):[]
  const can=project && entry.actions?.resume!==false && !entry.query_available && !entry.version_evidence_incomplete && meta.can_resume && entry.actor===session?.account && entry.project_id===project?.id &&
    !Object.values(project.jobs).some(j=>j.retry_of===entry.id||j.resume_review===entry.id)
  const receipt=entry.provider_receipts?.[recovery?.stage??meta.arbitration?.stage]
  const pending=meta.arbitration?.pending
  const budget=receipt?.output_budget
  return '<section class="review-note"><strong>'+x(label)+'</strong>'+(first?'':' · '+x(entry.recovery_source?'继续处理':entry.resume_review?'原稿复审':meta.content_revisions!=null?'内容修改 '+meta.content_revisions+' 次':'第 '+meta.attempt+' 稿'))+
    (pending?.length?'<p>待裁决 '+x(pending.map(d=>d.id+(d.priority==='P1'?'（事实或因果）':'（制作可行性）')).join('、'))+'。未确认的意见不会直接改稿。</p>':'')+
    (receipt?.stop_reason?'<p>'+x(entry.error?.message??'已暂停文字请求')+
      (budget?' 本次总时限 '+x(Math.ceil(budget.totalMs/1000))+' 秒。':'')+'</p>':'')+
    (recovery?(first?'<p>'+(entry.plan?.task==='storyboard'?'已保留确认过的剧本。':'已保留上游进度。')+'本步没有收到完整稿件，继续时只重试当前步骤。</p>':
      '<p>已保存 '+x(recovery.completed)+' 次文字答复。继续时会核对原稿和规则，不重复提交已完成的步骤。</p>')+
      (entry.state==='awaiting_query'?'<p>上次请求结果未知，请先核对服务商用量。'+x(receipt?.requested_model??'')+
        (receipt?.request_id?' · 请求号 '+x(receipt.request_id):' · 未收到请求号')+'</p>':''):'')+
    (progress&&meta.phase!=='passed'?'<p>待处理 '+x(progress.pending)+' 处，已保留 '+x(progress.retained)+' 处</p>'+
      (progress.reason?'<p>'+x(progress.reason)+'</p>':''):'')+
    (counts.length?'<p>'+x(counts.join('　'))+'</p>':'')+
    repairDetails(meta)+
    (summary?.occurrence>1?'<p>同组问题出现 '+x(summary.occurrence)+' 次，已切换修改策略。</p>':'')+
    (summary?.best_attempt&&meta.failure_kind==='content'?'<p>已保留第 '+x(summary.best_attempt)+' 稿供复核，尚未交付。</p>':'')+
    (meta.phase!=='passed'&&meta.director_reviews?.length?'<details><summary>查看导演方案</summary>'+
      meta.director_reviews.map(r=>'<b>'+x(directorRoundTitle(r))+'</b>'+directorOrder(r)+
        (r.checks??[]).map(n=>'<p>'+x(n)+'</p>').join('')+r.changes.map(c=>'<p>'+x((c.issue_id?c.issue_id+' · ':'')+(c.target_ids??[c.id]).join('、'))+
        ' · '+x(c.change)+(c.acceptance?'<br>验收依据　'+x(c.acceptance):'')+'</p>').join('')+directorChangedFields(r)).join('')+'</details>':'')+
    (meta.rounds?.length>1?'<details><summary>查看历次文字审核</summary>'+meta.rounds.map(r=>
      '<p>第 '+x(r.attempt)+' 稿 · '+x(r.counts.map((n,i)=>n?'P'+i+' × '+n:'').filter(Boolean).join('　')||'未发现问题')+
      (r.targets.length?' · '+x(r.targets.join('、')):'')+'</p>').join('')+'</details>':'')+
    (summary?.notes?.length?'<details><summary>查看审核意见</summary>'+summary.notes.map(n=>'<p>'+x(n)+'</p>').join('')+'</details>':'')+
    (can?(restart?'<p>继续时可选择文字模型。'+(entry.state==='awaiting_query'?'重试可能重复计费。':'')+'</p>':
      refresh?'<p>导演规则已更新。保留候选稿，重新审核和必要的返工可能产生文字费用。</p>':
      '<p>'+(recovery?'':'已保存候选稿。仅重审文字。')+'沿用原模型 '+x(resumeModels)+(entry.state==='awaiting_query'?'，重试可能重复计费。':'，后续审核与返工可能产生文字费用。')+'</p>')+
      button((entry.state==='awaiting_query'?'核对原单并另行授权后 · ':'')+(refresh?'按新规则复审原稿':first?retryLabel:recovery?'从'+recovery.label+'继续':'仅重新审核'),async()=>{await job(entry.plan.task,restart||{resume_review:entry.id,prompt_only:!!entry.plan.prompt_only,refresh_review:!!refresh})},'small primary'):'')+'</section>'
}
function operationControl(op) {
  if(!op || op.initiator!==session?.account || op.project_id!==project?.id)return ''
  return Object.values(op.holds??{}).map(h=>'<p>'+x(h.reason)+'</p>').join('')+button(op.paused?'继续本次操作':'暂停本次操作',async()=>{
    if(op.paused&&!await confirmAction('继续后会按本次授权领取剩余任务，可能继续产生费用。已发出的未知请求不会自动重发。'))return false
    if(project?.id!==op.project_id)return false
    await refreshProject()
    await write('operations/'+encodeURIComponent(op.id)+(op.paused?'/resume':'/pause'))
  },'small ghost')
}
function operationTrace(job) {
  const op=project?.operations?.[job.operation_id]
  if(!op||op.project_id!==project.id)return ''
  const labels={execute:'执行',wait:'等待',human:'转人工处理',deny:'权限不足',reconcile:'核对回执',
    repair_input:'更新输入',reuse:'复用已有结果',assign:'原岗位修订',director:'导演复核',deliver:'交付本步结果'}
  const stages=op.decisions.filter(d=>d.job_id===job.id)
  if(!stages.length)return ''
  return '<details class="muted"><summary>执行记录 · '+x(stages.length)+' 条决定</summary><p>操作编号 '+x(op.id)+
    '</p><p>发起 '+x(op.initiator)+' · 执行 '+x(op.executor)+'</p>'+stages.map(d=>{
      const call=d.call_id&&job.call_history?.find(item=>item.call_id===d.call_id)
      const request=call&&(call.request_id||call.task_id)
      return '<p>'+x(labels[d.action]??d.action)+' · '+x(d.stage)+' · '+x(d.reason)+
        (request?' · 请求号 '+x(request):'')+'</p>'
    }).join('')+'</details>'
}
function recoveryNotice(job) {
  if(!job.recovery_action)return ''
  const label={query:'可查询原任务，不重新提交。',continue:'可从已收答复继续，剩余步骤可能收费。',
    reconcile:'先核对原请求和用量。新建请求可能重复计费。',new_request:'返回制作位置新建请求，可能产生费用。'}
  return '<p class="muted">'+x(label[job.recovery_action]??'')+'</p>'
}
function usageTaskCard(job, showCost = true) {
  const error = job.error ? x(job.error.message + (job.error.field ? ' · ' + job.error.field : '')) : ''
  return '<article class="usage-task-card">' +
    '<div class="usage-task-top"><span class="tag ' + x(job.state) + '">' + x(states[job.state] ?? job.state) + '</span><small>' + x(new Date(job.updated_at ?? job.created_at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})) + '</small></div>' +
    '<h4>' + x(usageJobLabels[job.plan.task] ?? job.plan.task) + '</h4>' +
    '<p class="usage-task-project">' + x(job.project_title) + (job.plan.shot_id ? ' · ' + x(job.plan.shot_id) : '') + (job.plan.language ? ' · ' + x(langs[job.plan.language] ?? job.plan.language) : '') + '</p>' +
    (job.version_evidence_incomplete?'<p class="muted">旧任务版本证据不全，仅保留历史记录与原请求查询。</p>':'')+
    (['queued','running'].includes(job.state)?operationControl(project?.operations?.[job.operation_id]):'')+
    (job.publication==='held'?'<p>已收到结果，尚未写入当前稿。恢复时将重新检查版本和权限。</p>':'')+
    recoveryNotice(job)+reviewStatus(job)+operationTrace(job)+modelReceipts(job)+
    (error ? '<p class="usage-task-error'+(showCost ? '' : ' usage-error-summary')+'">' + error + '</p>' : '') +
    '<div class="usage-task-meta"><span>' + x(usageText(job)) + '</span><span>' + x(job.model) + (job.config?.resolution && !job.plan.prompt_only && job.plan.task!=='text_review' ? ' · '+x(job.config.resolution) : '') + '</span>' +
    (showCost ? '<span>' + x(usageCostText(job)) + '</span>' : '') + '</div>' +
    (job.state === 'awaiting_query' ? (job.query_available ? button('查询原任务',() => queryUsageJob(job),'small') :
      '<p class="muted">'+(job.query_unavailable_reason==='authority_changed'?'原执行权限已变化':'当前没有可查询的服务商任务号')+'，请运营核对原请求和费用。</p>') : '') +
    (job.state==='succeeded'&&job.actions?.current===false?'<p>历史结果，当前条件下不可直接采用。</p>':'') +
    (job.state==='failed'&&job.actions?.preview!==false ? button('返回制作位置',async()=>{
      const plan = job.plan.review_target?.media ?? job.plan
      const location = ({
        producer:'brief',creative:'story',writer:'story',storyboard:'shots',reference:'assets',location_reference:'assets',location_view:'assets',
        layout_plan:'assets',layout_render:'assets',blocking_plan:'assets',prop_plan:'assets',prop_reference:'assets',
        visual_board:'shots',keyframe:'shots',repaint:'shots',video:plan.language ? 'language' : 'shots',rough:'shots',
        translate:'language',dubbing:'language',preview:'language',assemble:'delivery',
      })[plan.task]
      if (project.id !== job.project_id) await enter(job.project_id,location ?? 'brief')
      else switchTab(location ?? 'brief')
      if (plan.language) language=plan.language
      if (location === 'story') storySection=plan.task==='writer' ? 'script' : 'concept'
      if (location === 'assets') assetTab=plan.task==='reference' ? 'characters' : plan.task.startsWith('prop_') ? 'props' : 'scenes'
      if (location === 'shots' && plan.shot_id) {
        selectedShotId=plan.shot_id
        shotSection=plan.task==='visual_board'?'visual':'video'
      }
      requestAnimationFrame(()=>{
        const target=plan.task==='rough' ? document.getElementById('shot-stitching') :
          location==='shots' && plan.shot_id ? document.getElementById('shot-inspector') : document.getElementById('workspace-panel')
        target?.scrollIntoView({block:'start'})
      })
    },'small ghost') : '') +
    '<details class="usage-task-details" data-disclosure="usage-task-'+x(job.id)+'"><summary>任务详情</summary><div class="text">' +
      (!showCost ? '<p>任务估算 · '+x(usageCostText(job))+'</p>' : '') +
      (!showCost && error ? '<p class="usage-task-error">'+error+'</p>' : '') +
      '<p>任务号 ' + x(job.id) + '</p>' + (job.provider_job_id ? '<p>服务商任务 ' + x(job.provider_job_id) + '</p>' : '') +
      (job.skill ? '<p>' + x(job.skill.id + ' @ ' + job.skill.version + ' · ' + (job.skill.mode === 'renderer_only' ? '本地渲染器' : job.skill.mode === 'prompt_injection' ? '提示词注入' : '旧记录（未标注）')) + '</p>' +
        (job.skill.source ? '<p>来源：' + x(job.skill.source) + '</p>' : '') +
        (job.skill.license ? '<p>许可：' + x(job.skill.license) + '</p>' : '') +
        (job.skill.adaptation ? '<p>本项目改编：' + x(job.skill.adaptation) + '</p>' : '') +
        (job.skill.not_executed?.length ? '<p>未执行：' + x(job.skill.not_executed.join('；')) + '</p>' : '') +
        show(job.skill,'Skill 记录') : '') +
      Object.values(job.provider_receipts??{}).filter(r=>r.rulings?.length).map(r=>
        '<p>导演裁决 · '+x(job.config?.directorText??job.config?.text??'')+' · '+x(r.rulings.map(d=>d.id+' '+({accept:'采纳',partial:'部分采纳',dismiss:'否决',recheck:'交回复核'}[d.decision])).join('，'))+'</p>').join('') +
      sourceTrace(job)+
      (job.plan.input ? show(job.plan.input,'任务输入') : '') +
      (job.plan.production ? show(job.plan.production,'镜头制作单') : '') +
      (job.provider_receipts?.agent_raw?.plan ? show(job.provider_receipts.agent_raw.plan,'原始 Agent 回执') : '') +
      (job.provider_receipts?.agent?.raw_content ? show(job.provider_receipts.agent.raw_content,'视觉模型原始返回') : '') +
      (job.dialogue_protection?.length ? show(job.dialogue_protection,'对白保护记录') : '') +
      (job.result?.response?.result?.video_prompt ? show(job.result.response.result.video_prompt,'视频模型提示词') : '') +
      (job.provider_receipts?.compiled_request ? show(job.provider_receipts.compiled_request,'实际生成请求') : '') +
      (job.result?.response ? show(job.result.response,'查看结果') : '') +
    '</div></details></article>'
}
function usageStatusChart(jobs) {
  const counts = [
    ['已完成','done'], ['处理中','active'], ['待查询','query'], ['失败','attention'],
  ].map(([name,key]) => [name,key,jobs.filter(job => usageStateLane(job.state) === key).length])
  const total = jobs.length
  return '<section class="usage-chart-card"><div class="usage-chart-title"><h3>任务状态</h3><span>' + total + ' 个任务</span></div>' +
    '<div class="usage-status-track" aria-hidden="true">' + counts.filter(([, ,count]) => count).map(([,key,count]) =>
      '<i class="status-'+key+'" data-bar-width="'+(count / total * 100)+'"></i>').join('') + '</div>' +
    '<div class="usage-legend">' + counts.map(([name,key,count]) => '<div><i class="status-'+key+'" aria-hidden="true"></i><span>'+x(name)+'</span><b>'+count+'</b></div>').join('') + '</div></section>'
}
function usageWeekChart(jobs) {
  const days = []
  for (let offset=6; offset>=0; offset--) {
    const date = new Date(); date.setHours(0,0,0,0); date.setDate(date.getDate()-offset)
    const key = date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0')
    days.push({ key, label:(date.getMonth()+1)+'/'+date.getDate(), count:jobs.filter(job => String(job.created_at).slice(0,10) === key).length })
  }
  const max = Math.max(1,...days.map(day => day.count))
  return '<section class="usage-chart-card"><div class="usage-chart-title"><h3>最近 7 天</h3><span>任务创建数</span></div><div class="usage-week-chart" role="img" aria-label="最近七天任务创建数：' + x(days.map(day => day.label+' '+day.count+'个').join('，')) + '">' +
    days.map(day => '<div class="usage-day"><span>'+day.count+'</span><div class="usage-day-track"><i data-bar-height="'+(day.count/max*100)+'"></i></div><small>'+x(day.label)+'</small></div>').join('') + '</div></section>'
}
function usageMixChart(jobs) {
  const groups = usageTaskFamilies.map(([name,tasks]) => ({ name, count:jobs.filter(job => tasks.includes(job.plan.task)).length }))
  const extra = jobs.filter(job => !usageTaskFamilies.some(([,tasks]) => tasks.includes(job.plan.task))).length
  if (extra) groups.push({ name:'其他任务', count:extra })
  const max = Math.max(1,...groups.map(group => group.count))
  return '<section class="usage-chart-card"><div class="usage-chart-title"><h3>阶段构成</h3><span>按制作环节</span></div><div class="usage-mix-chart">' +
    groups.map((group,index) => '<div class="usage-mix-row"><span>'+x(group.name)+'</span><div class="usage-mix-track"><i class="series-'+((index%5)+1)+'" data-bar-width="'+(group.count/max*100)+'"></i></div><b>'+group.count+'</b></div>').join('') +
    '</div></section>'
}
function usageProjectChart(projects) {
  const rows = projects.filter(p => p.jobs.length)
  const max = Math.max(1,...rows.map(p => p.jobs.length))
  return '<section class="usage-chart-card"><div class="usage-chart-title"><h3>项目负载</h3><span>完成任务 / 总任务</span></div><div class="usage-project-chart">' +
    (rows.length ? rows.map(p => '<div class="usage-project-row"><div><span>'+x(p.title)+'</span><b>'+p.jobs.length+'</b></div><div class="usage-project-track" data-bar-width="'+(p.jobs.length/max*100)+'"><i data-bar-width="'+(p.jobs.filter(job => usageStateLane(job.state)==='done').length/p.jobs.length*100)+'"></i></div></div>').join('') : '<p class="muted">还没有可统计的任务。</p>') +
    '</div></section>'
}
function usageUnitsChart(totals, jobs) {
  const rows = Object.entries(totals).sort((a,b) => b[1]-a[1])
  const missing = jobs.filter(job => !job.usage?.length).length
  return '<section class="usage-chart-card usage-units-card"><div class="usage-chart-title"><h3>用量明细</h3><span>'+(missing ? missing+' 个任务未提供用量' : '用量均已返回')+'</span></div><div class="usage-units-chart">' +
    (rows.length ? rows.map(([unit,value]) => '<div class="usage-unit-item"><span>'+x(usageUnits[unit]??unit)+'</span><strong>'+Number(value).toLocaleString('zh-CN')+'</strong></div>').join('') : '<p class="muted">当前范围没有已返回的用量。</p>') +
    '</div></section>'
}
function usageLanes(jobs, scopedProjects) {
  if (usageGroup === 'project') return scopedProjects.map(p => ({ key:p.id, label:p.title, detail:p.languages.map(lang => langs[lang] ?? lang).join(' · '), jobs:jobs.filter(job => job.project_id === p.id) }))
  if (usageGroup === 'task' || usageGroup === 'stage') return usageTaskFamilies.map(([name,tasks]) => ({ key:name, label:name, detail:usageTaskFamilies.find(item => item[0]===name)[1].map(task => usageJobLabels[task] ?? task).join(' / '), jobs:jobs.filter(job => tasks.includes(job.plan.task)) }))
  return [
    { key:'active', label:'处理中', detail:'排队或正在执行', jobs:jobs.filter(job => usageStateLane(job.state)==='active') },
    { key:'query', label:'待查询', detail:'结果未知，先核对原任务', jobs:jobs.filter(job => usageStateLane(job.state)==='query') },
    { key:'done', label:'已完成', detail:'已有结果的调用', jobs:jobs.filter(job => usageStateLane(job.state)==='done') },
    { key:'attention', label:'需要处理', detail:'失败或异常任务', jobs:jobs.filter(job => usageStateLane(job.state)==='attention') },
  ]
}
function accountingPanel(p) {
  const a=p.ops
  if(!a)return ''
  const names={awaiting_selection:'已有候选，待选片',reused:'复用',creation_failed:'创建失败',needs_confirmation:'待重新确认',queued:'排队',running:'执行中',awaiting_query:'待核',succeeded:'完成',failed:'失败',planned:'待创建',superseded:'已过期'}
  const batches=(a.batches??[]).map(b=>{
    const op=p.id===project?.id&&project.operations?.[b.id]
    const repair=op&&op.initiator===session.account&&!b.paused&&(b.counts.creation_failed||b.counts.needs_confirmation)?button(b.counts.needs_confirmation?'重新确认未创建项':'仅重建创建失败项',async()=>{
      if(p.id!==project?.id)return false
      const preview=await api(base()+'/jobs/preview','POST',{task:'batch_repair',operation_id:b.id})
      if(!preview.items.length)throw new Error('原目标已变化，请重新核对当前版本。')
      const message=preview.execution_mode==='remote'?'仅为以下未创建目标继续调用模型，可能产生费用。':'仅模拟以下未创建目标。'
      if(!await confirmAction(message,{detail:preview.items.map(i=>i.target).join('、')+'。'+stageSummary(preview.stages)})||p.id!==project?.id)return false
      await write('operations/'+encodeURIComponent(b.id)+'/repair',{preview_token:preview.preview_token})
      await refreshLists()
    },'small ghost'):''
    return '<details><summary>批次 '+x(b.id.slice(0,8))+' · 共 '+b.total+' 项　'+
      x(Object.entries(b.counts).map(([k,n])=>(names[k]??k)+' '+n).join(' · '))+'</summary>'+
      (op?operationControl(op):'')+repair+b.items.map(i=>'<p>'+x([i.target,names[i.state]??i.state,i.reason,i.job,...(i.candidates??[]).map(a=>a.ref+(a.eligible?'':'（来源失效）'))].filter(Boolean).join(' · '))+'</p>').join('')+'</details>'
  }).join('')
  if(!a.calls&&!batches)return ''
  const money=(v,n)=>n?String(Number(v.toFixed(9))):'待核'
  const amounts=Object.entries(a.money??{}).map(([currency,b])=>'<p>'+x(currency)+'　请求估算 '+money(b.estimate,b.estimated)+
    ' · 已预留 '+money(b.reserved,true)+(b.unbounded?'（另有 '+b.unbounded+' 笔无上界）':'')+' · 回执估值 '+money(b.settled,b.priced)+' · 超出预留 '+money(b.overrun,true)+
    ' · 正式账单 '+(b.bills?money(b.billed,true):'未录入')+'</p>').join('')
  return '<details class="usage-disclosure"><summary>'+x(p.title)+' · 操作与对账'+
    (a.calls?'　待核 '+a.unknown+' · 缺价或用量 '+a.missing+' · 历史待核 '+a.legacy_review:'')+'</summary>'+
    (a.inconsistent?'<p>账目不一致，已停止清理和新增计费。请运营核对。</p>':'')+
    (a.limits?.invalid?'<p>额度配置无效，已暂停新增请求。</p>':a.limits?'<p>项目额度 '+x(a.limits.project??'未设置')+' · 每次操作额度 '+x(a.limits.operation??'未设置')+'（CNY）</p>':'')+
    (a.unverified??[]).map(call=>'<p>超预留待核 '+x(call)+(a.can_reconcile&&p.id===project?.id?button('登记核账凭证',async()=>{
      const note=window.prompt('请核对服务商账单，填写凭证编号。原费用和未决记录将保留。')
      if(!note?.trim()||p.id!==project?.id)return false
      await write('operations/'+encodeURIComponent(call)+'/reconcile',{note})
      await refreshLists()
    },'small'):' · 请运营核实')+'</p>').join('')+
    amounts+batches+(a.calls?'<p>金额按币种汇总已知部分。预留不保证供应商扣款上限。</p>'+
      (a.operations??[]).map(o=>'<details><summary>'+x([usageJobLabels[o.kind]??o.kind,o.id,o.steps+' 步',o.last].join(' · '))+'</summary>'+
        '<p>关联任务　'+x(o.jobs.join('、')||'尚未创建')+'</p>'+
        (o.outcomes??[]).map(j=>'<p>'+x([usageJobLabels[j.task]??j.task,j.relation==='linked'?'关联原任务':'本次执行',j.ref,j.rounds?'第 '+j.rounds+' 稿':'',j.adopted?'已采纳':''].filter(Boolean).join(' · '))+'</p>').join('')+
        a.calls.filter(c=>c.op===o.id).map(c=>'<p>'+x([c.kind==='query'?'查询':'提交',c.stage,c.actual??c.model,c.call,c.external,c.request_id,c.status,
          c.settled==null&&c.kind!=='query'&&c.status!=='unsent'?(c.missing_price?'缺价':'用量待核'):c.settled].filter(v=>v!=null).join(' · '))+'</p>').join('')+'</details>').join('')+
      (a.impact??[]).map(i=>'<p>'+x(i.job+' · '+i.action)+'</p>').join('')+
      Object.entries(a.holds??{}).map(([k,h])=>'<p>'+x(k+' 暂停 · '+h.reason+' · '+h.owner)+
        (a.can_clear_incident&&p.id===project?.id?button('复核解除',async()=>{
          const note=window.prompt('填写核对凭证。解除本项暂停不会自动重发请求。')
          if(!note?.trim()||p.id!==project?.id)return false
          await write('operations/'+encodeURIComponent(k)+'/clear-incident',{at:h.at,note})
          await refreshLists()
        },'small'):'')+'</p>').join('')+
      '<details><summary>版本和模型统计</summary>'+(a.metrics??[]).map(m=>'<p>'+x([m.task,m.release.slice(0,12),m.model,m.mode,m.run,
        '完成 '+m.completed+'/'+m.total,'归档 '+(m.archived??0),'失败 '+(m.failed??0),'未决 '+(m.unknown??0),'确认过 '+(m.confirmed??0),'当前有效 '+(m.active??0),'选用 '+(m.selected??0),'误派 '+m.misrouted,'返工 '+m.rework,'采纳 '+m.adopted,'已计价 '+m.priced+'/'+m.calls,
        '排队 P50/P95 '+(m.p50_ms??'—')+'/'+(m.p95_ms??'—')+' ms'].join(' · '))+'</p>').join('')+'</details>':'')+'</details>'
}
function jobsPage() {
  const all = []
  const seen = new Set()
  for (const p of usageOverview.projects ?? []) {
    const current = project?.id === p.id ? Object.values(project.jobs) : p.jobs
    seen.add(p.id)
    for (const job of current) all.push(usageJobProject(job,p))
  }
  if (project && !seen.has(project.id)) {
    const source = usageOverview.projects?.find(item => item.id === project.id)
    const p = { id:project.id, title:project.title, languages:project.languages, pricing:source?.pricing }
    for (const job of Object.values(project.jobs)) all.push(usageJobProject(job,p))
  }
  const scopedProjects = projects.map(summary => {
    const source = usageOverview.projects?.find(item => item.id === summary.id)
    if (!source) return summary
    const projectJobs = usageJobsNewestFirst(summary.id === project?.id ? Object.values(project.jobs) : source.jobs)
    return {...summary,...source,jobs:projectJobs.map(job => usageJobProject(job,{id:summary.id,title:summary.title}))}
  }).filter(p => p.jobs).filter(p => usageScope === 'all' || p.id === project?.id)
  const jobs = usageJobsNewestFirst(usageScope === 'current' ? all.filter(job => job.project_id === project?.id) : all)
  const desktop = desktopWorkspace.matches
  const total = {}
  const ledgers=(usageOverview.projects??[]).filter(p=>usageScope==='all'||p.id===project?.id)
  const panels=ledgers.map(accountingPanel).join('')
  const accounted=new Set()
  for(const p of ledgers)if(p.totals){
    accounted.add(p.id)
    for(const [unit,n] of Object.entries(p.totals))total[unit]=(total[unit]??0)+n
  }
  for (const job of jobs) if(!accounted.has(job.project_id))for (const unit of job.usage || []) total[unit.unit] = (total[unit.unit] || 0) + unit.quantity
  const active = jobs.filter(job => usageStateLane(job.state)==='active').length
  const awaiting = jobs.filter(job => usageStateLane(job.state)==='query')
  const failures = jobs.filter(job => usageStateLane(job.state)==='attention')
  const completed = jobs.filter(job => usageStateLane(job.state)==='done').length
  const estimates = jobs.map(usageCost).filter(cost => cost !== null)
  const estimatedCost = estimates.length ? estimates.reduce((sum,cost) => sum + cost, 0) : null
  const billing = usageScope === 'current' ? project.billing ?? [] : (usageOverview.projects ?? []).flatMap(item => item.billing ?? [])
  const actualAmount = [['CNY','¥'],['USD','$']].flatMap(([currency,symbol]) => {
    const entries = billing.filter(item => item.currency === currency)
    return entries.length ? [symbol + entries.reduce((sum,item) => sum + Number(item.amount || 0),0).toFixed(2)] : []
  }).join(' / ')
  const boardJobs = desktop ? jobs.filter(job => ['active','done'].includes(usageStateLane(job.state))) : jobs
  const lanes = usageLanes(boardJobs, scopedProjects).filter(lane => !desktop || usageGroup !== 'status' || ['active','done'].includes(lane.key))
  const tools = is('director') && cur('brief') ? card('<h2>导演建议</h2>' + form('reports',
    label('产物版本',select('target',Object.values(project.artifacts).filter(a => types.includes(a.type)).reverse().map(a => artifactVersionOption(a)))) +
    row(button('生成导演建议',el => { const ref=getForm(el).get('target'); return job('director',{ref,language:project.artifacts[ref]?.language}) },'small')) +
    '<p class="muted">导演建议只提供下一步建议，不改变确认记录。画面和成片质检由编导、运营人工看片完成。</p>')) : ''
  const modeInfo = ['remote','dashscope'].includes(runtime.mode) ? '文字服务 · ' + x(runtime.provider??'百炼') + (runtime.configured ? '' : ' · 等待服务端配置') : '本地模拟 · 用量为演示数据'
  const modelInfo = ['remote','dashscope'].includes(runtime.mode) ? show(runtime.models,'查看当前模型') + '<p class="muted">模型与地域由服务端安全配置管理，API Key 不会进入浏览器或项目记录。</p>' : ''
  const groupNames = { stage:'制作阶段', status:'状态', task:'任务类型', project:'项目' }
  const groupHeadings = { stage:'按制作阶段查看', status:'按状态查看任务', task:'按任务类型查看', project:'按项目查看任务' }
  const detailRows = jobs.slice().sort((a,b) => String(b.updated_at??b.created_at).localeCompare(String(a.updated_at??a.created_at))).map(j =>
    '<tr><td>'+x(usageJobLabels[j.plan.task] ?? j.plan.task)+'<br><small>'+x(j.project_title+' · '+[j.plan.shot_id,langs[j.plan.language],j.plan.line?.line_id].filter(Boolean).join(' · '))+'</small></td><td>'+tag(j.state)+'</td><td>'+x(usageText(j))+'</td><td>'+x(j.model)+'<br><small>'+x(j.provider_job_id??j.id)+'</small></td></tr>').join('')
  const cleanup = project && is('operations') ? button('清理遗留任务',async()=>{
      const id=project.id
      const plan=await api(base()+'/jobs/cleanup/preview')
      if(project?.id!==id)return false
      const {removable,keep,missing}=plan.counts
      const reasons=[...new Set(plan.items.map(i=>i.reason))].join('、')
      if(plan.blocked||!removable)return flash('可清理 0 · 保留 '+keep+' · 缺证据 '+missing+'。'+reasons)
      if(!await confirmAction('清理 '+removable+' 条任务正文？保留 '+keep+' 条，缺证据 '+missing+' 条。'+reasons+'。用量记录将保留。')||project?.id!==id)return false
      const result=await write('jobs/cleanup',{states:['failed','awaiting_query','superseded'],token:plan.token})
      await refreshLists()
      flash('已清理 '+result.count+' 个遗留任务' + (result.retained?.length ? '，保留 '+result.retained.length+' 条任务记录' : ''))
    },'small ghost') : ''
  const info = '<section class="usage-hero'+(desktop?' usage-desktop-hero':'')+'"><div><h2>任务与用量</h2><p class="muted">' + modeInfo + '</p>' + (desktop ? '' : modelInfo) + '</div><div class="usage-hero-actions">' +
    button('刷新看板',async()=>{await refreshLists(); if(project) await refreshProject()},'small') + (desktop ? '' : cleanup) + '</div></section>'
  const totals = [['全部任务',jobs.length,usageScope==='all'?'全部项目':'当前项目'],['已完成',completed,'有结果'],['处理中',active,'排队或执行'],['待查询',awaiting.length,'需要核对'],['失败',failures.length,'需要处理']]
  const byCurrency={}
  for(const p of ledgers)for(const [k,v] of Object.entries(p.ops?.money??{}))if(v.priced)byCurrency[k]=(byCurrency[k]??0)+v.settled
  const known=Object.entries(byCurrency).map(([k,n])=>k+' '+Number(n.toFixed(9))).join(' / ')
  const costs = [ledgers.some(p=>p.ops?.calls)?['回执估值',known||'待核','独立账本，含已清理任务的已知用量']:['预估费用',estimatedCost === null ? '未配置' : '¥' + estimatedCost.toFixed(2),
    estimates.length ? '已返回用量且配置单价的 '+estimates.length+'/'+jobs.length+' 个任务' : '需要已返回的用量和已配置的单价'],
  ['实际账单',actualAmount || '未录入',billing.length ? billing.length + ' 条账单记录' : '运营录入供应商账单']]
  const renderKpis = entries => '<div class="usage-kpis">' +
    entries.map(([name,value,note]) => '<div class="usage-kpi"><span>'+x(name)+'</span><strong>'+x(value)+'</strong><small>'+x(note)+'</small></div>').join('') + '</div>'
  const scopePicker = '<div><span class="eyebrow">查看范围</span><div class="usage-segmented">' +
      [['all','全部项目'],['current','当前项目']].map(([key,label]) => button(label,()=>{usageScope=key},'small '+(usageScope===key?'active':''),key==='current'&&!project,'aria-pressed="'+(usageScope===key)+'"')).join('') +
    '</div></div>'
  const groupPicker = '<div><span class="eyebrow">任务分组</span><div class="usage-segmented">' +
      ['stage','status','task','project'].map(key => button('按'+groupNames[key],()=>{usageGroup=key},'small '+(usageGroup===key?'active':''),false,'aria-pressed="'+(usageGroup===key)+'"')).join('') +
    '</div></div>'
  const usageNote = '<div class="usage-note">只统计服务商返回的用量。预估费用与实际账单分别显示。</div>'
  const billingEditor = project && is('operations') ? '<details class="billing-panel"><summary>录入实际账单</summary><div class="grid">' +
      label('金额',input('billing_amount','','number')) + label('币种',select('billing_currency',[option('CNY','人民币 CNY',true),option('USD','美元 USD')])) +
      label('账期开始',input('billing_start','','date')) + label('账期结束',input('billing_end','','date')) +
      label('供应商账单号',input('billing_reference','','text')) + '</div>' +
      label('备注',area('billing_note','')) +
      row(button('保存账单',async el=>{const f=getForm(el);await write('billing',{amount:Number(f.get('billing_amount')),currency:f.get('billing_currency'),period_start:f.get('billing_start'),period_end:f.get('billing_end'),provider_reference:f.get('billing_reference'),note:f.get('billing_note')});await refreshLists();flash('实际账单已记录')},'primary')) +
      (billing.length ? '<div class="list">' + billing.slice().reverse().map(item=>'<div class="list-item"><div class="spread"><b>'+x(item.currency+' '+Number(item.amount).toFixed(2))+'</b><small>'+x(new Date(item.at).toLocaleString('zh-CN'))+'</small></div><p class="muted">'+x([item.period_start,item.period_end,item.provider_reference,item.note].filter(Boolean).join(' · '))+'</p></div>').join('') + '</div>' : '<p class="muted">尚未录入实际账单。</p>') +
      '</details>' : ''
  const charts = '<div class="usage-charts">'+usageStatusChart(jobs)+usageWeekChart(jobs)+usageMixChart(jobs)+usageProjectChart(scopedProjects)+usageUnitsChart(total,jobs)+'</div>'
  const board = '<section class="usage-board-section"><div class="usage-board-heading"><div><h3>'+groupHeadings[usageGroup]+'</h3><span>'+boardJobs.length+' 个任务 · 最近更新优先</span></div>' +(desktop ? groupPicker : '')+'</div>' +
      '<div class="usage-board group-'+usageGroup+'">'+
        lanes.map((lane,index) => '<details class="usage-lane" data-disclosure="usage-lane-'+x(usageGroup+'-'+lane.key)+'"'+
          ((usageGroup !== 'stage' || index === 0 || lane.jobs.some(job => ['queued','running','awaiting_query','failed'].includes(job.state))) ? ' open' : '')+'><summary><div><h4>'+x(lane.label)+'</h4><p>'+x(lane.detail)+'</p></div><b>'+lane.jobs.length+'</b></summary><div class="usage-lane-list">'+
          (lane.jobs.length ? lane.jobs.slice(0,8).map(job => usageTaskCard(job,!desktop)).join('') : '<p class="usage-empty">暂无任务</p>') +
          (lane.jobs.length>8 ? '<details class="usage-more"><summary>展开其余 '+(lane.jobs.length-8)+' 个任务</summary>'+lane.jobs.slice(8).map(job => usageTaskCard(job,!desktop)).join('')+'</details>' : '') +
        '</div></details>').join('')+
      '</div></section>'
  const table = '<details class="usage-table-details"><summary>查看详细任务表</summary>'+(detailRows?'<div class="table"><table><thead><tr><th>阶段</th><th>状态</th><th>用量</th><th>模型与任务号</th></tr></thead><tbody>'+detailRows+'</tbody></table></div>':'<p class="muted">暂无任务</p>')+'</details>'
  if (!desktop) return info + panels + renderKpis(totals.concat(costs)) + '<div class="usage-toolbar">'+scopePicker+groupPicker+usageNote+'</div>' +
    billingEditor + charts + board + table + textReviewHistory() + textReviewRules() + tools
  const priority = '<section class="usage-priority"><div class="usage-priority-heading"><h3>需要处理</h3>'+scopePicker+'</div><div class="usage-priority-grid">' +
    [['待查询',awaiting,'结果未知，优先核对原任务。'],['失败',failures,'查看失败原因和任务详情。']].map(([name,items,description]) =>
      '<section class="usage-priority-lane" aria-label="'+name+'"><div class="spread"><h4>'+name+'</h4><span class="tag '+(items.length ?
        (name === '待查询' ? 'awaiting_query' : 'failed') : '')+'">'+items.length+'</span></div><p class="muted">'+description+'</p>'+
      (items.length ? items.slice(0,2).map(item => usageTaskCard(item,false)).join('') : '<p class="usage-empty">暂无'+name+'任务。</p>')+
      (items.length>2 ? '<details class="usage-more" data-disclosure="priority-'+name+'"><summary>展开其余 '+(items.length-2)+' 个任务</summary>'+
        items.slice(2).map(item => usageTaskCard(item,false)).join('')+'</details>' : '')+'</section>').join('') + '</div></section>'
  return info + priority + panels +
    '<details class="usage-disclosure" data-disclosure="usage-costs"><summary>费用与账单</summary>'+renderKpis(costs)+usageNote+billingEditor+'</details>' +
    '<details class="usage-disclosure" data-disclosure="usage-charts"><summary>用量与图表</summary>'+renderKpis(totals)+charts+'</details>' +
    board + table + textReviewHistory() + textReviewRules() +
    (modelInfo || cleanup || tools ? '<details class="usage-disclosure" data-disclosure="usage-maintenance"><summary>任务管理</summary>'+modelInfo+cleanup+tools+'</details>' : '')
}
function focusAfterSettingsChange(id) {
  requestAnimationFrame(() => {
    const target = document.getElementById(id)
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:target?.tagName === 'H2' ? 'start' : 'nearest'})
  })
}
function modelConfigPage() {
  const info = modelConfig ?? {}
  const models = info.models ?? {}
  const canEdit = info.can_edit === true
  const desktop = desktopWorkspace.matches
  const current = info.api_key_configured ? '已配置' : '未配置'
  const voiceState = value => value ? '已配置' : '未配置'
  const startEdit = desktop && canEdit && !modelEditing ? button('编辑模型配置', () => {
    modelEditing = true
    focusAfterSettingsChange('model-edit-heading')
  },'small primary',false,'id="start-model-edit"') : ''
  const closeEdit = desktop ? button('收起编辑', () => {
    modelEditing = false
    focusAfterSettingsChange('start-model-edit')
  },'small ghost') : ''
  const roles={producer:'制片',creative:'创意策划',writer:'编剧',storyboard:'分镜师',art:'美术',vfx:'视效',director:'导演',text_review:'文字审核',text_revision:'对话修改',translate:'翻译任务',review_recheck:'导演要求复核时的模型'}
  const roleFields=Object.entries(roles).map(([key,name])=>{
    const model=info.agent_models?.[key]
    return label(name,select('agent_'+key,[option('',key==='review_recheck'?'沿用本次审核模型':'跟随项目文字模型',!model),
      ...(model&&!info.choices?.text?.includes(model)?[option(model,model+' · 连接已移除，请重新选择',true)]:[]),
      ...(info.choices?.text??[]).map(m=>option(m,m,m===model))]))
  }).join('')
  const currentModels = ['text','vision','image','video','speech'].map(key => '<div class="model-row"><span>'+
    x({text:'文字',vision:'视觉读图',image:'图片',video:'视频',speech:'语音'}[key])+'</span><code>'+x(models[key] ?? '未配置')+'</code></div>').join('') +
    Object.entries(roles).filter(([key])=>info.agent_models?.[key]).map(([key,name])=>
      '<div class="model-row"><span>'+name+'</span><code>'+x(info.agent_models[key])+'</code></div>').join('') +
    '<div class="model-row"><span>深度思考</span><code>' + x(info.text_thinking === false ? '关闭' : '开启') + '</code></div>'
  const pricingSummary = '<div class="model-cost-row"><span>费用单价</span><b>' +
    [['text_input_per_1k','输入 Token/千'],['text_output_per_1k','输出 Token/千'],['image_each','图片/次'],['video_second','视频/秒'],['speech_character','配音/字']].map(([key,name]) =>
      name + '：' + (Number.isFinite(info.pricing?.[key]) ? '¥' + info.pricing[key] : '未配置')).join(' · ') + '</b></div>'
  const summary = '<div class="spread"><h2>模型服务</h2><div class="row">' + tag(['remote','dashscope'].includes(info.mode) ? '真实服务' : '本地模拟') + startEdit + '</div></div>' +
    '<p class="job-notice">'+x(runtime.text_only ? '当前试用站暂停模型图片和视频生成。' : '媒体生成按当前项目的模型配置执行。')+' '+
    x(['remote','dashscope'].includes(info.mode) ? ((info.text_options?.[models.text]?.configured??info.api_key_configured) ? '各岗位可单独指定模型。带服务商前缀的模型使用对应连接。' : '请检查当前文字模型对应的服务端配置。') : '文字审核使用本地模拟。')+'</p>' +
    '<p class="muted">每个项目可单独配置模型、业务空间和 API Key。保存的配置从下一次模型调用开始生效。</p>' +
    '<div class="model-status-grid"><div><span>运行模式</span><b>'+x(info.mode ?? '未知')+'</b></div><div><span>地域</span><b>'+x(info.region ?? '未配置')+'</b></div><div><span>业务空间</span><b>'+x(info.workspace || '未配置')+'</b></div><div><span>百炼 API Key</span><b>'+x(current)+'</b></div><div><span>配置来源</span><b>'+x(info.source ?? '未读取')+'</b></div></div>' +
    '<div class="current-models">'+currentModels+'</div>' +
    '<div class="model-voice-row"><span>音色</span><b>中文 '+x(voiceState(info.voices?.['zh-CN']))+' · 英文 '+x(voiceState(info.voices?.en))+' · 泰语 '+x(voiceState(info.voices?.th))+'</b></div>' +
    (desktop ? '<details class="settings-read-pricing"><summary>查看费用单价</summary>'+pricingSummary+'</details>' : pricingSummary) +
    (!canEdit ? '<p class="muted">当前账号只能查看模型配置。运营或负责人可以修改。</p>' : '')
  if (!canEdit || (desktop && !modelEditing)) return card(summary,'model-overview')
  const serviceFields = label('百炼地域',select('region',[option('cn-beijing','北京',info.region === 'cn-beijing'),option('ap-southeast-1','新加坡',info.region === 'ap-southeast-1')])) +
    label('百炼业务空间 ID',input('workspace',info.workspace ?? ''))
  const textPresets=[...new Set([models.text,...(info.choices?.text??[])])].filter(Boolean)
  const modelFields = label('文字模型','<input name="text" list="text-presets" value="'+x(models.text??'qwen3.8-flash')+'"><datalist id="text-presets">'+
      textPresets.map(id=>'<option value="'+x(id)+'">'+x(info.text_options?.[id]?.provider??'百炼')+'</option>').join('')+'</datalist>') +
      label('视觉读图模型',input('vision',models.vision ?? 'qwen3-vl-plus')) +
      label('图片模型',input('image',models.image ?? 'qwen-image-3.0-pro')) +
      label('视频模型',input('video',models.video ?? 'wan3.0-video')) +
      label('语音模型',input('speech',models.speech ?? 'qwen-audio-3.1-tts-flash'))
  const voiceFields = label('中文音色 ID',input('voice_zh','')) + label('英文音色 ID',input('voice_en','')) + label('泰语音色 ID',input('voice_th',''))
  const editorFields = [['服务接入',serviceFields],['模型选择',modelFields],['各岗位与翻译的文字模型',roleFields],['配音音色',voiceFields]].map(([title,fields]) =>
    (desktop ? '<h3 class="settings-group-heading">'+title+'</h3>' : '')+'<div class="grid settings-fields">'+fields+'</div>').join('')
  const editor = form('model-config', editorFields +
      '<label class="label-inline"><input type="checkbox" name="text_thinking" value="1"'+(info.text_thinking === false ? '' : ' checked')+'> 启用百炼文字模型深度思考</label>' +
      '<details class="pricing-fields"><summary>费用单价（人民币，留空不修改）</summary><div class="grid">' +
      label('输入 Token / 千',input('text_input_per_1k',info.pricing?.text_input_per_1k ?? '','number')) +
      label('输出 Token / 千',input('text_output_per_1k',info.pricing?.text_output_per_1k ?? '','number')) +
      label('720P 图片 / 次',input('image_each',info.pricing?.image_each ?? '','number')) +
      label('720P 视频 / 秒',input('video_second',info.pricing?.video_second ?? '','number')) +
      label('配音 / 字',input('speech_character',info.pricing?.speech_character ?? '','number')) + '</div>' +
      '<p class="muted">单价由项目运营按实际采购价格填写。任务页只显示估算，不替代供应商账单。</p></details>' +
      '<details><summary>更新百炼 API Key</summary>' + label('API Key','<input name="api_key" type="password" autocomplete="new-password" placeholder="'+(info.api_key_configured ? '留空保留现有 Key' : '输入 API Key')+'">') + '</details>' +
      row(button('保存模型配置',async el=>{
        const f=getForm(el)
        const textPrice=key=>f.get('text')!==models.text&&f.get(key)===String(info.pricing?.[key]??'')?'':f.get(key)
        const result=await api(base()+'/model-config','POST',{
          agent_models:Object.fromEntries(Object.keys(roles).map(key=>[key,f.get('agent_'+key)])),
          region:f.get('region'),workspace:f.get('workspace'),text:f.get('text'),vision:f.get('vision'),image:f.get('image'),video:f.get('video'),speech:f.get('speech'),
          voice_zh:f.get('voice_zh'),voice_en:f.get('voice_en'),voice_th:f.get('voice_th'),api_key:f.get('api_key'),
          text_input_per_1k:textPrice('text_input_per_1k'),text_output_per_1k:textPrice('text_output_per_1k'),
          image_each:f.get('image_each'),video_second:f.get('video_second'),speech_character:f.get('speech_character'),
          text_thinking:f.has('text_thinking') ? '1' : '',
        })
        modelConfig=result
        clearFormDraft(el.closest('form'))
        modelEditing = false
        if (desktop) focusAfterSettingsChange('start-model-edit')
        flash('模型配置已保存，新的真实任务将使用这组配置。')
      },'primary')+closeEdit))
  return desktop ? card(summary,'model-overview') + card('<h2 id="model-edit-heading" tabindex="-1">编辑模型配置</h2>' + editor,'settings-editor') :
    card(summary+editor)
}
function teamPage() {
  const members = Object.entries(project.members).map(([role, account]) => ({
    role, account, name: project.member_profiles?.[account]?.name ?? actorName(account),
    label: role === 'operations' ? '运营' : role === 'director' ? '编导' : role === 'owner' ? '负责人' : '历史兼容审核',
  }))
  const canEdit = is('operations')
  const desktop = desktopWorkspace.matches
  const editMember = item => canEdit && desktop && ['director','owner'].includes(item.role) ?
    button('更换'+item.label, () => {
      teamEditRole = item.role
      focusAfterSettingsChange('team-edit-heading')
    },'small ghost',false,'id="team-edit-'+item.role+'"') : ''
  const memberForm = role => '<div class="grid">' +
    label('账号', input(role + '_account', '', 'text')) +
    label('姓名', input(role + '_name', '', 'text')) +
    label('新账号初始密码', input(role + '_password', '', 'password')) + '</div>'
  const summary = '<h2>团队与权限</h2>' +
    '<p class="muted">成员可访问分配给自己的项目。'+(canEdit ? '运营可以更换编导或负责人。' : '只有项目运营可以管理成员。')+'</p>' +
    '<p class="muted">运营提交需求、选创意并验收成片。编导制作剧本、分镜、镜头和语言素材。负责人查看进度并给反馈。'+
    (session.role==='inspector' ? '当前 Admin 是试用检查账号，可查看多个岗位的操作。' : '')+'</p>' +
    '<div class="team-members">' + members.map(item => '<div class="team-member"><span>' + x(item.label) + '</span><b>' + x(item.name) + '</b><small>' + x(item.account) + '</small>'+editMember(item)+'</div>').join('') + '</div>'
  if (!canEdit || (desktop && !teamEditRole)) return card(summary,'team-overview')
  const closeEdit = desktop ? button('收起编辑', () => {
    const previous = teamEditRole
    teamEditRole = null
    focusAfterSettingsChange('team-edit-'+previous)
  },'small ghost') : ''
  const memberSections = [['director','编导'],['owner','负责人']].map(([role,label]) =>
    '<details data-disclosure="team-form-'+role+'"'+((desktop ? teamEditRole === role : role === 'director') ? ' open' : '')+
    '><summary>添加或替换'+label+'</summary>' + memberForm(role) + '</details>').join('')
  const editor = form('team-update', memberSections +
      row(button('保存团队成员', async el => {
        const f = getForm(el)
        const members = {}
        for (const role of ['director','owner']) {
          const account = String(f.get(role + '_account') ?? '').trim()
          if (!account) continue
          members[role] = { account, name:String(f.get(role + '_name') ?? '').trim(), password:String(f.get(role + '_password') ?? '') }
        }
        if (!Object.keys(members).length) throw new Error('请填写至少一个要添加或替换的成员账号')
        await write('team', { members })
        const previous = teamEditRole
        teamEditRole = null
        await refreshProject()
        if (desktop && previous) focusAfterSettingsChange('team-edit-'+previous)
        flash('团队成员已更新，新账号可立即登录')
      }, 'primary')+closeEdit))
  return desktop ? card(summary,'team-overview')+card('<h2 id="team-edit-heading" tabindex="-1">编辑团队成员</h2>'+
    '<p class="muted">使用现有账号时只填账号。创建新账号时填写姓名和初始密码。</p>'+editor,'settings-editor') :
    card(summary+editor)
}
function focusNextAction(destination, canAct, targetSelector) {
  const actionable = {
    brief:'#brief-editor textarea[name="raw"]',
    story:session.role === 'director' ? '#character-cards input[name="name0"]' : '.panel',
    assets:session.role === 'director' ? '[id^="asset-person-"] select' : '.panel',
    shots:session.role === 'director' ? 'details.shot-arrangement > summary' : '.panel',
    language:session.role === 'director' ? '#language-edit input, #language-edit select, .panel button' : '.panel',
    delivery:session.role === 'director' ? '#composer select' : ['operations','reviewer'].includes(session.role) ? 'form[id^="delivery-review-"] input' : 'a.btn',
  }
  const desktopTarget = desktopWorkspace.matches ?
    { story:'#workspace-panel > .panel', assets:'.asset-workspace-overview', shots:'.shot-desk-card',
      delivery:active(6,language) || cur('delivery',language)?.status === 'pending_review'
      ? '#delivery-preview' : '.delivery-composer' }[destination] : null
  const target = canAct ?
    document.querySelector(targetSelector || desktopTarget || actionable[destination] || '.workflow-heading') :
    document.querySelector('.next-action')
  if (target?.tagName === 'DETAILS') target.open = true
  target?.scrollIntoView({ behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block:'center' })
  if (target && ['INPUT','TEXTAREA','SELECT'].includes(target.tagName)) target.focus({ preventScroll:true })
}
function nextAction() {
  const review=kind=>project.artifacts?.[project.pending_reviews?.[kind]]??cur(kind)
  const brief=cur('brief'), idea=review('concept'), script=review('script'), board=cur('storyboard'), cut=cur('cut')
  const nextLanguage = productionLanguages().find(code=>!active(6,code)) ?? language
  const lang=cur('language',nextLanguage), delivery=cur('delivery',nextLanguage)
  const director=is('director'), ops=is('operations'), approver=is(project.members.reviewer ? 'reviewer' : 'operations')
  let title, detail, destination, targetSelector, buttonLabel, nextShot, canAct=false
  if (!brief) { title=ops ? '开始创作' : '等待运营提交创作需求'; detail=ops ? '写一个想法或上传剧本，AI 会整理需求并准备创意。' : '需求提交后，编导会收到站内通知并开始准备创意。'; destination='brief'; canAct=ops }
  else if (!active(1) || idea?.status === 'pending_review') {
    destination='story'
    if (idea?.status === 'pending_review') {title='选择创意方向';detail=ops ? '比较候选，选择一个或填写意见退回。' : '等待运营选择创意方向。';canAct=ops}
    else {title='准备创意方向';detail=director ? (!cur('characters') ? '进入创意页面，使用 AI 根据 Brief 准备角色和创意。' : '生成创意，检查或修改后提交运营选择。') : '等待编导准备创意并提交。';canAct=director}
  } else if (!active(2) || script?.status === 'pending_review') {
    destination='story'
    if (script?.status === 'pending_review') {title='审核剧本';detail=ops ? '阅读剧本，通过或填写意见退回。' : '等待运营审核剧本。';canAct=ops}
    else {title='准备剧本';detail=director ? '根据已选创意生成剧本，检查或逐段修改后提交审核。' : '等待编导提交剧本。';canAct=director}
  } else if (!active(3) || (board?.has_shot_rework && board.ref !== active(3)?.artifact_ref)) {
    const boardReady = board?.upstream === active(2).ref
    destination=boardReady ? 'shots' : 'story'
    title=boardReady ? '检查并确认文字分镜' : '生成分镜脚本'
    if (!boardReady) targetSelector='#storyboard-conversion'
    detail=director ? (boardReady ? '核对分镜时序和入画人物。参考素材按需添加，不影响确认。' : '把已确认的剧情剧本转换为分镜脚本。') : '等待编导确认分镜。';canAct=director
  } else if (!active(4)) {
    destination='shots'; const approved=project.artifacts[active(3).artifact_ref], missing=approved?.data.shots.filter(shot => !project.selected[shot.shot_id]) ?? []
    title=missing.length ? '生成并选择镜头视频' : '检查画面与接镜'
    nextShot = missing[0]?.shot_id
    if (nextShot) targetSelector='#shot-inspector'
    if (!nextShot) targetSelector='#shot-stitching'
    detail=director ? (missing.length ? '还有 '+missing.length+' 个镜头未选用视频：'+missing.map(shot=>shot.shot_id).join('、')+'。生成后看片并选择。' : '保存画面基准，生成拼接预览，逐个检查接镜后确认。') : '等待编导完成镜头、接镜和画面确认。';canAct=director
  } else if (!active(5,nextLanguage)) {
    destination='language';title='制作'+languageLabel(nextLanguage)+'语言素材';detail=director ? (nextLanguage === 'zh-CN' ? '用已确认的中文剪辑制作字幕与同步预览。' : !lang?.data.reviewed ? '生成并确认该语种译文，再制作镜头视频。' : '选用每镜视频，再生成同步预览。') : '等待编导完成该语种的语言素材。';canAct=director
  } else if (!active(6,nextLanguage)) {
    destination='delivery'
    if (delivery?.status === 'pending_review') {
      title='验收'+languageLabel(nextLanguage)+'成片'
      detail=approver ? '播放成片，核对接镜、字幕、台词、口型和音轨后通过或退回。' : '等待运营完成成片验收。' + (project.members.reviewer ? ' 此历史项目由兼容审核账号处理。' : '')
      canAct=approver
    }
    else if (delivery?.status === 'draft' && delivery.upstream === active(5,nextLanguage)?.ref) {
      title='提交'+languageLabel(nextLanguage)+'成片验收'; detail='检查成片预览后提交验收。'; canAct=director
    } else if (!active(5,nextLanguage)?.delivery_manifest) {
      destination='language'; title='更新'+languageLabel(nextLanguage)+'同步预览'
      detail='旧语言确认缺少合成清单。可沿用已有语言素材新建草稿，重新确认同步预览。'; canAct=director
    } else {title='合成'+languageLabel(nextLanguage)+'成片';detail=director ? '合成后看片并提交该语种验收。' : '等待编导合成并提交成片。';canAct=director}
  } else {
    const canDownload = ops && project.languages.includes(nextLanguage)
    destination='delivery'; title=languageLabel(nextLanguage)+'成片已通过验收'
    detail=canDownload ? '打开交付文件即可下载当前验收版。' : '成片已通过验收，可在交付页查看。'
    buttonLabel=canDownload ? '打开交付文件' : '查看验收版'
    canAct=true
  }
  const crossStage = tab !== destination
  const actionStyle = desktopWorkspace.matches ? (canAct && !crossStage ? 'primary small' : 'ghost small') :
    (canAct ? 'primary' : 'small')
  return '<section class="next-action' + (canAct ? ' actionable' : '') + (crossStage ? ' cross-stage' : '') +
    '" data-stage="'+destination+'" aria-label="当前待办"><div><span class="eyebrow">当前待办</span><h2>'+x(title)+'</h2><p>'+x(detail)+'</p></div>' +
    button(buttonLabel ?? (canAct ? (crossStage ? '去处理' : '开始处理') : '查看进度'),() => {
      switchTab(destination)
      if (destination === 'language' || destination === 'delivery') language = nextLanguage
      if (destination === 'story') storySection = null
      if (destination === 'shots' && active(3)) {
        if (nextShot) selectedShotId = nextShot
        shotSection = nextShot ? 'video' : 'join'
      }
      requestAnimationFrame(() => focusNextAction(destination,canAct,targetSelector))
    },actionStyle) + '</section>'
}
function runningJobsNotice() {
  const pending=Object.values(project.jobs).filter(j => ['queued','running','awaiting_query'].includes(j.state))
  if (!pending.length) return ''
  const executing=pending.filter(j => ['queued','running'].includes(j.state))
  const queryable=pending.filter(j => j.state === 'awaiting_query' && j.query_available)
  const visible=[...executing,...queryable]
  if (!visible.length) return ''
  const summary=[
    executing.length ? executing.length+' 个正在处理' : '',
    queryable.length ? queryable.length+' 个结果未知但可查询' : '',
  ].filter(Boolean).join('，')
  const next=queryable.length ? '请查询原任务后再决定是否重试。' : '完成后刷新项目查看结果。'
  return '<div class="job-notice"><span>'+x('当前有 '+summary+'。'+next)+'</span>' + button('刷新状态',refreshProject,'small') + button('查看任务',() => switchTab('jobs'),'small ghost') + '</div>'
}
function tabRequirement(tabName) {
  const brief = cur('brief')
  if (['brief','jobs','models','skills','team'].includes(tabName)) return ''
  if (!brief) return '先完成需求，再进入后续制作。'
  if (tabName === 'story') return ''
  if (['assets','shots'].includes(tabName) && !active(2)) return '运营或编导确认剧本后开放。'
  if (['assets','shots'].includes(tabName) && !active(3) && cur('storyboard')?.upstream !== active(2)?.ref) {
    return '请先在「创意与剧情剧本」的剧情剧本下方生成分镜脚本。'
  }
  if (tabName === 'delivery' && !active(4)) return '完成画面与接镜确认后开放。'
  return ''
}
function lockedTabCard(tabName, requirement) {
  return card('<div class="locked-stage-icon">⌛</div><h2>' + x(tabNames[tabs.indexOf(tabName)]) + '尚未开放</h2><p class="text">' + x(requirement) + '</p>' +
    button('返回需求与当前待办',() => switchTab('brief'), 'small'))
}
function projectPage() {
  const currentRoute = focus ? project.artifacts[focus] : null
  const currentImage = focus && project.assets[focus]?.kind === 'image' ? project.assets[focus] : null
  const panel = { brief:briefPage, story:storyPage, assets:assetsPage, shots:shotPage, language:languagePage, delivery:deliveriesPage, jobs:jobsPage, skills:skillsPage, models:modelConfigPage, team:teamPage }[tab]
  const lock = tabRequirement(tab)
  const completedProject = projectDelivered()
  const readOnlyStage = completedProject && !completedEdit && ['story','assets','shots','language'].includes(tab)
  const readOnlyAssetWorkspace = readOnlyStage && desktopWorkspace.matches && tab === 'assets'
  const storyKey = desktopWorkspace.matches && tab === 'story' && !lock ? currentStorySection() : null
  const assetTargets = new Map()
  const assetContent = tab === 'assets' && !lock ? assetsPage(readOnlyAssetWorkspace,assetTargets) : ''
  const imageFeedbackKind = tab === 'assets' ? {characters:'人物图',scenes:'场景图',props:'道具图'}[assetTab] : ''
  const personChoices = currentImage || project.feedback?.some(item=>project.assets[item.ref]?.kind === 'image') ? characterFeedbackChoices() : []
  const imageFeedbackLabel = ref => {
    const asset = project.assets[ref]
    const kind = materialAssetTab(asset)
    return kind === 'scenes' ? sceneImageLabel(asset) : kind === 'props' ? propImageLabel(asset) :
      personChoices.find(item=>item.ref === ref)?.label ?? ref
  }
  const highlighted = currentRoute ? card('<div id="notification-target"><div class="spread"><h2>通知对应版本</h2>' + tag(currentRoute.status) + '</div>' + version(currentRoute) + note(currentRoute) +
    show(currentRoute.data,'查看对应产物') + (currentRoute.type === 'delivery' ? video(base()+'/deliveries/'+encoded(currentRoute.ref)+'/preview','通知对应成片') : '')+'</div>') :
    currentImage ? card('<div id="notification-target"><h2>反馈对应图片</h2><p>'+x(imageFeedbackLabel(currentImage.ref))+'</p>'+picture(currentImage.ref,'反馈对应图片')+
      '<a href="'+x(media(currentImage.ref))+'" target="_blank" rel="noopener">查看原图</a></div>') : ''
  const feedbackTypes = { brief:['brief'], story:storyKey ? [storyKey] : ['characters','concept','script'],
    shots:['storyboard','cut'], language:['language'], delivery:['delivery'] }
  const feedbackArtifacts = Object.values(project.artifacts).filter(a => (feedbackTypes[tab] ?? []).includes(a.type) && (!a.language || a.language === language)).reverse()
  const feedbackOptions = imageFeedbackKind ? [...assetTargets].sort(([,a],[,b])=>Number(Boolean(b.bound))-Number(Boolean(a.bound)))
    .map(([ref,item])=>option(ref,item.label+(item.bound ? ' · 已绑定' : ''))) :
    feedbackArtifacts.map(a => artifactVersionOption(a, ({brief:'运营 Brief',characters:'人物设定',concept:'创意方向',script:'完整剧情剧本',storyboard:'分镜脚本',cut:'画面与接镜',language:'语言素材',delivery:'成片'}[a.type] ?? a.type) + ' · ' + a.ref))
  const feedbackFormId = imageFeedbackKind ? {characters:'character-feedback',scenes:'scene-feedback',props:'prop-feedback'}[assetTab] : 'feedback'
  const feedbackField = imageFeedbackKind ? '反馈的'+(assetTab === 'characters' ? '人物参考图' : imageFeedbackKind) : '反馈版本'
  const feedback = is('operations') && feedbackOptions.length ? card('<details><summary>运营给编导反馈'+x(imageFeedbackKind || '')+'</summary><p class="muted">'+
    (imageFeedbackKind ? '选择上方的具体图片，填写给编导的意见。' : '选择要反馈的版本并填写意见。需要选择或退回待确认的创意、剧本和成片时，请使用对应版本里的确认按钮。')+'</p>' + form(feedbackFormId,
    label(feedbackField,select('ref',feedbackOptions)) +
    label('反馈意见',area('note','')) + button('发送给编导',el => write('feedback',Object.fromEntries(getForm(el))),'small')) + '</details>') : ''
  const ownerFeedback = session.role === 'owner' && (!imageFeedbackKind || feedbackOptions.length) ? card('<details><summary>'+(imageFeedbackKind ? '负责人反馈'+x(imageFeedbackKind) : '负责人业务反馈')+'</summary>' + form('owner-'+feedbackFormId,
    label(feedbackField,select('ref',imageFeedbackKind ? feedbackOptions : [option('','项目整体'), ...feedbackOptions])) +
    label('意见',area('note','')) + button('发送业务反馈',el => write('feedback',Object.fromEntries(getForm(el))),'small')) + '</details>') : ''
  const feedbackHistory = project.feedback?.length ? card('<div class="spread"><h2>项目反馈</h2><span class="tag">项目成员可见</span></div><div class="list">' +
    project.feedback.slice().reverse().map(item => '<div class="list-item"><div class="spread"><b>' + x(actorName(item.actor)) + '</b><small>' + x(new Date(item.at).toLocaleString('zh-CN')) + '</small></div><p class="text">' + x(item.note) + '</p><small>' +
      x(project.assets[item.ref]?.kind === 'image' ? '对应图片 '+imageFeedbackLabel(item.ref) : item.ref ? '对应版本 '+item.ref : '项目整体意见') + '</small></div>').join('') + '</div>') : ''
  const series = project.episode?.series_id ?? project.id
  const episodes = projects.filter(item => item.series_id === series).sort((a,b) => a.number - b.number)
  const episodeLinks = episodes.length > 1 ? row(episodes.map(item => button('第 ' + item.number + ' 集 · ' + item.title,
    () => enter(item.id, tab), item.id === project.id ? 'small active' : 'small', item.id === project.id)).join('')) : ''
  const newEpisode = is('operations') && active(3) && tab === 'brief' ? '<details><summary>新建续集</summary>' +
    form('new-episode', label('续集名称', input('title')) + button('创建并沿用已确认资产', async el => {
      const result = await write('episodes', { title:getForm(el).get('title') })
      await refreshLists()
      await enter(result.id)
      const summary=result.import_summary
      if(summary)flash('已导入 '+summary.candidates.length+' 项，'+summary.issues.length+' 项不可用。请核对上集来源。')
    },'primary')) + '</details>' : ''
  const board=cur('storyboard'), cover=board && Object.values(board.data.keyframes ?? {}).find(ref=>project.assets[ref]?.kind==='image')
  const workingLanguages=productionLanguages()
  const confirmed=[1,2,3,4].filter(step=>active(step)).length +
    workingLanguages.reduce((sum,code)=>sum+Number(Boolean(active(5,code)))+Number(Boolean(active(6,code))),0)
  const canRequestEdit = is('operations') || is('director')
  const unsaved = [...formDrafts.keys()].some(key => key.startsWith(project.id + ':' + session.role + ':'))
  const tabState = {
    brief:cur('brief') ? '已提交' : '待填写',
    story:'创意' + (active(1) ? '已确认' : '待确认') + ' · 剧本' + (active(2) ? '已确认' : '待确认'),
    assets:tabRequirement('assets') ? '未开放' : assetPreparation(board).ready ? '已准备' : '按需选用',
    shots:tabRequirement('shots') ? '未开放' : [active(3),active(4)].filter(Boolean).length + '/2',
    language:workingLanguages.length > 1 ? workingLanguages.filter(code=>active(5,code)).length+'/'+workingLanguages.length+' 已确认' : active(5,language) ? '已确认' : active(4) ? '待制作' : '未开放',
    delivery:workingLanguages.length > 1 ? workingLanguages.filter(code=>active(6,code)).length+'/'+workingLanguages.length+' 已验收' : languageProgress(language),
  }
  const workflowTab = tabs.includes(tab)
  const readOnlyShotWorkspace = readOnlyStage && desktopWorkspace.matches && tab === 'shots' && Boolean(cur('storyboard')?.data.shots.length)
  const advice = agentAdvice(tab === 'story' ?
    (storyKey ? [cur(storyKey)?.ref,storyKey==='script' ? cur('storyboard')?.ref : null].filter(Boolean) : [cur('storyboard')?.ref,cur('script')?.ref, cur('concept')?.ref].filter(Boolean)) :
    tab === 'assets' || tab === 'shots' ? [cur('storyboard')?.ref].filter(Boolean) :
    tab === 'language' ? [cur('language',language)?.ref].filter(Boolean) :
    tab === 'delivery' ? [cur('delivery',language)?.ref].filter(Boolean) : [])
  const adviceBelow = desktopWorkspace.matches && ['story','assets','shots','delivery'].includes(tab)
  const panelLabel = workflowTab ? 'role="tabpanel" aria-labelledby="workspace-tab-'+tab+'"' :
    'role="region" aria-label="'+({ jobs:'任务与用量', skills:'Agent 与 Skill', models:'模型配置', team:'团队与权限' })[tab]+'"'
  return '<div class="project-hero">' + (cover ? '<div class="hero-art" aria-hidden="true"><img src="'+x(media(cover))+'" alt=""></div>' : '') +
    '<div class="hero-content"><h1>' + x(project.title) + '</h1><p class="hero-people">' +
    x([...new Set(Object.values(project.members).map(actorName))].join('  /  ') + (project.brief.due ? ' · 期望交付 ' + project.brief.due : '')) +
    '</p><div class="hero-actions"><span class="hero-status"><i></i> '+(completedProject ? '全部交付语种已验收' : '制作中')+'</span><span class="hero-count">已确认 <b>'+confirmed+'</b> / '+(4+workingLanguages.length*2)+' 个节点</span><span id="unsaved-indicator" class="unsaved-indicator"'+(unsaved ? '' : ' hidden')+'>本机草稿未提交</span>' + button('刷新项目',refreshProject,'small ghost') + '</div></div></div>' +
    episodeLinks + newEpisode + '<nav class="tabs" role="tablist" aria-label="项目工作区">' + tabs.map((v,i) => {
      const requirement = tabRequirement(v), blocked = Boolean(requirement) && v !== 'jobs'
      return button(tabNames[i],() => switchTab(v),'stage-tab' + (v === tab ? ' active' : ''),false,
        'id="workspace-tab-'+v+'" data-stage="'+v+'" role="tab" aria-selected="'+(v===tab)+'" aria-controls="workspace-panel" tabindex="'+(v===tab?0:-1)+'"'+(blocked ? ' data-locked title="'+x(requirement)+'"' : ''),tabState[v])
    }).join('') + '</nav>' +
    (workflowTab && !(tab==='brief'&&is('operations')&&(!cur('brief')||briefEditing)) ? nextAction() : '') + runningJobsNotice() +
    (workflowTab ? Object.values(project.jobs).reverse().filter(j=>j.actor===session.account&&j.auto_review?.can_resume&&
      (!j.plan.prompt_only||!['assets','shots'].includes(tab))&&
      !Object.values(project.jobs).some(n=>n.retry_of===j.id)).slice(0,1).map(j=>'<aside class="review-recovery">'+
      x(usageJobLabels[j.plan.task]??j.plan.task)+' '+x(j.plan.shot_id??'')+reviewStatus({...j,project_id:project.id})+'</aside>').join(''):'') +
    (adviceBelow ? '' : advice) +
    highlighted +
    (readOnlyStage ? '<section class="completed-lock"><b>项目已完成，当前内容只读。</b><span>如需修改这一阶段，会重开后续确认并产生新版本；已有成片和历史文件继续保留。</span>' +
      (canRequestEdit ? button('进入修改模式',async ()=>{
        if (!await confirmAction('进入修改模式后，保存改动会重开后续确认。已有历史文件和成片不会删除。继续吗？')) return false
        completedEdit = true
      },'small') : '') + '</section>' : '') +
    (storyKey ? storyNavigation(storyKey) : '') +
    '<div id="workspace-panel" data-stage="'+tab+'" '+panelLabel+(readOnlyStage ? ' class="completed-readonly"'+(readOnlyShotWorkspace || readOnlyAssetWorkspace || tab === 'language' || tab === 'story' ? '' : ' inert') : '')+'>' +
    (lock ? lockedTabCard(tab,lock) : tab === 'assets' ? assetContent : tab === 'language' ? languagePage(readOnlyStage) :
      tab === 'story' ? storyPage(storyKey,readOnlyStage) : readOnlyShotWorkspace ? shotPage(true) : panel()) + '</div>' +
    (adviceBelow ? advice : '') + feedbackHistory + feedback + ownerFeedback
}
function updateSubtitleRange(control) {
  const controls = control.closest('.timeline-controls')
  const startControl = controls?.querySelector('input[name^="ss"]')
  const endControl = controls?.querySelector('input[name^="se"]')
  const range = controls?.closest('.list-item')?.querySelector('.audio-wave-range')
  if (!startControl || !endControl || !range) return
  const shotStart = Number(startControl.min)
  const duration = Number(endControl.max) - shotStart
  if (!duration) return
  const left = Math.max(0, Math.min(100, (Number(startControl.value) - shotStart) / duration * 100))
  const width = Math.max(2, Math.min(100 - left, (Number(endControl.value) - Number(startControl.value)) / duration * 100))
  range.dataset.barLeft = String(left)
  range.dataset.barWidth = String(width)
  range.style.left = left + '%'
  range.style.width = width + '%'
}
function mountVisualData() {
  for (const [data,property] of [['barWidth','width'],['barHeight','height'],['barLeft','left']]) {
    const attribute = 'data-' + data.replace(/[A-Z]/g, match => '-' + match.toLowerCase())
    for (const node of root.querySelectorAll('[' + attribute + ']')) {
      const percent = Number(node.dataset[data])
      if (Number.isFinite(percent)) node.style[property] = Math.max(0, Math.min(100, percent)) + '%'
    }
  }
}
function mountWaveforms() {
  const Context = window.AudioContext || window.webkitAudioContext
  if (!Context) return
  for (const node of root.querySelectorAll('[data-waveform-src]')) {
    const src = node.dataset.waveformSrc
    const bars = node.querySelector('.audio-wave-bars')
    if (!src || !bars || node.dataset.ready === '1') continue
    node.dataset.ready = '1'
    void fetch(src).then(response => response.arrayBuffer()).then(buffer => new Promise((resolve, reject) => {
      const context = new Context()
      context.decodeAudioData(buffer, audio => { context.close(); resolve(audio) }, reject)
    })).then(audio => {
      const channel = audio.getChannelData(0)
      const count = 56, step = Math.max(1, Math.floor(channel.length / count))
      const peaks = Array.from({length:count}, (_, index) => {
        let peak = 0
        for (let i=index*step; i<Math.min(channel.length,(index+1)*step); i+=Math.max(1,Math.floor(step/30))) peak = Math.max(peak, Math.abs(channel[i]))
        return peak
      })
      const max = Math.max(.01, ...peaks)
      bars.innerHTML = '<svg viewBox="0 0 560 54" preserveAspectRatio="none" aria-hidden="true">' +
        peaks.map((peak, index) => {
          const height = Math.max(6, Math.round(peak / max * 52))
          return '<rect x="'+index*10+'" y="'+((54-height)/2)+'" width="7" height="'+height+'" rx="2"></rect>'
        }).join('') + '</svg>'
    }).catch(() => { bars.innerHTML = '<span class="audio-wave-error">波形暂不可读，仍可试听和调整时间</span>' })
  }
}
function mountShotArrangement() {
  const form = root.querySelector('#shot-arrangement-form')
  if (!form) return
  const script = project.artifacts[active(2)?.artifact_ref]?.data
  const maxShotCount = cur('brief')?.data.max_shot_count
  const list = form.querySelector('[data-shot-cards]')
  const impact = form.querySelector('[data-shot-impact]')
  const snapshot = JSON.parse(form.querySelector('[data-shot-snapshot]').value || '[]')
  const original = new Map(snapshot.map(shot => [shot.shot_id, shot]))
  const template = form.querySelector('[data-new-shot-template]')
  const pairs = shots => new Set(shots.slice(0, -1).map((shot, index) => shot.shot_id + ':' + shots[index + 1].shot_id))
  const content = shot => JSON.stringify({
    beat_ids:shot.beat_ids, purpose:shot.purpose, character_ids:[...shot.character_ids].sort(), scene:shot.scene, framing:shot.framing,
    scene_group_id:shot.scene_group_id, camera:shot.camera, start_state:shot.start_state, action:shot.action, end_state:shot.end_state,
    continuity:shot.continuity, duration_ms:shot.duration_ms, dialogue:shot.dialogue,
  })
  const field = (card, name) => card.querySelector('[data-field="' + name + '"]')
  const readShot = card => {
    const text = name => field(card, name)?.value.trim() ?? ''
    const beatIds = [...card.querySelectorAll('[data-field="beat_ids"]:checked')].map(node => node.value)
    const characterIds = [...card.querySelectorAll('[data-field="character_ids"]:checked')].map(node => node.value)
    return {
      shot_id:card.dataset.shotId, beat_ids:beatIds, purpose:text('purpose'), character_ids:characterIds,
      scene:text('scene'), scene_group_id:text('scene_group_id'), framing:text('framing'), camera:text('camera'), start_state:text('start_state'),
      action:text('action'), end_state:text('end_state'), continuity:text('continuity'),
      duration_ms:Math.round(Number(field(card, 'duration_ms')?.value ?? 0) * 1000),
    }
  }
  const cards = () => [...list.querySelectorAll('[data-shot-card]')]
  const readAll = () => {
    const shots = cards().map((card, index) => {
      const shot = readShot(card)
      const kept = new Set(original.get(shot.shot_id)?.dialogue.map(line => line.line_id))
      return { ...shot, order:index + 1, dialogue:shotLines(shot, script).filter(line => kept.has(line.line_id)) }
    })
    const owners=cueOwners(shots,new Map(script.beats.map(b=>[b.beat_id,b])))
    for(const shot of shots)shot.dialogue=shotLines(shot,script).filter(l=>
      owners.get(l.line_id)?owners.get(l.line_id)===shot.shot_id:shot.dialogue.some(d=>d.line_id===l.line_id))
    const assigned = new Set(shots.flatMap(shot => shot.dialogue.map(line => line.line_id)))
    for (const shot of shots) {
      const kept = new Set(shot.dialogue.map(line => line.line_id))
      shot.dialogue = shotLines(shot, script).filter(line => {
        if (kept.has(line.line_id)) return true
        if (assigned.has(line.line_id)) return false
        assigned.add(line.line_id)
        return true
      })
    }
    return shots
  }
  const updateCard = (card, index, shot) => {
    card.querySelector('[data-shot-sequence]').textContent = '视频组 ' + (index + 1) + ' · ' + groupCount(shot) + ' 镜'
    card.querySelector('[data-shot-id-label]').textContent = shot.shot_id
    card.querySelector('[data-shot-duration]').textContent = (shot.duration_ms / 1000 || 0) + ' 秒'
    card.querySelector('[data-shot-summary]').textContent = [shot.framing, shot.action].filter(Boolean).join(' · ')
    const lines = shot.dialogue
    const keyframe = project.artifacts[form.dataset.boardRef]?.data.keyframes?.[shot.shot_id]
    const names = script.characters.filter(person => shot.character_ids.includes(person.character_id)).map(person => person.name)
    card.querySelector('.shot-card-meta').innerHTML = '<span>首帧：' + x(keyframe || '未选（可选）') + '</span><span>出场：' +
      x(names.join('、') || '无人物入画') + '</span><span>' + (lines.length ? lines.length + ' 句对白' : '无对白') + '</span>'
    card.querySelector('[data-shot-dialogue]').innerHTML = lines.length ? lines.map(line =>
      '<p><b>' + x(script.characters.find(person => person.character_id === line.speaker_id)?.name ?? line.speaker_id) + '</b> · ' + x(line.text) + '</p>').join('') :
      '<p class="muted">本镜没有对白。</p>'
    for (const direction of ['up','down']) {
      const node = card.querySelector('[data-shot-command="' + direction + '"]')
      node.disabled = direction === 'up' ? index === 0 : index === cards().length - 1
      node.setAttribute('aria-label', (direction === 'up' ? '上移' : '下移') + '镜头 ' + (index + 1))
    }
    const remove = card.querySelector('[data-shot-command="delete"]')
    remove.setAttribute('aria-label', '删除镜头 ' + (index + 1))
  }
  const updateImpact = () => {
    const current = readAll()
    cards().forEach((card,index) => {
      const shot=current[index], next=current[index+1]
      updateCard(card,index,shot)
      const menu=card.querySelector('[data-group-edit]')
      const split=groupParts(shot).filter(p=>splitVideoGroup(shot,p.start,'NEW'))
      const merged=next&&mergeVideoGroups(shot,next)
      const markup=(merged?'<button type="button" class="btn small ghost" data-shot-command="merge">与下一组合并 · '+merged.duration_ms/1000+' 秒</button>':'')+
        (split.length?'<label>拆分点 <select data-split-at>'+split.map(p=>'<option value="'+p.start+'">'+p.start/1000+' 秒 · 镜头 '+p.number+' 前</option>').join('')+'</select></label><button class="btn small ghost" type="button" data-shot-command="split">拆成两组</button>':'')
      if(menu.dataset.markup!==markup){menu.innerHTML=markup;menu.dataset.markup=markup}
      menu.hidden=!markup
    })
    const now = new Map(current.map(shot => [shot.shot_id, shot]))
    const added = current.filter(shot => !original.has(shot.shot_id)).map(shot => shot.shot_id)
    const deleted = [...original.keys()].filter(id => !now.has(id))
    const oldSurviving = snapshot.filter(shot => now.has(shot.shot_id)).map(shot => shot.shot_id)
    const newSurviving = current.filter(shot => original.has(shot.shot_id)).map(shot => shot.shot_id)
    const reordered = JSON.stringify(oldSurviving) !== JSON.stringify(newSurviving)
    const modified = current.filter(shot => original.has(shot.shot_id) && content(shot) !== content(original.get(shot.shot_id))).map(shot => shot.shot_id)
    const invalidKeyframes = current.filter(shot => {
      const before = original.get(shot.shot_id)
      if (!before) return true
      return JSON.stringify([...before.character_ids].sort()) !== JSON.stringify([...shot.character_ids].sort()) ||
        ['scene','framing','start_state'].some(key => before[key] !== shot[key])
    }).map(shot => shot.shot_id)
    const oldPairs = pairs(snapshot), newPairs = pairs(current)
    const changedPairs = [...new Set([...oldPairs,...newPairs])].filter(pair => oldPairs.has(pair) !== newPairs.has(pair))
    const changes = []
    if (added.length) changes.push('新增 ' + added.length + ' 镜')
    if (deleted.length) changes.push('删除 ' + deleted.length + ' 镜')
    if (modified.length) changes.push('修改 ' + modified.length + ' 镜')
    if (reordered) changes.push('调整镜头顺序')
    const total = current.reduce((sum, shot) => sum + (Number.isFinite(shot.duration_ms) ? shot.duration_ms : 0), 0)
    if (!changes.length) {
      impact.className = 'shot-impact'
      impact.textContent = '尚未改动。'+boardDurationLabel(current,total)
    } else {
      impact.className = 'shot-impact has-changes'
      impact.innerHTML = '<b>保存后：' + x(changes.join('、')) + '，' + x(boardDurationLabel(current,total)) + '</b><span>' +
        (invalidKeyframes.length ? x(invalidKeyframes.length + ' 个首帧需重新选择') : '已选首帧可保留') + '；' +
        ((added.length || modified.length) ? x((added.length + modified.length) + ' 个镜头需重新生成视频') : '已有视频可继续对照') + '；' +
        (changedPairs.length ? x(changedPairs.length + ' 个相邻接点需重查') : '相邻接点不变') +
        (deleted.length ? '。被删镜头的视频文件和历史版本仍保留。' : '。') + '</span>'
    }
    return current
  }
  const validate = current => {
    if (maxShotCount && current.reduce((n,s)=>n+groupCount(s),0) > maxShotCount) throw new Error('超过 Brief 的镜头数上限 ' + maxShotCount + ' 镜，请减少镜头或由运营调整上限。')
    for (const [index, shot] of current.entries()) {
      const number = '第 ' + (index + 1) + ' 个镜头'
      for (const [key, name] of arrangementFields) if (!shot[key]) throw new Error(number + '的“' + name + '”不能为空')
      if (!Number.isFinite(shot.duration_ms) || shot.duration_ms <= 0) throw new Error(number + '的时长必须大于 0')
      if (!shot.beat_ids.length) throw new Error(number + '至少选择一个剧本段落')
    }
    const lineIds = current.flatMap(shot => shot.dialogue.map(line => line.line_id))
    const duplicates = lineIds.filter((line, index) => lineIds.indexOf(line) !== index)
    if (duplicates.length) throw new Error('同一句对白只能放在一个镜头里：' + [...new Set(duplicates)].join('、'))
    const expected = new Set(script.beats.flatMap(beat => beat.dialogue.map(line => line.line_id)))
    const missing = [...expected].filter(line => !lineIds.includes(line))
    if (missing.length) throw new Error('还有剧本对白未安排到镜头：' + missing.join('、') + '。请检查“对应剧本段落”。')
  }
  form.addEventListener('input', updateImpact)
  form.addEventListener('change', updateImpact)
  form.addEventListener('click', async event => {
    const command = event.target.closest('[data-shot-command]')?.dataset.shotCommand
    if (!command) return
    event.preventDefault()
    if(command==='merge'||command==='split'){
      const card=event.target.closest('[data-shot-card]')
      const index=cards().indexOf(card), all=readAll()
      const shot=all[index], next=all[index+1]
      let n=all.length+1
      while(original.has('G'+n)||all.some(s=>s.shot_id==='G'+n))n++
      const rows=command==='merge'?[mergeVideoGroups(shot,next)]:
        splitVideoGroup(shot,Number(card.querySelector('[data-split-at]').value),'G'+n)
      if(!rows?.every(Boolean))return flash('当前切点或时长已变化，请核对时间线。',true)
      const board=project.artifacts[form.dataset.boardRef]
      card.insertAdjacentHTML('beforebegin',rows.map((s,i)=>shotArrangementCard(s,index+i,script,board)).join(''))
      if(command==='merge')card.nextElementSibling.remove()
      card.remove()
      updateImpact()
      return
    }
    if (command === 'add') {
      const newCard = template.content.firstElementChild.cloneNode(true)
      const largest = cards().reduce((max, card) => {
        const match = /^S(\d+)$/.exec(card.dataset.shotId)
        return match ? Math.max(max, Number(match[1])) : max
      }, 0)
      let number = largest + 1
      const used = new Set(cards().map(card => card.dataset.shotId))
      while (used.has('S' + String(number).padStart(2,'0'))) number++
      const id = 'S' + String(number).padStart(2,'0')
      newCard.dataset.shotId = id
      newCard.querySelector('[data-shot-id-label]').textContent = id
      for (const node of newCard.querySelectorAll('[data-field]')) {
        const key = node.dataset.field
        if (key === 'character_ids' || key === 'beat_ids') node.name = 'shot_' + id + '_' + key
        else node.name = 'shot_' + id + '_' + key
      }
      const assigned = new Set(cards().flatMap(card => [...card.querySelectorAll('[data-field="beat_ids"]:checked')].map(node => node.value)))
      const beat = script.beats.find(item => !assigned.has(item.beat_id)) ??
        [...script.beats].reverse().find(item => !item.dialogue?.length) ?? script.beats.at(-1)
      newCard.querySelector('[data-field="beat_ids"][value="' + CSS.escape(beat.beat_id) + '"]').checked = true
      field(newCard,'scene').value = beat.scene
      field(newCard,'scene_group_id').value = readAll().find(shot => shot.beat_ids.includes(beat.beat_id))?.scene_group_id ??
        stableSceneGroupId(sceneGroupName(beat.scene) || beat.beat_id)
      field(newCard,'start_state').value = '动作开始前：' + beat.action
      field(newCard,'action').value = beat.action
      field(newCard,'end_state').value = '本段动作完成，画面停在一个可接到下一镜的状态。'
      field(newCard,'continuity').value = '说明与上一镜结束画面、下一镜起始画面如何承接。'
      const speakers = new Set(beat.dialogue.filter(line=>!line.audio_source || line.audio_source==='live').map(line => line.speaker_id))
      // A mention in action text is not evidence that someone appears on screen.
      for (const characterId of speakers) {
        const node = newCard.querySelector('[data-field="character_ids"][value="' + CSS.escape(characterId) + '"]')
        if (node) node.checked = true
      }
      list.append(newCard)
      newCard.querySelector('details').open = true
      updateImpact()
      field(newCard,'purpose').focus()
      return
    }
    if (command === 'save') {
      const saveButton = event.target.closest('[data-shot-command="save"]')
      try {
        const current = updateImpact()
        validate(current)
        saveButton.disabled = true
        saveButton.setAttribute('aria-busy', 'true')
        const result = await write('storyboards/arrange', { board_ref:form.dataset.boardRef, shots:current })
        const changed = result.shot_structure_revision
        flash('已保存 ' + result.ref + '。新增 ' + changed.added.length + '、删除 ' + changed.deleted.length +
          '、修改 ' + changed.modified.length + ' 组；' + changed.keyframes_invalidated.length + ' 个原首帧已失效，确认新版分镜后继续。')
        clearFormDraft(form)
        render()
      } catch (error) {
        flash(error.message, true, error.field)
        if (saveButton.isConnected) {
          saveButton.disabled = false
          saveButton.removeAttribute('aria-busy')
        }
      }
      return
    }
    const card = event.target.closest('[data-shot-card]')
    if (command === 'delete') {
      if (!await confirmAction('删除这条镜头草稿？保存前不会影响已确认版本；已有视频文件仍会保留。')) return
      const adjacent = card.nextElementSibling || card.previousElementSibling
      card.remove()
      updateImpact()
      ;(adjacent?.querySelector('[data-shot-command]') || form.querySelector('[data-shot-command="add"]')).focus()
      return
    }
    if (command === 'up' && card.previousElementSibling) {
      list.insertBefore(card, card.previousElementSibling)
      updateImpact()
      card.querySelector('[data-shot-command="up"]').focus()
    }
    if (command === 'down' && card.nextElementSibling) {
      list.insertBefore(card.nextElementSibling, card)
      updateImpact()
      card.querySelector('[data-shot-command="down"]').focus()
    }
  })
  updateImpact()
}
function draftKey(form) { return [project?.id,session?.role,tab,language,form.id].join(':') }
function draftStorageKey(form) { return 'inreel-form:' + draftKey(form) }
function updateDraftIndicator() {
  document.querySelector('#unsaved-indicator')?.toggleAttribute('hidden', formDrafts.size === 0)
}
function clearFormDraft(form) {
  const key = draftKey(form)
  clearTimeout(draftSyncTimers.get(key))
  draftSyncTimers.delete(key)
  formDrafts.delete(key)
  delete serverDrafts[key]
  try { localStorage.removeItem('inreel-form:' + key) } catch {}
  updateDraftIndicator()
  if (project) void api(base() + '/drafts/' + encoded(key), 'DELETE').catch(() => {})
}
function rememberForm(form) {
  if (!project || view !== 'project' || !form?.id) return
  const key = draftKey(form)
  const values=[...form.elements].filter(el => el.name && el.type !== 'file' && el.type !== 'password').map(el => ({name:el.name,type:el.type,value:el.value,checked:el.checked}))
  const payload = JSON.stringify(values)
  formDrafts.set(key,values)
  try { localStorage.setItem('inreel-form:' + key,JSON.stringify({at:Date.now(),values})) } catch {}
  updateDraftIndicator()
  clearTimeout(draftSyncTimers.get(key))
  draftSyncTimers.set(key,setTimeout(async () => {
    try {
      const saved = await api(base() + '/drafts/' + encoded(key), 'POST', { data:{ values } })
      serverDrafts[key] = saved
      if (JSON.stringify(formDrafts.get(key)) === payload) {
        formDrafts.delete(key)
        try { localStorage.removeItem('inreel-form:' + key) } catch {}
        updateDraftIndicator()
      }
    } catch {}
  }, 700))
}
function restoreForms() {
  if (!project || view !== 'project') return
  for (const form of root.querySelectorAll('form[id]')) {
    const key = draftKey(form)
    let local = null
    try { local = JSON.parse(localStorage.getItem('inreel-form:' + key)||'null') } catch {}
    if (local && Date.now()-local.at >= 7*86400000) { local=null; try { localStorage.removeItem('inreel-form:' + key) } catch {} }
    const remote = serverDrafts[key]
    const record = local && (!remote || local.at > remote.at) ? local : remote
    let values = formDrafts.get(key) ?? record?.values
    if (local && (!record || local.at > record.at)) formDrafts.set(key,local.values)
    if (!values) continue
    if (form.id === 'character-cards') {
      const ids = values.filter(item=>item.name==='cast_id').map(item=>item.value)
      const grid = form.querySelector('[data-cast]')
      if (ids.length) grid.innerHTML = castFields(ids.map(character_id=>({character_id})))
      else {
        // Legacy drafts stored only indexed name/description/goal triples.
        const count = values.filter(item=>/^name[0-9]+$/.test(item.name)).length
        if (count) grid.innerHTML = castFields(Array.from({length:count},(_,i)=>cur('characters')?.data[i] ?? {character_id:'person_'+(i+1)}))
        for (const item of values) {
          const field = form.elements.namedItem(item.name)
          if (field && field.type === item.type) field.value = item.value
        }
        continue
      }
    }
    if(form.id==='brief-editor'){
      // Migrate unfinished drafts saved by the older multi-field intake.
      const previous=key=>values.find(item=>item.name===key)?.value
      if(previous('brief_input_mode')==='idea')values=values.filter(item=>item.name!=='source')
      if(previous('brief_input_mode')==='script')values=values.filter(item=>item.name!=='raw')
      for(const [name,title] of [['must_keep','必须保留的原作事实'],['ending_constraint','剧透边界']]){
        if(previous(name)&&!form.elements.namedItem(name))form.querySelector('.brief-extra').insertAdjacentHTML('beforeend',label(title,area(name,previous(name))))
      }
    }
    const elements=[...form.elements].filter(el => el.name && el.type !== 'file' && el.type !== 'password')
    values.forEach((item,i) => {
      const el=form.id==='brief-editor'?elements.find(e=>e.name===item.name&&(e.type!=='checkbox'||e.value===item.value)):elements[i]; if (!el || el.name !== item.name || el.type !== item.type) return
      if (el.type === 'checkbox' || el.type === 'radio') el.checked=item.checked
      else if (el.tagName !== 'SELECT' || [...el.options].some(opt => opt.value === item.value)) el.value=item.value
    })
    for (const picker of form.querySelectorAll('.asset-picker')) updateImagePickerPreview(picker,picker.querySelector('select')?.value)
  }
  updateBriefInputMode()
  updateDraftIndicator()
}
function updateBriefInputMode() {
  const form=document.querySelector('#brief-editor')
  if(!form)return
  const preview=form.querySelector('[data-brief-script-preview]')
  const script=project.assets[form.elements.source.value]?.text
  preview.textContent=script??''
  preview.parentElement.hidden=!script
  form.querySelector('.brief-langs b').textContent=new FormData(form).getAll('language').map(code=>langs[code]).join('、')||'请选择'
  const extra=[...form.querySelectorAll('.brief-extra [name]')].some(el=>el.value.trim()&&el.value!=='AUTO')
  form.querySelector('[data-brief-extras]').textContent=extra?' · 已设置':''
}
async function attachBriefScript(input){
  const form=input.form, id=project.id
  if(!input.files.length)return
  const note=form.querySelector('[data-upload-note]')
  const buttons=form.querySelectorAll('button')
  buttons.forEach(el=>el.disabled=true)
  note.textContent='正在读取剧本…'
  try{
    const asset=await fileUpload(input,'document','script')
    if(project.id!==id||!form.isConnected)return
    const select=form.elements.source
    select.add(new Option(asset.filename||input.files[0].name,asset.ref))
    select.value=asset.ref
    select.hidden=false
    note.textContent='剧本已读取，可在上方补充想法'
    updateBriefInputMode()
    rememberForm(form)
  }catch(error){note.textContent=error.message}
  finally{input.value='';buttons.forEach(el=>el.disabled=false)}
}
const inboxSignature = list => JSON.stringify((list ?? []).map(item => [item.id,item.read_at,item.closed_at]))
const projectListSignature = list => JSON.stringify((list ?? []).map(item => [item.id,item.updated,item.task_state?.stage,item.task_state?.action,item.task_state?.my_turn]))
function editorActive() {
  return formDrafts.size > 0 || Boolean(document.activeElement?.closest?.('form input, form textarea, form select'))
}
async function pollLiveState() {
  if (!session || liveRefreshBusy || document.visibilityState === 'hidden') return
  liveRefreshBusy = true
  try {
    if (view === 'project' && project) {
      const [nextProject, nextInbox, nextUsage] = await Promise.all([
        api(base()), api('/api/notifications'), tab === 'jobs' ? api('/api/usage') : Promise.resolve(null),
      ])
      if(view!=='project'||nextProject.id!==project?.id||nextProject.version<project.version)return
      const changed = nextProject.version !== project.version || inboxSignature(nextInbox) !== inboxSignature(inbox) ||
        (nextUsage && JSON.stringify({ ...nextUsage, generated_at:null }) !== JSON.stringify({ ...usageOverview, generated_at:null }))
      project = nextProject
      inbox = nextInbox
      watchPendingProjectJobs()
      updateCharacterReferences()
      if (nextUsage) usageOverview = nextUsage
      if (changed) {
        liveUpdatePending = true
        if (!editorActive() && !activeInvocations.size) { liveUpdatePending = false; render() }
      }
    } else if (view === 'projects' || view === 'inbox') {
      const [nextProjects, nextInbox] = await Promise.all([api('/api/projects'), api('/api/notifications')])
      const changed = projectListSignature(nextProjects) !== projectListSignature(projects) || inboxSignature(nextInbox) !== inboxSignature(inbox)
      projects = nextProjects
      inbox = nextInbox
      if (changed) {
        liveUpdatePending = true
        if (!editorActive() && !activeInvocations.size) { liveUpdatePending = false; render() }
      }
    }
  } catch {}
  finally { liveRefreshBusy = false }
}
function startLiveRefresh() {
  clearInterval(liveRefreshTimer)
  liveRefreshTimer = setInterval(pollLiveState, 5000)
  window.addEventListener('online',pollLiveState)
}
function render() {
  const disclosureKey = node => node.parentElement.dataset.disclosure || node.textContent
  const expanded = new Set([...root.querySelectorAll('details[open] > summary')].map(disclosureKey))
  for (const player of root.querySelectorAll('#shot-inspector video')) player.pause()
  actions.clear()
  if (!session) { root.innerHTML = loginPage(); return }
  const pending = inbox.filter(n => !n.read_at).length
  root.innerHTML = button('跳到主要内容', () => { document.getElementById('main-content')?.focus(); return false }, 'skip-content') +
    '<header class="site-header">' + brand() + '<div class="account"><span class="account-avatar" aria-hidden="true">' + x((session.name ?? labels[session.role])?.slice(-1) ?? '·') + '</span><span>' + x(session.name ?? labels[session.role]) + '</span>' +
    button('退出',async () => { await api('/api/logout','POST',{}); session=null; view='projects'; project=null; formDrafts.clear(); serverDrafts={}; liveUpdatePending=false; for (const timer of draftSyncTimers.values()) clearTimeout(timer); draftSyncTimers.clear() },'small ghost') +
    '</div></header><div class="shell"><aside class="sidebar"><nav aria-label="主导航">' +
    button('项目列表',async () => { await refreshLists(); view='projects'; window.history.replaceState({},'','/') },'side-link side-projects '+(view === 'projects' ? 'active' : 'ghost')) +
    button('站内通知' + (pending ? ' · ' + pending : ''), async () => { await refreshLists(); view='inbox' },'side-link side-inbox '+(view === 'inbox' ? 'active' : 'ghost')) +
    (project && view === 'project' ? button('任务与用量',() => switchTab('jobs'),'side-link side-jobs '+(tab === 'jobs' ? 'active' : 'ghost')) : '') +
    (project && view === 'project' ? button('模型配置',() => switchTab('models'),'side-link side-config '+(tab === 'models' ? 'active' : 'ghost')) : '') +
    (project && view === 'project' ? button('Agent 与 Skill',async() => {await readSkillList();switchTab('skills')},'side-link side-config '+(tab === 'skills' ? 'active' : 'ghost')) : '') +
    (project && view === 'project' ? button('团队与权限',() => switchTab('team'),'side-link side-team '+(tab === 'team' ? 'active' : 'ghost')) : '') +
    '</nav>' + (project && view === 'project' ? '<div class="side-current"><span class="eyebrow">当前项目</span><span class="side-project-title">' + x(project.title) + '</span></div>' : '') +
    '</aside><main id="main-content" tabindex="-1">' + (view === 'project' && project ? projectPage() : view === 'inbox' ? inboxPage() : projectsPage()) + '</main></div>'
  for (const summary of root.querySelectorAll('details > summary')) {
    if (expanded.has(disclosureKey(summary))) summary.parentElement.open = true
  }
  restoreForms()
  for (const form of root.querySelectorAll('[data-keyframe-prompt]')) updateKeyframeEditor(form,true)
  for (const form of root.querySelectorAll('form[id^="asset-person-"]')) {
    updateImagePickerPreview(form.querySelector('.asset-picker'),form.elements.asset.value)
  }
  for (const form of root.querySelectorAll('form[id^="video-options-"]')) updateVideoSettings(form)
  for (const form of root.querySelectorAll('[data-video-prompt]')) updateVideoReview(form)
  updateGenerationClocks()
  mountShotArrangement()
  mountVisualData()
  mountWaveforms()
}
async function invoke(target) {
  if (!target || target.disabled) return
  const fn = actions.get(target.dataset.action)
  if (!fn) return
  const invocation = ++invocationSerial
  activeInvocations.add(invocation)
  target.disabled = true
  target.setAttribute('aria-busy','true')
  const formKey = target.closest('form') ? draftKey(target.closest('form')) : null
  const countBefore = writeCount
  try { if (await fn(target) !== false) { if (formKey && writeCount !== countBefore && /保存|提交|绑定|选用|采用|退回|上传并/.test(target.textContent)) clearFormDraft(target.closest('form')); render() } }
  catch (error) { flash(error.message,true,error.field) }
  finally {
    activeInvocations.delete(invocation)
    target.disabled = false
    target.removeAttribute('aria-busy')
    if (!activeInvocations.size && liveUpdatePending && !editorActive()) {
      liveUpdatePending = false
      render()
    }
  }
}
root.addEventListener('input',event => {
  event.target.removeAttribute?.('aria-invalid')
  rememberForm(event.target.closest('form'))
  if (event.target.matches('.timeline-controls input[type="range"]')) updateSubtitleRange(event.target)
  if (event.target.name === 'prompt') updateKeyframeEditor(event.target.closest('form'))
  if (event.target.name === 'prompt' && event.target.closest('[data-video-prompt]')) updateVideoReview(event.target.closest('form'))
})
root.addEventListener('change',event => {
  if (event.target.matches('[data-keyframe-add]') && event.target.value) {
    const form = event.target.closest('form')
    const { refs } = keyframeReferenceSelection(form)
    if (refs.length >= 12) flash('最多添加 12 张参考图，实际可用数量以模型审核为准。',true)
    else form.elements.keyframe_references.value = JSON.stringify([...new Set([...refs,event.target.value])])
    event.target.value = ''
    rememberForm(form)
    updateKeyframeEditor(form,true)
  }
  if (event.target.form?.id === 'brief-editor') {
    if(event.target.name==='document'){void attachBriefScript(event.target);return}
    const duration = event.target.form.elements.duration
    if (event.target.name === 'duration') duration.dataset.custom = '1'
    if (event.target.name === 'goal' && !duration.dataset.custom && !project.brief.target_duration_ms && !cur('brief_draft') && !cur('brief'))
      duration.value = event.target.value === 'series_promotion' ? '90' : '36'
  }
  if(event.target.form?.id==='brief-editor')updateBriefInputMode()
  rememberForm(event.target.closest('form'))
  if (['video_mode','reference_image'].includes(event.target.name)) updateVideoSettings(event.target.closest('form'))
  if (event.target.tagName === 'SELECT') updateImagePickerPreview(event.target.closest('.asset-picker'),event.target.value)
})
root.addEventListener('click',event => {
  const remove = event.target.closest('[data-keyframe-remove]')
  if (remove) {
    const form = remove.closest('form')
    const { refs } = keyframeReferenceSelection(form)
    form.elements.keyframe_references.value = JSON.stringify(refs.filter(ref=>ref!==remove.dataset.keyframeRemove))
    rememberForm(form)
    updateKeyframeEditor(form,true)
    form.querySelector('[data-keyframe-add]').focus()
    return
  }
  invoke(event.target.closest('button[data-action]'))
})
root.addEventListener('submit',event => { event.preventDefault(); invoke(event.target.querySelector('button[data-action]')) })
root.addEventListener('focusout',() => setTimeout(() => {
  if (liveUpdatePending && !activeInvocations.size && !editorActive()) { liveUpdatePending = false; render() }
},0))
root.addEventListener('keydown',event => {
  if (!['ArrowLeft','ArrowRight'].includes(event.key)) return
  const current = event.target.closest('[role="tab"]')
  if (!current) return
  const group = current.closest('[role="tablist"]')
  if (!group) return
  const items = [...group.querySelectorAll('[role="tab"]')]
  const index = items.indexOf(current)
  if (index < 0) return
  event.preventDefault()
  const next = items[(index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length]
  next.click()
  const groupLabel = group.getAttribute('aria-label')
  requestAnimationFrame(() => {
    root.querySelector('[role="tablist"][aria-label="'+CSS.escape(groupLabel)+'"] [aria-selected="true"]')?.focus()
  })
})
window.addEventListener('beforeunload', event => {
  if (!formDrafts.size) return
  event.preventDefault()
  event.returnValue = ''
})
desktopWorkspace.addEventListener('change', () => {
  if (view !== 'project') return
  if (activeInvocations.size || editorActive()) liveUpdatePending = true
  else render()
})
window.addEventListener('hashchange', async () => {
  if (!session) return
  const route = location.hash.slice(1).split('/')
  if (route[0] === 'project' && projects.some(item => item.id === route[1])) {
    await enter(route[1], allTabs.includes(route[2]) ? route[2] : 'brief')
    render()
  } else if (!location.hash) {
    view = 'projects'
    project = null
    render()
  }
})
const loginOptions = api('/api/login-options').catch(() => ({}))
try {
  session = await api('/api/me')
  await refreshLists()
  const route = location.hash.slice(1).split('/')
  if (route[0] === 'project' && projects.some(p => p.id === route[1])) await enter(route[1],allTabs.includes(route[2]) ? route[2] : 'brief')
} catch { session = null }
const optionsForLogin = await loginOptions
rememberLoginAvailable = optionsForLogin.remember === true
demoAccounts = Object.keys(demoHints).filter(user => optionsForLogin.demo_accounts?.includes(user))
render()
startLiveRefresh()
document.addEventListener('visibilitychange',() => { if (document.visibilityState === 'visible') void pollLiveState() })

// Pure rendering above is also used in the offline view harness.
import {groupParts,mergeVideoGroups,splitVideoGroup,cueOwners} from './video-groups.js'
