// 自然语言只选择注册过的业务和动作。命令行、账号、参数、授权一律不从自由文本提取。
import { profiles } from './profiles.ts';
import type { Profile } from './report.ts';
export type Action =
  | 'list'
  | 'offline'
  | 'data'
  | 'preflight'
  | 'submit'
  | 'wait'
  | 'progress'
  | 'results'
  | 'report'
  | 'verify';
export type Plan = {
  action: Action;
  target: 'test-pc' | 'local';
  explicitTarget: boolean;
  scenario: 'normal' | 'smoke' | 'negative' | 'boundary';
  skills: string[];
  latest: boolean;
  failedOnly: boolean;
};
const norm = (s: string) => s.toLowerCase().replace(/[\s·，、。！!]/g, '');
export function inventory(registry = profiles) {
  return Object.entries(registry).map(([key, p]) => ({
    key,
    platform: p.platform,
    name: p.name,
    category: p.category,
    negative: !!p.negative,
  }));
}
export function route(input: string, registry: Record<string, Profile> = profiles): Plan {
  const text = norm(input).replaceAll('主机上', '主力机上').replaceAll('测试电脑', '测试机');
  if (
    /不要测试|不要跑|先不测|不测试|别测|别跑|取消任务|排除|除了|不包括|不要发|重试|重发|先别|暂不|禁止|不允许/.test(
      text,
    )
  )
    throw Error('不自动执行含否定、排除或重发的范围');
  // 识别查询动词前先移除完整业务名，例如“微信客户回复状态”。
  const verbs = Object.values(registry)
    .map((p) => norm(p.name))
    .sort((a, b) => b.length - a.length)
    .reduce((s, v) => s.replaceAll(v, ''), text);
  const remote = /测试机|test-pc|远程机/.test(text),
    local = /主力机|本机|我电脑|我的电脑/.test(text);
  if (remote && local) throw Error('请指定一个目标机器');
  const noWait = /只(下发|提交)|不(用|要|必)?等|立即返回|拿到任务号就返回/.test(text);
  const wait =
    !noWait &&
    /完整(测试|回归)|等(待)?(任务|执行|运行|全部)?(完成|结束|跑完)|跑完.*报告/.test(text);
  const negative = /异常参数|非法参数|负向|错误参数/.test(text);
  const onlyRead =
    /预检|仅校验|只测参数|只校验|不(要)?(执行|提交|下发|建单|实跑)|只(测|测试|检查).*参数$|仅.*参数$/.test(
      text,
    );
  const recent = /刚才|上次|上一批|上批|已下发|刚刚|这批/.test(text);
  const failedOnly = /只(看|列|显示)失败/.test(text);
  let action: Action;
  if (/备数|准备.*数据|生成.*样本/.test(text)) action = 'data';
  else if (/离线|不联网/.test(text)) action = 'offline';
  else if (onlyRead) action = 'preflight';
  else if (/核验报告|复核报告|验证报告|复核文件/.test(text)) action = 'verify';
  else if (!noWait && !wait && (/报告|汇总/.test(text) || failedOnly)) action = 'report';
  else if (!noWait && !wait && /进度|执行情况|状态|怎么样|执行到|跑到/.test(verbs))
    action = 'progress';
  else if (!noWait && !wait && /结果|核验|取证/.test(text)) action = 'results';
  else if (/有哪些|列出|清单|支持哪些|查看技能|^列表$/.test(text) || !text) action = 'list';
  else if (wait) action = 'wait';
  else if (noWait || /测试|执行|跑|测|冒烟|下发|提交|回归/.test(text.replaceAll('测试机', '')))
    action = 'submit';
  else throw Error('请说明测试对象或查询方式');
  const lookup = ['results', 'progress', 'report'].includes(action);
  if (recent && !lookup && action !== 'verify') throw Error('不能从历史指令推断重发，请指定操作');
  const plan: Plan = {
    action,
    target: local ? 'local' : 'test-pc',
    explicitTarget: local || remote,
    scenario: negative
      ? 'negative'
      : /边界/.test(text)
        ? 'boundary'
        : /冒烟/.test(text)
          ? 'smoke'
          : 'normal',
    skills: [],
    latest: lookup,
    failedOnly,
  };
  if (!plan.explicitTarget && ['offline', 'data'].includes(action)) plan.target = 'local';
  if (lookup) return plan;
  const entries = Object.entries(registry);
  const platforms = [...new Set(entries.map(([, p]) => p.platform))].filter((v) =>
    text.includes(norm(v)),
  );
  const all = /所有平台|全部平台|全平台|所有技能|全部技能|全量|所有业务|全套/.test(text);
  const categories = [...new Set(entries.map(([, p]) => p.category))];
  const group = /意向匹配/.test(text)
    ? '意向匹配'
    : categories.find((c) => text.includes(c + '类') || text.includes(c + '技能'));
  const pool = entries.filter(([, p]) => !platforms.length || platforms.includes(p.platform));
  const matches = pool
    .map(([key, p]) => {
      const labels = [p.name, key, p.skillId, ...(p.aliases ?? [])];
      const core = p.name.replace(p.platform, '');
      if (platforms.includes(p.platform) && core.length >= 4) labels.push(core);
      return {
        key,
        p,
        match: labels
          .map(norm)
          .filter((n) => n && text.includes(n))
          .sort((a, b) => b.length - a.length)[0],
      };
    })
    .filter((o) => o.match)
    .filter(
      (o, _, a) => !a.some((q) => q.match?.includes(o.match) && q.match.length > o.match.length),
    );
  if (matches.length) {
    if (platforms.some((v) => !matches.some((m) => m.p.platform === v)))
      throw Error('指定平台中存在未匹配的业务，请明确范围');
    if (matches.some((m, i) => matches.some((v, j) => i !== j && m.match === v.match)))
      throw Error('同名技能不唯一，请补充平台或全名');
    plan.skills = matches.map((m) => m.key);
  } else {
    if (
      !all &&
      !group &&
      !(/各(测|跑|选)?一个/.test(text) && platforms.length) &&
      action !== 'list'
    )
      throw Error('无法唯一匹配业务，请指定技能名或明确选择整个平台');
    // 逐项消费范围词，任何未识别的平台、限制或对象都不能变成全量执行。
    const phrases =
      '在 把 给 请 帮我 帮忙 我要 进行 一遍 一次 一轮 一批 一个 一下 各 每个 只 仅 和 与 以及 的 上 全部 所有 所有的 全量 全套 平台 业务 技能 测试 测 跑 执行 选 检查 查看 支持 范围 统一 万象link 批量 准备 数据 备数 生成 样本 目标 测试机 远程机 test-pc 主力机 本机 我的电脑 我电脑 任务 只下发 下发 提交 拿到任务号就返回 立即返回 只提交 不用等 不等待 不要等 不等 等待 等 完成 结束 后 完整 生成报告 报告 然后 再 冒烟 异常参数 非法参数 错误参数 负向 正常 参数 预检 校验 不执行 不要执行 不提交 不要提交 不下发 不要下发 不联网 离线 边界 回归 核验 复核 文件'.split(
        ' ',
      );
    const tokens = [
      ...phrases,
      ...platforms.map(norm),
      ...(group ? [group, group + '类'] : []),
    ].sort((a, b) => b.length - a.length);
    let unknown = text.replace(/[：:]/g, '');
    while (unknown) {
      const word = tokens.find((token) => token && unknown.startsWith(token));
      if (!word) break;
      unknown = unknown.slice(word.length);
    }
    if (action !== 'list' && unknown)
      throw Error('指令中有未识别的范围，未扩大选择。请用明确平台、技能或类别');
    let chosen = pool.filter(
      ([, p]) => !group || (group === '意向匹配' ? p.name.includes(group) : p.category === group),
    );
    if (/各(测|跑|选)?一个|每个平台.*一个/.test(text)) {
      const used = new Set<string>();
      chosen = chosen.filter(([, p]) => {
        if (used.has(p.platform)) return false;
        used.add(p.platform);
        return true;
      });
    }
    plan.skills = chosen.map(([key]) => key);
  }
  if (!plan.skills.length) throw Error('当前没有符合条件的业务');
  return plan;
}
