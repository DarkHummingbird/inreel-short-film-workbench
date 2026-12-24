import {reviewMethods} from './review-policy.ts'
import {contracts} from './contracts.ts'
import {productionSkill} from './production-skills.ts'
import {firstViewPrompt} from './promo-audience.ts'
import {arbitrationPrompt} from './review-arbitration.ts'

const roles={
  producer:'制片',creative:'创意策划',writer:'编剧',director:'导演',storyboard:'分镜师',
  art:'美术',vfx:'视效',text_review:'文字审核',text_revision:'对话修改',post:'后期',
}
const tasks={
  reference:'人物定妆',prop_plan:'道具规划',prop_reference:'道具设计',keyframe:'视频首帧',
  visual_board:'视觉分镜',location_reference:'场景主视角',location_view:'场景补充视角',
  layout_plan:'空间规划',blocking_plan:'空间调度',repaint:'局部重绘',
}
export function skillCatalog(){
  return Object.entries(roles).map(([agent,name])=>{
    const methods:any[]=[]
    function add(task:string,title:string,promo=false,happy=false){
      const skill=productionSkill(agent,task,promo?'series_promotion':'original_validation',undefined,happy?'happywan':'wan2.7-i2v')
      if(skill)methods.push({...skill,title,task,instruction:skill.instruction.split('## 审核裁决')[0]})
    }
    if(agent==='art'){
      for(const [task,title] of Object.entries(tasks))add(task,title)
      const render=productionSkill('layout_render')
      methods.push({...render,title:'本地俯视图',task:'layout_render',instruction:render!.adaptation})
    }else if(agent==='vfx'){
      add('video','通用视频')
      add('video','HappyWan 视频',false,true)
    }else if(agent==='storyboard'){
      add(agent,'通用分镜')
      add(agent,'宣推分镜',true)
      add(agent,'原创 · HappyWan 多镜头',false,true)
      add(agent,'宣推 · HappyWan 多镜头',true,true)
    }else add(agent,agent==='text_review'?'自动审核与单独审核':'宣推任务',true)
    if(agent==='text_review')methods.push(...reviewMethods.map(m=>({...m,task:m.key})))
    return {agent,name,methods,system:contracts[agent].prompt.split('## 审核裁决')[0],
      ...(agent==='director'?{firstView:firstViewPrompt,arbitration:arbitrationPrompt()}:{})}
  })
}
