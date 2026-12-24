import {execFileSync} from 'node:child_process'

const locales = {Tingting:'zh_CN', Samantha:'en_US', Alex:'en_US', Kanya:'th_TH'}
export type PreferredVoice = keyof typeof locales
export function voiceChoices(list:string) {
  const voices = list.split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*(.+?)\s+([a-z]{2}[_-][A-Z]{2})\s*(?:#|$)/)
    return match ? [{name:match[1].replace(/\s+\(.+\)$/,''),locale:match[2].replace('-','_')}] : []
  })
  const choices = {} as Record<PreferredVoice,string|undefined>
  for (const name of Object.keys(locales) as PreferredVoice[]) {
    const locale = locales[name]
    const local = voices.filter(v => v.locale === locale)
    // Keep Mandarin Chinese distinct from Cantonese and other regional voices.
    choices[name] = local.find(v => v.name === name)?.name ??
      local.find(v => v.name === 'Samantha')?.name ?? local[0]?.name ??
      (locale === 'en_US' ? voices.find(v => v.locale.startsWith('en_'))?.name : undefined)
  }
  return choices
}

let installed:ReturnType<typeof voiceChoices>|undefined
export function localVoices() {
  if (!installed) {
    try {
      installed = voiceChoices(execFileSync('say',['-v','?'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}))
    } catch { return voiceChoices('') }
  }
  return installed
}

export function voiceWarnings() {
  const available = localVoices()
  return (Object.keys(locales) as PreferredVoice[]).filter(name => available[name] !== name)
    .map(name => available[name] ? name+' 缺失，模拟配音改用 '+available[name] :
      name+' 无可用替代，请安装 '+locales[name]+' 系统音色后重启，或上传配音。')
}
