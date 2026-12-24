import {readLimits} from './operation-ledger.ts'
import {externalModels,modelPrices,realEnabled} from './model-router.ts'
import {outputLimit} from './text-budget.ts'
import {check} from './common.ts'

function keys(name:string) {
  const error = name+' 需要 JSON 对象，请检查配置文件。'
  let parsed
  try { parsed = JSON.parse(process.env[name] ?? '{}') } catch { throw new Error(error) }
  check(parsed && typeof parsed === 'object' && !Array.isArray(parsed),error)
  return Object.keys(parsed)
}

// Check configured values before recovering queued work. Never print credentials.
export function startupConfig() {
  const remote = realEnabled()
  const limits = readLimits()
  const job = process.env.INREEL_TEXT_JOB_MAX_CNY ?? '0'
  check(job.trim() && Number.isFinite(Number(job)) && Number(job)>=0,'INREEL_TEXT_JOB_MAX_CNY 必须是非负数')
  const models = externalModels()
  modelPrices(keys('INREEL_TEXT_PRICES'),'',{})
  for (const model of keys('INREEL_TEXT_OUTPUT_LIMITS')) outputLimit(model)
  for (const name of ['INREEL_PROJECT_CONCURRENCY','INREEL_PROVIDER_CONCURRENCY']) {
    const raw = process.env[name]
    check(raw === undefined || (Number.isSafeInteger(Number(raw)) && Number(raw)>0), name+' 必须是正整数')
  }
  return {mode:remote?'remote':'mock',models:Object.keys(models).length,limits,job:Number(job)}
}
