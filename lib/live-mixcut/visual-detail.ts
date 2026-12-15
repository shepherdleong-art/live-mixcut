/** 只用能说明画面拍到什么的记录。卖点文案和材质等级不算画面证据。 */
const detailSubjects = [
  { cue: /(?:摸|抚).{0,5}(?:皮面|皮革|皮质|细腻|亲肤)|皮面.{0,5}(?:摸|抚)/,
    visible: /皮面|皮质|皮革|真皮|牛皮|皮沙发/, label: '手触皮面' },
  { cue: /(?:按压|揉捏|按下去).{0,6}(?:皮面|皮革|皮质)|皮面.{0,6}(?:按压|揉捏|按下去)/,
    visible: /皮面|皮质|皮革|真皮|牛皮|皮沙发/, label: '按压皮面' },
  { cue: /皮纹|(?:皮面|皮革|牛皮).{0,6}(?:纹理|毛孔|颗粒|纹路)/,
    visible: /皮面|皮纹|皮质|皮革|真皮|牛皮|羊皮|荔枝纹/, label: '皮面纹理' },
  { cue: /皮面.{0,4}(?:粗糙|糙|发硬|柔软|触感|手感)/,
    visible: /皮面|皮质|皮革|真皮|牛皮|皮沙发/, label: '皮面手感' },
  { cue: /皮面|头层(?:牛|羊)?皮|(?:牛皮|真皮|皮革)(?:的)?(?:面料|纹理|质感)|什么皮/,
    visible: /皮面|皮纹|皮质|皮革|真皮|牛皮|羊皮|皮沙发|荔枝纹/, label: '皮面' },
  { cue: /木纹|木质纹理/, visible: /木纹|木材|实木|木质/, label: '木纹' },
  { cue: /走线|缝线|针脚/, visible: /走线|缝线|针脚|车线|缝合/, label: '缝线' },
  { cue: /面料|布料|织纹/, visible: /面料|布料|织纹|布艺|织物|绒面|皮质|皮革|皮面/, label: '面料' },
] as const;

export function visualDetailOf(text: string) {
  return detailSubjects.find(subject => subject.cue.test(text));
}

/** 手直接接触皮面，排除借道具演示回弹、拆靠包等无关动作。 */
export function showsSurfaceContact(evidence: string): boolean {
  return /皮面|皮质|皮革|真皮|牛皮|皮沙发/.test(evidence)
    && /手|指/.test(evidence) && /抚摸|抚过|划过|按压|揉捏|轻抚/.test(evidence)
    && !/玻璃球|水晶球|掀起|拆卸|搬运|全景|远景|站在.{0,8}沙发|未见|没有按压/.test(evidence);
}

export function showsVisualDetail(detail: NonNullable<ReturnType<typeof visualDetailOf>>, evidence: string): boolean {
  if (!detail.visible.test(evidence)) return false;
  if (/(?:看不清|看不到|未展示|无法辨认|无法看清).{0,8}(?:纹理|细节|皮面|针脚)/.test(evidence)) return false;
  if (detail.label === '按压皮面') return /按压|按下|揉捏|轻压|按进/.test(evidence);
  if (detail.label === '手触皮面') return /触摸|抚摸|摸着|抚过|轻抚|手指.{0,6}(划过|轻压)/.test(evidence);
  if (detail.label === '皮面手感' && showsSurfaceContact(evidence)) return true;
  if (detail.label === '皮面' || detail.label === '皮面纹理' || detail.label === '皮面手感') {
    const close = /特写|微距|近距离|贴近|局部|颗粒|毛孔|皮(?:面|革)?纹理(?:清晰|可见)|近景.{0,6}皮面|皮面.{0,6}近景/;
    if (!close.test(evidence)) return false;
  }
  if (detail.label === '皮面纹理' || detail.label === '皮面手感') return /纹理|纹路|颗粒|毛孔|皮纹|荔枝纹/.test(evidence);
  if (detail.label === '皮面') {
    if (showsSurfaceContact(evidence)) return true;
    // “皮质沙发，展示扶手细节”只说明产品材质。必须有皮面本身的近拍依据。
    return /皮(?:质|面|革|纹|料|子|沙发)?.{0,18}(?:纹理|纹路|颗粒|毛孔|表面质感)|皮纹|荔枝纹|皮面细节/.test(evidence)
      || /(?:微距|特写|近景|贴近).{0,8}(?:皮面|皮革表面)|(?:皮面|皮革表面).{0,6}(?:微距|特写|近景)/.test(evidence);
  }
  return /特写|微距|近景|近距离|局部|纹理|纹路|针脚/.test(evidence);
}
