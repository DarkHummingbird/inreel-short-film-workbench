// One layout contract for the author and the final image request. Missing means legacy.
export function portraitLayout(layout?:string) {
  const views=layout==='four'
    ? '横版 16:9 单角色四视图。左侧约四成为正面胸像，完整保留头顶、发际线、下颌与领口。其余三栏从左到右依次为正面全身、鼻尖朝画面右方的严格侧面全身、完全背对镜头的全身背面。侧面展示鼻尖、下颌、后脑和衣装侧缝。三个全身视图从头顶到鞋底完整等高，鞋底对齐，轮廓互不遮挡。'
    : '横版 16:9 单角色三栏定妆板。左栏从颈部到鞋底展示正面身体，不露头脸。中栏是唯一正脸头部特写，保留发际线、耳朵和下巴。右栏从头顶到鞋底展示完整背面。'
  return views+'同一人同一套造型，平视无广角拉伸，纯色中性背景、均匀柔光。正脸端正直视，正面肩髋脚尖朝前，双脚均匀承重，双手自然垂下不插兜；背面不回头。保持发长、肩宽、腰胯、腿长和鞋型一致，遵循角色体型。无额外人物、文字、道具或水印。'
}

// “胸像 + 其余三栏全身” describes a valid four-view sheet.
export function portraitLayoutConflict(layout:string|undefined, text:string) {
  if (layout!=='four') return /四视图|四栏定妆/.test(text)
  return /只有中栏|中栏仅展示|左栏从颈部|左栏不露脸/.test(text) ||
    (!/四视图|四栏|胸像/.test(text) && /三栏|三视图/.test(text))
}
