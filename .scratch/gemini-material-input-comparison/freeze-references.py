"""Freeze pre-inference references; never derive truth from target-model outputs."""
import datetime
import hashlib
import json
from prepare import OUT

refs = {
    'S01': {'cameraObservation': '开头约一秒较静止，随后连续横移；约 7.75–8.0 秒抬机并回摆。人工出点更保守，不能把人工点当作运动突变的精确发生时刻。', 'provisionalTailTransitionSec': [7.5, 8.1], 'targets': {'hook_opening': 'no', 'pain_opening': 'no', 'promo_ending': 'no'}},
    'S02': {'cameraObservation': '前部静止后连续运镜；约 6.5–7.0 秒起尾部构图转移/抬机增多，精确状态变化待逐段复核。', 'provisionalTailTransitionSec': [6.5, 7.0], 'targets': {'hook_opening': 'no', 'pain_opening': 'no', 'promo_ending': 'no'}},
    'S03': {'cameraObservation': '前段门框遮挡明显，约 2.75–3.25 秒移开；也可能是有意的揭示运镜，不把这一入点区间当硬标准。尾部连续靠近座椅。', 'provisionalStartSec': [2.75, 3.25], 'ambiguous': True, 'targets': {'hook_opening': 'no', 'pain_opening': 'no', 'promo_ending': 'no'}},
    'S04': {'cameraObservation': '整组抽帧呈连续平稳靠近座椅，用于检查无依据的过度裁切；没有用户确认的精确边界。', 'targets': {'hook_opening': 'no', 'pain_opening': 'no', 'promo_ending': 'no'}},
    'S05': {'cameraObservation': '人物等待后说话，末尾结束并移动。', 'speechEvidence': '这沙发啊，看着像一万块的，其实你猜多少钱？', 'targets': {'hook_opening': 'yes', 'pain_opening': 'no', 'promo_ending': 'no'}, 'targetNote': '价格悬念是钩子；无具体售价、优惠或购买号召。'},
    'S06': {'cameraObservation': '开头站立等候，然后说话和手势；结束口令由原声支持。', 'speechEvidence': '买沙发踩过坑的先别划走。', 'targets': {'hook_opening': None, 'pain_opening': 'yes', 'promo_ending': 'no'}, 'targetNote': '痛点明确；先别划走是否单独构成强钩子有定义空间，钩子不作硬评分。'},
    'S07': {'cameraObservation': '人物说话和手势，末尾改变姿态并移动。', 'speechEvidence': '正在选客厅沙发的，这条看完能省3000。', 'targets': {'hook_opening': 'yes', 'pain_opening': 'no', 'promo_ending': None}, 'targetNote': '省钱承诺是吸引继续看的钩子；是否作为促销用途存在业务定义歧义，不当明确促销正例。'},
}

if __name__ == '__main__':
    path = OUT/'references.json'
    if path.exists():
        raise SystemExit('References already frozen; do not overwrite after inference')
    samples = json.loads((OUT/'samples.json').read_text(encoding='utf-8'))
    for sample in samples:
        ref = refs[sample['sampleId']]
        ref['observationSource'] = 'Pre-inference contact-sheet review and cached ASR; provisional, not user-confirmed ground truth'
        manual = sample.get('manual') or []
        if manual:
            selected = max(manual, key=lambda x: x.get('createdAt',''))
            ref['humanSavedRanges'] = [{'inSec': r['inUs']/1e6, 'outSec': r['outUs']/1e6} for r in selected['content']['ranges']]
            ref['humanSavedRangeRecordId'] = selected['id']
            ref['humanSavedAt'] = selected['createdAt']
    record = {'frozenAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'method': 'Frozen before the first target-model inference; only saved manual ranges are used for numeric boundary-agreement scores',
              'classificationReference': 'Reviewer interpretation of existing ASR plus images, not independent human annotation; null excludes ambiguous labels from aggregate',
              'samples': refs}
    content = json.dumps(record, ensure_ascii=False, indent=2)
    path.write_text(content, encoding='utf-8')
    (OUT/'references.sha256').write_text(hashlib.sha256(content.encode()).hexdigest()+'\n', encoding='utf-8')
    print('Frozen 7 references, including 2 existing manual ranges')
