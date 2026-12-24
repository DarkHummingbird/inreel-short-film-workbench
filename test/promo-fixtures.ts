import {dimensions} from '../src/promo-audience.ts'
export const firstViewing={opening:'争夺车票',interpretation:'都不愿离开',turn:'车票在手',next_question:'谁上车？',risks:[]}
export function ratings(id:string,revise=false){
  return {quality:Object.fromEntries(Object.keys(dimensions).map(k=>[k,{id,decision:revise&&k==='opening'?'revise':'keep',reason:'车票可辨'}])),risk_responses:[]}
}
