import { validVersion } from '../_support/link-qa/runtime.ts';
// 测试只依据指定包和任务身份。结果顺序固定为作品、客户、汇总，不保存原始账号或评论。
export const skillId = 'com.worker3.xhs-keyword';
export const version = '2.0.6';
export const versions = ['2.0.0', '2.0.1', version];
export const kinds = ['video', 'custom', 'summary'];
// 仅已核对的两表版本免查汇总；未知版本不能因缺表直接获得通过。
export function resultKinds(v: unknown) {
  return v === '2.0.6' ? kinds.slice(0, 2) : kinds;
}
export const keys = [
  'browser',
  'keywords',
  'triggerWords',
  'targetCount',
  'kws_no_type',
  'kws_no',
  'kws_no_name',
  'kws_no_comment',
  'videoType',
  'publishFilter',
  'filterView',
  'sortOrder',
  'ip_list',
  'is_average',
  'platform',
  'user_activity_time',
  'isRepeat',
];
export function fields(rows: any[]): any[] {
  return rows.flatMap((r) => [...(r.key ? [r] : []), ...fields(r.children ?? [])]);
}
export function contract(m: any) {
  const problems: string[] = [];
  if (m?.id !== skillId) problems.push('技能身份不符');
  if (!validVersion(m?.version)) problems.push('未复核版本');
  const x = m?.execution,
    p = m?.progress;
  if (
    x?.protocolVersion !== 2 ||
    x.driver !== 'browser' ||
    !x.supportsPause ||
    !x.supportsCheckpoint
  )
    problems.push('执行协议变化');
  if (
    p?.source !== 'metric' ||
    p?.label !== '意向客户' ||
    p?.unit !== '人' ||
    (p?.type === 'ratio' ? p?.type !== 'ratio' : p?.type !== 'count' || p?.metric !== 'customers')
  )
    problems.push('进度定义变化');
  const input = fields(m?.input_schema ?? []);
  if (
    input.some((f) => f.required && !keys.includes(f.key)) ||
    keys.some((k) => !input.some((x) => x.key === k))
  )
    problems.push('输入字段变化');
  const browser = input.find((f) => f.key === 'browser'),
    target = input.find((f) => f.key === 'targetCount');
  if (
    !browser?.required ||
    !['chrome', 'edge'].every((k) => browser.engines?.includes(k)) ||
    !input.find((f) => f.key === 'keywords')?.required
  )
    problems.push('浏览器或关键词约束变化');
  if (target?.min !== 1 || target?.max !== 5000 || target?.defaultValue !== 20)
    problems.push('目标人数范围变化');
  const cols = [['video_id'], ['comment_count'], ['note_count', 'match_count']];
  resultKinds(m?.version).forEach((k, i) => {
    const t = m?.output_schema?.find((x: any) => x.key === k);
    if (!cols[i].every((col) => t?.columns?.some((c: any) => c.key === col)))
      problems.push('缺少结果字段 ' + k);
  });
  return problems;
}
