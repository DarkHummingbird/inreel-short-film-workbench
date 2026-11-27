type Rect = { x: number, y: number, w: number, h: number }

const serviceObjectKinds = new Set(['counter', 'table'])
const insideRoom = (rect: Rect, width = 10, height = 8) =>
  Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.w) && Number.isFinite(rect.h) &&
  rect.w > 0 && rect.h > 0 &&
  rect.x - rect.w / 2 >= 0 && rect.x + rect.w / 2 <= width &&
  rect.y - rect.h / 2 >= 0 && rect.y + rect.h / 2 <= height

function overlaps(a: Rect, b: Rect, epsilon = 1e-6) {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w - epsilon &&
    Math.abs(a.y - b.y) * 2 < a.h + b.h - epsilon
}

export function layoutClearanceProblems(layout: any) {
  const problems: string[] = []
  const objects = Array.isArray(layout?.objects) ? layout.objects : []
  const zones = Array.isArray(layout?.clearance_zones) ? layout.clearance_zones : []
  const objectIds = new Set(objects.map((object: any) => object?.object_id).filter(Boolean))
  if (objectIds.size !== objects.length) problems.push('固定物 object_id 缺失或重复')
  if (!zones.length) problems.push('技术布局缺少 clearance_zones，无法保证服务区和通行区')
  for (const object of objects) {
    if (!serviceObjectKinds.has(object?.kind)) continue
    const served = zones.some((zone: any) => zone?.kind === 'service_area' && zone?.attached_object_id === object.object_id)
    if (!served) problems.push(`固定物 ${object?.name ?? object?.object_id ?? '未命名'} 没有对应的 service_area 净空区`)
  }
  for (const [index, zone] of zones.entries()) {
    if (!insideRoom(zone)) problems.push(`净空区 ${zone?.name ?? index + 1} 超出房间边界`)
    if (zone?.kind === 'service_area' && !zone?.attached_object_id) problems.push(`服务区 ${zone?.name ?? index + 1} 未关联固定物`)
    if (zone?.attached_object_id && !objectIds.has(zone.attached_object_id)) problems.push(`净空区 ${zone?.name ?? index + 1} 关联了不存在的固定物`)
    if (objects.some((object: any) => !['door', 'window'].includes(object?.kind) && overlaps(zone, object))) problems.push(`净空区 ${zone?.name ?? index + 1} 与固定物实体重叠`)
  }
  return problems
}

export function clearancePromptConstraint(layout: any) {
  const zones = Array.isArray(layout?.clearance_zones) ? layout.clearance_zones : []
  if (!zones.length) return ''
  const objects = new Map<string, string>((layout.objects ?? []).map((object: any) => [object.object_id, object.name]))
  const lines = zones.map((zone: any) => {
    const owner = zone.attached_object_id ? objects.get(zone.attached_object_id) : null
    const role = zone.kind === 'service_area' ? '服务站立区' : '通行区'
    return `- ${role}“${zone.name}”：x=${zone.x}、y=${zone.y}、宽=${zone.w}、深=${zone.h}` +
      (owner ? `，服务于“${owner}”` : '') +
      `。${zone.requirement} 该区域必须是连续、可见、可站人的真实地面，不得被家具、柜体、纸箱、暗角、阴影、地面纹理或画外延伸填满。`
  })
  return '\n空间负空间硬约束（来自已确认技术布局，必须保留；不要把区域名称或坐标画成文字）：\n' + lines.join('\n')
}
