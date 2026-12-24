import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const strict = process.argv.includes('--full')
let failures = 0
function report(ok, label, required = true) {
  console.log((ok ? '通过' : required || strict ? '失败' : '可选')+'  '+label)
  if (!ok && (required || strict)) failures++
}
function run(command,...args) {
  const p = spawnSync(command,args,{encoding:'utf8',timeout:15000})
  return p.status === 0 ? p.stdout + p.stderr : null
}
const supported = Number(process.versions.node.split('.')[0]) >= 24
report(supported,'Node.js '+process.version+'，建议使用 24.x')
if (!supported) process.exit(1)
try { await import('node:sqlite'); report(true,'Node 内置 SQLite') }
catch { report(false,'请安装带 SQLite 的 Node.js 24') }
try { await import('ajv'); report(true,'Node 项目依赖') }
catch { report(false,'缺少 ajv，请在项目根目录运行 npm ci') }
const files = ['src/server.ts','public/index.html','public/style.css','public/studio-atmosphere.webp',
  'public/app.js','public/video-groups.js','contracts/fixtures/last-train.json']
const missing = files.filter(f=>!existsSync(f))
report(!missing.length,missing.length?'缺少 '+missing.join('、'):'网页、入口和示例素材')
try {
  const {startupConfig} = await import('../src/startup-config.ts')
  const {loginPolicy} = await import('../src/login-policy.ts')
  const {mode,models,limits,job} = startupConfig()
  loginPolicy()
  const port = Number(process.env.PORT ?? 3180)
  report(Number.isInteger(port) && port>0 && port<=65535,'PORT 应为 1 至 65535 的整数')
  report(true,mode+'，外部文字模型 '+models+' 个，CNY 限额 · 项目 '+(limits.project??'未设')+'，操作 '+(limits.operation??'未设')+'，文字任务 '+(job||'关闭'))
  if (mode==='remote') console.log('真实模式可能计费。本检查不连接供应商，不验证密钥、模型权限或实际价格。')
} catch (error) { report(false,'配置错误 · '+error.message) }
try {
  const {releaseId} = await import('../src/agent-ops.ts')
  const {skillCatalog} = await import('../src/skill-catalog.ts')
  const count = Object.keys(skillCatalog()).length
  report(count===10,'Agent 与 Skill '+count+' 个，运行版本 '+releaseId().slice(0,12))
} catch { report(false,'无法读取 Agent 契约或 Skill，请检查项目文件和 npm ci 结果') }
report(process.platform==='darwin','完整媒体流程需要 macOS',false)
for (const [cmd,flag] of [['swiftc','-version'],['ffprobe','-version'],['textutil','-help']])
  report(run(cmd,flag)!==null,cmd+' 命令可用性',false)
report(existsSync('scripts/frame.swift'),'Swift 渲染脚本',false)
const encoders=run('ffmpeg','-hide_banner','-encoders') || ''
report(/\blibx264\b/.test(encoders) && /\baac\b/.test(encoders),'FFmpeg 的 libx264 与 AAC 编码器',false)
const {localVoices,voiceWarnings} = await import('../src/local-voices.ts')
report(Object.values(localVoices()).every(Boolean),'中文、英文、泰文模拟配音',false)
for (const warning of voiceWarnings()) console.log('提示  '+warning)
const python='.venv-scene/bin/python'
report(existsSync('contracts/skill-sources/scene-view-planner/scripts/floorplan.py') &&
  run(python,'-B','-c','import sys,matplotlib,numpy,PIL; assert sys.version_info >= (3,9)')!==null,
  '俯视布局需要 .venv-scene、Python 3.9+、Matplotlib、NumPy、Pillow',false)
if (failures) process.exitCode=1
