import type {Project} from './store.ts'
import {wardrobeDescriptions} from './episodes.ts'
import {layoutClearanceProblems} from './scene-layout.ts'

import {propBindings} from './prop-bindings.ts'
export {propReferenceId} from './prop-bindings.ts'
export function layoutIsCalibrated(p: Project, asset: any, primaryRef: string | null | undefined) {
  if (asset?.reference_kind !== 'layout' || !primaryRef) return false
  if (asset.source_location && asset.source_location !== primaryRef) return false
  if (asset.calibration_mode === 'manual') return false
  const plan = asset.layout_plan_job_id ? p.jobs[asset.layout_plan_job_id] : null
  const layout = plan?.result?.data?.layout ?? plan?.result?.response?.result?.layout
  return plan?.state === 'succeeded' &&
    plan.vision_calibrated === true &&
    plan.plan.input?.layout_context?.primary_view?.asset_ref === primaryRef &&
    !plan.result?.response?.issues?.some((issue: any) => issue.code === 'camera_target_conflict') &&
    Array.isArray(layout?.clearance_zones) && layout.clearance_zones.length > 0 && layoutClearanceProblems(layout).length === 0
}

export function shotAssets(p: Project, board: any, shot: any, opening=false) {
  const bindings = board.data.production?.[shot.shot_id] ?? {}
  const { location, prop, layout } = bindings
  const wardrobe = wardrobeDescriptions(p, bindings)
  const {props,visible}=propBindings(p,bindings,opening)
  const legacySingleProp = prop && props.length === 1 && props[0]===prop
  const calibratedLayout = layoutIsCalibrated(p, p.assets?.[layout], location) ? layout : null
  return { ...(visible.length?{prop_views:visible}:{}), references: { ...(location ? { location } : {}), ...(legacySingleProp ? { prop } : {}) },
    ...(props.length ? { props } : {}), ...(calibratedLayout ? { layout: {ref:calibratedLayout,geometry:p.assets[calibratedLayout]?.layout_spec} } : {}), ...(wardrobe.length ? { wardrobe } : {}) }
}
// Preserve the order used for model image numbering, independent of cast order.
export function characterReferences(board: any, visible?: string[]) {
  return Object.entries(board?.data.references ?? {})
    .filter(([id]) => !visible || visible.includes(id))
    .map(([character_id, asset_ref]) => ({character_id, asset_ref}))
}
