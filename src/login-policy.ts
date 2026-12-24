import { check } from './common.ts'
import { realEnabled } from './model-router.ts'

export const demoPasswords: Record<string,string> = {
  op_lin:'lin-demo', dir_zhou:'zhou-demo', owner_chen:'chen-demo'
}
const variables = { op_lin:'WORKBENCH_PASSWORD_OP', dir_zhou:'WORKBENCH_PASSWORD_DIRECTOR', owner_chen:'WORKBENCH_PASSWORD_OWNER' }
const reserved = new Set([...Object.keys(variables),'reviewer_wu','guest','inspector'])
export const reservedAccount = (name:string) => reserved.has(name)

export function loginPolicy(overrides?: Record<string,string>) {
  const remote = realEnabled()
  const passwords: Record<string,string> = Object.create(null)
  const hints: string[] = []
  const publicValues = Object.values(demoPasswords)
  for (const [user,key] of Object.entries(variables)) {
    const value = overrides ? overrides[user] : process.env[key] ?? (remote ? undefined : demoPasswords[user])
    if (value === undefined) continue
    check(value.trim() && (!remote || (value.trim().length >= 12 && !publicValues.includes(value.trim()))),
      key+' 不可为空，真实模式要求至少 12 位且不能使用演示密码。','account')
    passwords[user] = value
    if (!remote && value === demoPasswords[user]) hints.push(user)
  }
  if (remote) {
    const configured = Object.values(passwords)
    check(!configured.length || (configured.length === 3 && new Set(configured).size === 3),
      '恢复内置成员需同时设置三组不同的非演示密码，每组至少 12 位。', 'account')
  }
  // Guest is used only by the injected, local acceptance fixture.
  if (!remote && overrides?.guest) passwords.guest = overrides.guest
  if (process.env.WORKBENCH_INSPECTION_MODE === '1') {
    const inspection = overrides ? overrides.inspector : process.env.WORKBENCH_INSPECTION_PASSWORD
    check(inspection?.trim() && !publicValues.includes(inspection.trim()), '请设置独立的专用登录密码。','account')
    passwords.inspector = inspection
  }
  return {passwords,hints,remote}
}
