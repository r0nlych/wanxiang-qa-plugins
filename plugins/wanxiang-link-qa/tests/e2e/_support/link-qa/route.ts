// 自然语言只选择业务和动作。账号、参数、授权一律不从自由文本提取。
import { profiles } from './profiles.ts';
import type { Profile } from './report.ts';
import type { LiveSkill } from './mcp.ts';

// 每次调用独立建表。客户端给出范围，本地同 ID 卡片只补充别名和历史判据。
export function runtimeProfile(skill: LiveSkill, base?: Profile): Profile {
  const { skillId } = skill;
  const name = skill.name || base?.name || skillId;
  const scope = `${name} ${skillId}`;
  const inferredPlatform = /微信|wechat|\bwx\b|wx[-_]/i.test(scope)
    ? '微信'
    : /抖音|douyin|\bdy\b|dy[-_]/i.test(scope)
      ? '抖音'
      : /小红书|xiaohongshu|\bxhs\b|xhs[-_]/i.test(scope)
        ? '小红书'
        : /视频号|shipinhao|\bsph\b|sph[-_]/i.test(scope)
          ? '视频号'
          : undefined;
  const platform = skill.platform || base?.platform || inferredPlatform ||
    skill.tags?.find(tag => name.startsWith(tag)) || skill.category || '通用';
  const offline = () => ({ status: 'UNVERIFIED' as const, reason: '该技能没有本地离线样本' });
  return {
    slug: 'live-' + skillId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 72),
    versions: [], tables: [], tests: [], resource: 'local', offline, prepare: () => ({ check: offline() }),
    ...base, skillId, name, platform, category: skill.category || base?.category || '通用',
    aliases: [...new Set([...(base?.aliases ?? []), ...(base && base.name !== name ? [base.name] : [])])],
  };
}

export function runtimeProfiles(skills?: LiveSkill[]): Record<string, Profile> {
  if (!skills) return Object.assign(Object.create(null), profiles);
  const cards = new Map(Object.entries(profiles).map(([key, p]) => [p.skillId, { key, p }]));
  return Object.fromEntries(skills.map(skill => {
    const card = cards.get(skill.skillId);
    return [card?.key ?? skill.skillId, runtimeProfile(skill, card?.p)];
  }));
}

export function profileFor(key: string, registry = profiles): Profile {
  if (Object.hasOwn(registry, key)) return registry[key];
  if (Object.hasOwn(profiles, key)) return profiles[key];
  return runtimeProfile({ skillId: key });
}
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
  registry?: Record<string, Profile>;
  action: Action;
  target: 'test-pc' | 'local';
  explicitTarget: boolean;
  scenario: 'normal' | 'smoke' | 'negative' | 'boundary';
  skills: string[];
  latest: boolean;
  failedOnly: boolean;
  exportOnly?: boolean;
  observeOnly?: boolean;
  samplePreflight?: boolean;
  allFields?: boolean;
};
const norm = (s: string) => s.toLowerCase().replace(/[\s·，、。！!]/g, '');
// 名称只归一到两种已有绑定。出现不能确定的机器时，不能按“未指定”回退到默认测试机。
export function selectTarget(input: string) {
  const text = norm(input)
    .replace(/(?:远程|测试)(?:电脑|主机|机器)|远程机|test-pc/g, '测试机')
    .replace(/(?:我这边的|我的?这台|我自己的|自己的|这台|当前|主力|我的?|本地的?)(?:电脑|机器|设备|主机|笔记本)|(?:我的?|这台)?(?:主力机|本机|本地)/g, '主力机')
    .replaceAll('主机上', '主力机上');
  const remote = text.includes('测试机'), local = text.includes('主力机');
  if ((local && remote) || /电脑|机器|设备|主机|笔记本|(?:不是|不用|不要|别用|不在)(?:主力机|测试机)/.test(text))
    throw Error('请指定一个目标机器，主力机或测试机');
  return { text, target: local ? 'local' as const : 'test-pc' as const, explicitTarget: local || remote };
}
export function inventory(registry = profiles) {
  return Object.entries(registry).map(([key, p]) => ({
    key,
    skillId: p.skillId,
    platform: p.platform,
    name: p.name,
    category: p.category,
    negative: !!p.negative,
  }));
}
export function route(input: string, registry: Record<string, Profile> = profiles): Plan {
  const { text, target, explicitTarget } = selectTarget(input);
  // 完整 ID 也可以是尚未安装的技能，不依赖 skill_search 返回它。
  for (const [skillId] of input.matchAll(/[a-z0-9_]+(?:[.-][a-z0-9_-]+)+/gi)) {
    if (skillId.toLowerCase() === 'test-pc' || Object.hasOwn(registry, skillId) ||
        Object.values(registry).some(p => p.skillId.toLowerCase() === skillId.toLowerCase())) continue;
    registry = { ...registry, [skillId]: runtimeProfile({ skillId }) };
  }
  if (
    /不要测试|不要跑|先不测|不测试|别测|别跑|取消任务|排除|除了|不包括|不要发|重试|重发|先别|暂不|禁止|不允许|先(?:回答|告诉|说说|看一下|看看|确认|解释)|不要操作|怎么测|能不能跑|可以开始吗/.test(
      text,
    )
  )
    throw Error('不自动执行含否定、排除或重发的范围');
  // 识别查询动词前先移除完整业务名，例如“微信客户回复状态”。
  const verbs = Object.values(registry)
    .map((p) => norm(p.name))
    .sort((a, b) => b.length - a.length)
    .reduce((s, v) => s.replaceAll(v, ''), text);
  const noWait = /只(下发|提交)|不(用|要|必)?等|立即返回|拿到任务号就返回/.test(text);
  const wait =
    !noWait &&
    /完整(测试|回归)|全量回归|回归一遍|等(待)?(任务|执行|运行|全部)?(完成|结束|跑完)|跑完.*(报告|结果)|回归.*并(?:出|生成)报告/.test(text);
  const negative = /异常参数|非法参数|负向|错误参数/.test(text);
  // 单独的停发要求没有授权查询另一台电脑。明确要求校验或预检时保留已有只读分支。
  const remaining = verbs.replaceAll('测试机', '').replace(/不(?:要)?(?:执行|提交|下发|建单|实跑)/g, '');
  if (/不(?:要)?(?:执行|提交|下发|建单|实跑)/.test(verbs) && !/测|校验|检查|预检|离线/.test(remaining))
    throw Error('不自动执行停发指令');
  const onlyRead =
    /预检|仅校验|只测参数|只校验|不(要)?(执行|提交|下发|建单|实跑)|只(测|测试|检查).*参数$|仅.*参数$/.test(
      text,
    );
  const recent = /刚才|上次|上一批|上批|已下发|刚刚|这批/.test(text);
  const failedOnly = /只(看|列|显示)(?:这批|上批|本次)?失败/.test(
    Object.values(registry).reduce((s, p) => s.replaceAll(norm(p.platform), ''), text),
  );
  let action: Action;
  if (/备数|准备.*数据|生成.*样本/.test(text)) action = 'data';
  else if (/离线|不联网/.test(text)) action = 'offline';
  else if (onlyRead) action = 'preflight';
  else if (/核验报告|复核报告|验证报告|复核文件/.test(text)) action = 'verify';
  else if (!noWait && !wait && (/报告|汇总/.test(text) || failedOnly)) action = 'report';
  else if (!noWait && !wait && /进度|执行情况|状态|怎么样|执行到|跑到|卡在|卡哪/.test(verbs))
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
    target,
    explicitTarget,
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
  if (text.includes('内置样本')) {
    if (!plan.explicitTarget || action !== 'preflight' || plan.scenario !== 'normal')
      throw Error('请指定主力机或测试机，内置样本只用于只读预检');
    plan.samplePreflight = true;
    if (/全字段|全部字段|所有字段|每个字段/.test(text)) plan.allFields = true;
  }
  if (!plan.explicitTarget && ['offline', 'data'].includes(action)) plan.target = 'local';
  if (lookup) return plan;
  const entries = Object.entries(registry);
  const platforms = [...new Set(entries.map(([, p]) => p.platform))].filter((v) =>
    v && text.includes(norm(v)),
  );
  const quantity = text.match(/(\d+)个技能/);
  const all = /所有平台|全部平台|全平台|所有技能|全部技能|技能全部|全量|所有业务|全套/.test(text) ||
    platforms.some((p) => text.includes('所有' + norm(p) + '技能') || text.includes('全部' + norm(p) + '技能')) ||
    (!!quantity && platforms.length === 1);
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
  }
  const exporting = text.match(/(?:只|仅)(?:执行|做|允许)?导出|不要?改(?:动)?备注|不要?修改备注/g) ?? [];
  const observing = text.match(/(?:只|仅)(?:做)?观察|不要?回复|不要?外发|零外发/g) ?? [];
  const run = action === 'submit' || action === 'wait';
  // 命中具体技能名时也要读完整句。“能跑吗”“先不跑”都包含“跑”，不能只看动词。
  if (!matches.length || run || action === 'data') {
    if (run && /查看|检查|测试数据|测试用例|测试样本|测试方法|测试记录/.test(verbs))
      throw Error('不自动执行查看、检查或询问类指令');
    const phrases =
      '在 把 给 请 帮我 帮忙 我要 进行 一遍 一次 一轮 一批 一个 一下 各 每个 只 仅 和 与 以及 的 上 全部 所有 所有的 全量 全套 平台 业务 技能 测试 测 跑 执行 选 检查 查看 支持 范围 统一 万象link 批量 准备 数据 备数 生成 样本 目标 测试机 远程机 test-pc 主力机 本机 我的电脑 我电脑 任务 只下发 下发 提交 拿到任务号就返回 立即返回 只提交 不用等 不等待 不要等 不等 等待 等 完成 结束 后 完整 生成报告 报告 然后 再 冒烟 异常参数 非法参数 错误参数 负向 正常 参数 预检 校验 不执行 不要执行 不提交 不要提交 不下发 不要下发 不联网 离线 边界 回归 核验 复核 文件'.split(
        ' ',
      );
    const tokens = [
      ...phrases,
      ...matches.map(m => m.match!), ...exporting, ...observing,
      '用', '请你', '麻烦', '直接', '现在', '开始', '就', '吧', '啊',
      '本地', '先预检', '跑完', '发报告', '给我报告', '给我结果', '并出报告', '并生成报告',
      '使用内置样本', '用内置样本', '内置样本',
      ...(plan.allFields ? ['全字段', '全部字段', '所有字段', '每个字段', '都要测到'] : []),
      ...(quantity ? [quantity[0]] : []),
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
      throw Error('指令中有未识别的范围或意图，未下发。请明确机器、技能和动作');
  }
  if (!matches.length) {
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
  if (quantity && Number(quantity[1]) !== plan.skills.length)
    throw Error('请指定与实际匹配范围一致的技能数量，未下发');
  // 只把限制当作拒绝条件，绝不根据自由文本补写业务参数。
  if (exporting.length) {
    if (plan.skills.every(key => ['wx-friend-check-qa', 'wx-batch-remark-edit-qa'].includes(key)))
      plan.exportOnly = true;
    else if (run) throw Error('请指定仅导出对应的业务，不能与其他动作混用');
  }
  if (observing.length) {
    if (plan.skills.every(key => key === 'wx-kefu-qa')) plan.observeOnly = true;
    else if (run) throw Error('请指定客服只观察，不能与其他动作混用');
  }
  return plan;
}
