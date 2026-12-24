import {check} from './common.ts'

// Validate trusted templates before project material is interpolated. A story
// containing literal braces must remain legal user input.
export function checkFragment(text:unknown,label:string){
  check(typeof text==='string'&&!!text.trim()&&!/\{\{\s*[\w.-]+\s*\}\}|\$\{[^}\n]+\}/u.test(text),
    label+' 规则缺失或含未展开的占位符','rules',422,'rule_incomplete')
  return text as string
}
export function beforeSection(source:string,end:string){
  const parts=source.split(/\r?\n/),index=parts.indexOf(end)
  check(index>0&&parts.lastIndexOf(end)===index,'缺少或重复规则标题 '+end,'rules',422,'rule_incomplete')
  return checkFragment(parts.slice(0,index).join('\n').trim(),end)
}
export function sectionText(source:string,start:string,end?:string){
  const lines=source.split(/\r?\n/)
  const index=(title:string)=>{
    const i=lines.indexOf(title)
    check(i>=0&&lines.lastIndexOf(title)===i,'缺少或重复规则标题 '+title,'rules',422,'rule_incomplete')
    return i
  }
  return checkFragment(lines.slice(index(start)+1,end?index(end):undefined).join('\n').trim(),start)
}
