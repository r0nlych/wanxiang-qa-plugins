// --auto 自动编排主轨（从 dispatch.ts 拆出，专管技能发现、实时表单填参、批跑编排与验收）。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assets } from './assets.ts';
import {
  ARTIFACT_PRODUCERS, extractSocialArtifacts, loadPool, recordArtifact,
  stageFileForDevice, stageFilesForDevice,
  type MomentItem, type MomentsNegativeKind, type TargetEntry,
} from './pool.ts';
import { checkMomentsBatch, recordPublishedMoments } from './moments.ts';
import {
  checkSocialOutcome, deriveTestCases, detectActionKind, fillParamsFromPool,
  genericVerify, parseLiveForm, type AutoFillOverrides, type DerivedTestCase,
  type SocialActionKind,
} from './live-engine.ts';
import { folder, record, type Profile, type Report } from './report.ts';
import { profiles } from './profiles.ts';
import { profileFor, runtimeProfile, runtimeProfiles } from './route.ts';
import { inspectBrowsers, pickBestBrowser, targetHost, type LiveSkill } from './mcp.ts';
import { inspectWechat } from './wechat-inspect.ts';
import { DISABLED_SKILLS, disabledSkillReason, discoverSkills, dispatch, forms } from './dispatch.ts';
export type AutoDeps = {
  discoverSkills?: typeof discoverSkills;
  inspectBrowsers?: typeof inspectBrowsers;
  forms?: typeof forms;
  inspectWechat?: typeof inspectWechat;
  dispatch?: typeof dispatch;
  loadPool?: typeof loadPool;
  recordArtifact?: typeof recordArtifact;
  fillParamsFromPool?: typeof fillParamsFromPool;
  stageFileForDevice?: typeof stageFileForDevice;
  deriveTestCases?: typeof deriveTestCases;
  genericVerify?: typeof genericVerify;
  targetHost?: typeof targetHost;
};

const PLATFORM_ALIASES: Record<string, string> = {
  抖音: '抖音',
  douyin: '抖音',
  dy: '抖音',
  小红书: '小红书',
  xiaohongshu: '小红书',
  xhs: '小红书',
  视频号: '视频号',
  shipinhao: '视频号',
  sph: '视频号',
  微信: '微信',
  wechat: '微信',
  wx: '微信',
};

const platformKeyOf = (platform: string): 'douyin' | 'xhs' | 'sph' | undefined =>
  platform === '抖音' ? 'douyin' : platform === '小红书' ? 'xhs' : platform === '视频号' ? 'sph' : undefined;

const isMonitorSkill = (p: Profile) =>
  /monitor/i.test(p.slug) || /新评速递|动态速递|监控/.test(p.name);

const isUpstreamSkill = (p: Profile) =>
  !isMonitorSkill(p) &&
  (/keyword|wxcontacts-db/i.test(p.slug) && !/comment/i.test(p.slug) ||
    /行业词(作品意向匹配|作者集|用户集)|私域客资盘点/.test(p.name));

const skillTier = (p: Profile): number => (isMonitorSkill(p) ? 2 : isUpstreamSkill(p) ? 0 : 1);

const normSkillToken = (s: string) => s.toLowerCase().replace(/[\s·，、。！!_-]/g, '');

function matchAutoTargets(
  query: string,
  registry: Record<string, Profile> = profiles,
  installedIds?: Set<string>,
): { keys?: string[]; platform?: string; reason?: string; dynamic?: Profile } {
  const raw = query.trim();
  if (!raw) return { reason: '请指定技能名称、简称、编号或平台名' };
  const lower = raw.toLowerCase();
  const normalized = normSkillToken(raw);
  const plat = PLATFORM_ALIASES[lower] ?? PLATFORM_ALIASES[normalized];
  if (plat) {
    const installedRank = (k: string, p: Profile) => {
      if (installedIds && installedIds.size > 0) return installedIds.has(p.skillId) ? 0 : 1;
      return Object.hasOwn(profiles, k) ? 0 : 1;
    };
    const keys = Object.entries(registry)
      .filter(([, p]) => p.platform === plat)
      .sort(
        ([ka, a], [kb, b]) =>
          installedRank(ka, a) - installedRank(kb, b) ||
          skillTier(a) - skillTier(b) ||
          a.name.localeCompare(b.name, 'zh-CN'),
      )
      .map(([k]) => k);
    return keys.length ? { keys, platform: plat } : { reason: '未找到该平台的技能：' + raw };
  }
  const entries = Object.entries(registry);
  const tokensOf = (key: string, p: Profile) => [
    key,
    key.replace(/-qa$/, ''),
    p.skillId,
    p.skillId.slice(p.skillId.lastIndexOf('.') + 1),
    p.slug,
    p.name,
    ...(p.aliases ?? []),
  ];
  const exact = entries.filter(([key, p]) =>
    tokensOf(key, p).some((t) => t.toLowerCase() === lower),
  );
  if (exact.length === 1) return { keys: [exact[0][0]] };
  if (exact.length > 1) return { reason: '匹配到多个技能，请提供更精确的名称或编号' };
  const fuzzy = entries.filter(([key, p]) =>
    tokensOf(key, p).some((t) => normSkillToken(t) === normalized),
  );
  if (fuzzy.length === 1) return { keys: [fuzzy[0][0]] };
  if (fuzzy.length > 1) return { reason: '匹配到多个技能，请提供更精确的名称或编号' };
  // 允许任意未登记的技能 ID 直接进入动态表单与执行流程，不再卡死在本地名单。
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,}$/.test(raw) && /[.-]/.test(raw)) {
    const dyn = runtimeProfile({ skillId: raw });
    registry[raw] = dyn;
    return { keys: [raw], dynamic: dyn };
  }
  return { reason: '未找到匹配的技能：' + raw };
}

export function extractEvidenceRows(report: Report | undefined): Record<string, any[]> | undefined {
  const raw = report?.evidence as { rows?: Record<string, any[]> } | undefined;
  if (raw?.rows && typeof raw.rows === 'object' && !Array.isArray(raw.rows)) return raw.rows;
  return undefined;
}

function resolveDefaultBrowserId(
  poolFn: typeof loadPool,
  root: string,
  device: string,
  environment: string,
  explicit?: string,
): string | undefined {
  if (explicit) return explicit;
  try {
    const map = poolFn(root).privatePool.defaultBrowsers;
    if (!map) return undefined;
    return map[`${device}:${environment}`] || map[device] || map.default || undefined;
  } catch {
    return undefined;
  }
}

export function replacePathsDeep(value: unknown, paths: Map<string, string>): any {
  if (typeof value === 'string') return paths.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => replacePathsDeep(item, paths));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = replacePathsDeep(v, paths);
    }
    return out;
  }
  return value;
}

export async function runAuto(root: string, flags: string[], deps: AutoDeps = {}) {
  const blocked = (reason: string, extra: Record<string, unknown> = {}) => ({
    status: 'BLOCKED' as const,
    reason,
    ...extra,
  });
  const [device, environment, skillQuery, ...rest] = flags;
  if (!device || !['local', 'test-pc'].includes(device))
    return blocked('用法：--auto <local|test-pc> <auto|dev|test|prod|自定义环境> <技能名|平台|逗号列表> [--plan|--check|--run] [--wait|--no-wait] [--exclude a,b] [--full] [--spec text:1,img2:1,video:1] [--shuffle] [--hide-tags a,b] [--remind-tags a,b] [--neg-case empty|img10|video2|mix|missing-file] [--browser 档案ID] [--targets a,b] [--account 账号1,账号2|auto] [--account-count N] [--count N] [--negative]');
  if (!environment || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(environment))
    return blocked('环境标识格式无效（示例：auto、dev、test、prod）');
  if (!skillQuery?.trim() || skillQuery.startsWith('--'))
    return blocked('请指定技能名称、简称、编号或平台名');

  let mode: 'plan' | 'check' | 'run' = 'check';
  let modeSet = false;
  let full = false;
  let wait = false;
  let noWait = false;
  let excludeTokens: string[] = [];
  let browserArg: string | undefined;
  let notifyEmail: string | undefined;
  let actionKey: string | undefined;
  let sourceUid: string | undefined;
  let targetFile: string | undefined;
  let targets: TargetEntry[] | undefined;
  let accountArg: string | undefined;
  let accountCount: number | undefined;
  let momentsSpec: string | undefined;
  let shuffle = false;
  let hideTags: string[] | undefined;
  let remindTags: string[] | undefined;
  let negativeCase: MomentsNegativeKind | undefined;
  let count: number | undefined;
  let negative = false;
  let actionsArg: SocialActionKind[] | undefined;
  let sourceModeArg: string | undefined;
  const cursor = [...rest];
  while (cursor.length) {
    const flag = cursor.shift()!;
    if (flag === '--plan' || flag === '--check' || flag === '--run') {
      const next = flag.slice(2) as 'plan' | 'check' | 'run';
      if (modeSet && mode !== next) return blocked('--plan、--check 和 --run 只能选一个');
      mode = next;
      modeSet = true;
    } else if (flag === '--wait') {
      wait = true;
    } else if (flag === '--no-wait') {
      noWait = true;
    } else if (flag === '--exclude') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--exclude 不能为空');
      excludeTokens.push(...value.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean));
    } else if (flag === '--full') {
      full = true;
    } else if (flag === '--negative') {
      negative = true;
    } else if (flag === '--shuffle') {
      shuffle = true;
    } else if (flag === '--actions') {
      const value = cursor.shift()?.trim().toLowerCase();
      if (!value || value.startsWith('--')) return blocked('--actions 不能为空（如 like,comment 或 all）');
      if (value === 'all') {
        actionsArg = ['like', 'follow', 'comment', 'msg'];
      } else {
        const parts = value.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean);
        const valid = new Set(['like', 'follow', 'comment', 'msg']);
        if (!parts.length || parts.some((p) => !valid.has(p)))
          return blocked('--actions 仅支持 like、follow、comment、msg 或 all');
        actionsArg = [...new Set(parts)] as SocialActionKind[];
      }
    } else if (flag === '--source-mode') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--source-mode 不能为空（如 search、manual、import、task）');
      sourceModeArg = value;
    } else if (flag === '--spec') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--spec 不能为空（例如 text:1,img2:1,video:1 或 mix:55）');
      momentsSpec = value;
    } else if (flag === '--account-count') {
      const value = cursor.shift();
      if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
        return blocked('--account-count 必须是正整数');
      accountCount = Number(value);
    } else if (flag === '--hide-tags') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--hide-tags 不能为空');
      hideTags = value.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean);
    } else if (flag === '--remind-tags') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--remind-tags 不能为空');
      remindTags = value.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean);
    } else if (flag === '--neg-case') {
      const value = cursor.shift()?.trim();
      if (!value || !['empty', 'img10', 'video2', 'mix', 'missing-file'].includes(value))
        return blocked('--neg-case 仅支持 empty、img10、video2、mix、missing-file');
      negativeCase = value as MomentsNegativeKind;
      negative = true;
    } else if (flag === '--notify') {
      notifyEmail = cursor.shift()?.trim();
      if (!notifyEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notifyEmail)) return blocked('通知邮箱格式无效');
    } else if (flag === '--source-task' || flag === '--key') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked(flag+' 缺少参数');
      if (flag === '--key') actionKey = value;
      else sourceUid = value;
    } else if (flag === '--browser') {
      const value = cursor.shift();
      if (!value?.trim() || value.startsWith('--')) return blocked('--browser 不能为空');
      browserArg = value.trim();
    } else if (flag === '--target-file') {
      const value = cursor.shift()?.trim();
      if (!value || value.startsWith('--')) return blocked('--target-file 不能为空');
      targetFile = value;
    } else if (flag === '--targets') {
      const value = cursor.shift();
      if (!value?.trim() || value.startsWith('--')) return blocked('--targets 不能为空');
      targets = value
        .split(/[,，;；\s]+/)
        .map((id) => id.trim())
        .filter(Boolean)
        .map((id) => ({ id }));
      if (!targets.length) return blocked('--targets 不能为空');
    } else if (flag === '--account') {
      const value = cursor.shift();
      if (!value?.trim() || value.startsWith('--')) return blocked('--account 不能为空');
      accountArg = value.trim();
    } else if (flag === '--count') {
      const value = cursor.shift();
      if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
        return blocked('--count 必须是正整数');
      count = Number(value);
    } else {
      return blocked('不支持的选项：' + flag);
    }
  }

  if (wait && noWait) return blocked('--wait 和 --no-wait 不能同时使用');

  const queryParts = skillQuery.split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
  if (
    queryParts.length > 1 &&
    queryParts.every((part) => Boolean(PLATFORM_ALIASES[part.toLowerCase()] ?? PLATFORM_ALIASES[normSkillToken(part)]))
  ) {
    const uniquePlatforms = [...new Set(queryParts.map((part) => PLATFORM_ALIASES[part.toLowerCase()] ?? PLATFORM_ALIASES[normSkillToken(part)]))];
    const hostFnMulti = deps.targetHost ?? targetHost;
    const multiHost = hostFnMulti(root, device as 'local' | 'test-pc') ?? (device === 'local' ? hostname() : undefined);
    if (!multiHost) return blocked('目标设备未绑定主机');
    const batches: any[] = [];
    const mergedTotals = {
      skills: 0,
      cases: 0,
      PASS: 0,
      FAIL: 0,
      RECORDED: 0,
      UNVERIFIED: 0,
      BLOCKED: 0,
      NOT_PURCHASED: 0,
      SKILL_NOT_READY: 0,
      monitorStarted: 0,
    };
    for (const plat of uniquePlatforms) {
      const sub: any = await runAuto(root, [device, environment, plat, ...rest], deps);
      batches.push(sub);
      if (sub.totals && typeof sub.totals === 'object') {
        for (const k of Object.keys(mergedTotals) as Array<keyof typeof mergedTotals>) {
          mergedTotals[k] += Number(sub.totals[k] ?? 0);
        }
      } else {
        mergedTotals.BLOCKED++;
      }
    }
    const overallStatus =
      mode === 'plan'
        ? 'RECORDED'
        : batches.some((b) => b.status === 'FAIL')
          ? 'FAIL'
          : batches.some((b) => b.status === 'BLOCKED')
            ? 'BLOCKED'
            : batches.some((b) => b.status === 'UNVERIFIED')
              ? 'UNVERIFIED'
              : mode === 'check' || (!wait && mode === 'run' && !full && !negative && !negativeCase)
                ? 'RECORDED'
                : 'PASS';
    return {
      mode,
      status: overallStatus,
      multiPlatform: true,
      platforms: uniquePlatforms,
      device,
      host: multiHost,
      environment,
      totals: mergedTotals,
      summary: `${uniquePlatforms.join('、')}（${device}，${environment}）串行完成 ${uniquePlatforms.length} 个平台：共 ${mergedTotals.skills} 个技能，已受理/正常 ${mergedTotals.RECORDED}、通过 ${mergedTotals.PASS}、失败 ${mergedTotals.FAIL}、受阻 ${mergedTotals.BLOCKED}、未核实 ${mergedTotals.UNVERIFIED}。`,
      batches,
    };
  }

  const hostFn = deps.targetHost ?? targetHost;
  const host = hostFn(root, device as 'local' | 'test-pc') ?? (device === 'local' ? hostname() : undefined);
  if (!host) return blocked('目标设备未绑定主机');

  // 优先动态发现客户端实时技能列表；发现失败或单测未注入时回退本地档案，未知技能 ID 亦可直接执行。
  let registry: Record<string, Profile> = runtimeProfiles();
  let installedIds: Set<string> | undefined;
  const shouldDiscover =
    deps.discoverSkills !== undefined ||
    (deps.forms === undefined && deps.dispatch === undefined);
  if (shouldDiscover) {
    try {
      const discoverFn = deps.discoverSkills ?? discoverSkills;
      const live = await discoverFn(root, device as 'local' | 'test-pc', environment);
      if (Array.isArray(live.items) && live.items.length) {
        installedIds = new Set(
          live.items
            .filter((s) => s.source === 'installed' || s.installed === true)
            .map((s) => s.skillId),
        );
        registry = { ...registry, ...runtimeProfiles(live.items as LiveSkill[]) };
      }
    } catch {
      // 旧客户端未开放 skill_search 时平滑回退本地档案与直连 skillId
    }
  }

  let matched: { keys?: string[]; platform?: string; reason?: string; dynamic?: Profile };
  const explicitPartKeys = new Set<string>();
  if (queryParts.length > 1) {
    const mergedKeys: string[] = [];
    for (const part of queryParts) {
      const sub = matchAutoTargets(part, registry, installedIds);
      if (!sub.keys?.length) return blocked(sub.reason ?? '未找到匹配的技能：' + part);
      for (const k of sub.keys) {
        if (!mergedKeys.includes(k)) mergedKeys.push(k);
        if (!sub.platform) explicitPartKeys.add(k);
      }
    }
    matched = { keys: mergedKeys };
  } else {
    matched = matchAutoTargets(skillQuery, registry, installedIds);
    if (matched.keys?.length && !matched.platform) {
      for (const k of matched.keys) explicitPartKeys.add(k);
    }
  }
  if (!matched.keys?.length) return blocked(matched.reason ?? '未找到匹配的技能');
  let keys = matched.keys;
  if (excludeTokens.length) {
    const exLower = new Set(excludeTokens.map((t) => t.toLowerCase()));
    const exNorm = new Set(excludeTokens.map((t) => normSkillToken(t)));
    keys = keys.filter((k) => {
      const p = profileFor(k, registry);
      const tokens = [
        k,
        k.replace(/-qa$/, ''),
        p.skillId,
        p.skillId.slice(p.skillId.lastIndexOf('.') + 1),
        p.slug,
        p.name,
        ...(p.aliases ?? []),
      ];
      return !tokens.some((t) => exLower.has(t.toLowerCase()) || exNorm.has(normSkillToken(t)));
    });
    if (!keys.length) return blocked('排除后没有剩余可执行的技能');
  }
  const disabledSkipped: Array<{ skill: string; skillId: string; reason: string }> = [];
  const keptKeys: string[] = [];
  for (const k of keys) {
    const p = profileFor(k, registry);
    const reason = disabledSkillReason(p.skillId);
    if (!reason) {
      keptKeys.push(k);
      continue;
    }
    if (explicitPartKeys.has(k)) {
      return blocked(reason, { skill: p.name, skillId: p.skillId });
    }
    disabledSkipped.push({ skill: p.name, skillId: p.skillId, reason });
  }
  keys = keptKeys;
  if (!keys.length) {
    return blocked(
      disabledSkipped.map((s) => s.reason).join('；') || '没有可执行的技能',
      { disabledSkipped },
    );
  }
  if (Boolean(sourceUid) !== Boolean(actionKey)) return blocked('请同时指定 --source-task 和 --key，限定单个互动目标');
  if (sourceUid && !keys.some(k => profileFor(k, registry).skillId.endsWith('-action')))
    return blocked('当前技能不支持指定互动来源任务');
  const isBatch = Boolean(matched.platform) || full || mode === 'plan' || noWait || keys.length > 1;
  // 全分支依赖基准结果，负向用例沿用原有停发规则。
  const enqueue = mode === 'run' && !wait && !full && !negative && !negativeCase && (noWait || !!matched.platform || keys.length > 1);
  const pending = new Map<string, { spec: Spec; result: Record<string, unknown> }>();

  const formsFn = deps.forms ?? forms;
  const wechatFn = deps.inspectWechat ?? inspectWechat;
  const dispatchFn = deps.dispatch ?? dispatch;
  const loadPoolFn = deps.loadPool ?? loadPool;
  const recordArtifactFn = deps.recordArtifact ?? recordArtifact;
  const fillFn = deps.fillParamsFromPool ?? fillParamsFromPool;
  const stageFn = deps.stageFileForDevice ?? stageFileForDevice;
  const deriveFn = deps.deriveTestCases ?? deriveTestCases;
  const verifyFn = deps.genericVerify ?? genericVerify;
  let browserId = resolveDefaultBrowserId(loadPoolFn, root, device, environment, browserArg);
  let browserName: string | undefined;

  const autoStartAt = Date.now();
  const fetchPlan: Plan = {
    registry,
    action: 'list',
    target: device as 'local' | 'test-pc',
    explicitTarget: true,
    scenario: negative ? 'negative' : 'normal',
    skills: keys,
    latest: false,
    failedOnly: false,
  };

  let formItems: any[] = [];
  const formsStartAt = Date.now();
  try {
    const autoEnsure = mode === 'run' && deps.forms === undefined;
    const res = await formsFn(root, fetchPlan, { host, environment, requests: {} }, autoEnsure);
    formItems = Array.isArray(res.items) ? res.items : [];
  } catch (e) {
    return blocked('读取技能表单失败：' + (e instanceof Error ? e.message : '未知原因'), {
      platform: matched.platform,
    });
  }
  const formsMs = Date.now() - formsStartAt;

  for (const item of formItems) {
    if (!item || !('form' in item) || !Array.isArray(item.form)) continue;
    const itemKey = item.key ?? keys.find((k) => profileFor(k, registry).skillId === item.skillId);
    if (!itemKey) continue;
    const cur = profileFor(itemKey, registry);
    if (cur.resource !== 'local' && Object.hasOwn(profiles, itemKey)) continue;
    const fields = parseLiveForm(item.form);
    if (fields.some((f) => f.type.toLowerCase() === 'browser-picker') || item.execution?.driver === 'browser') {
      registry[itemKey] = { ...cur, resource: 'browser' };
    } else if (
      fields.some(
        (f) =>
          ['wechat-account', 'wechat-moments', 'wechat-tags', 'wechat-contacts', 'wechat-name-shortcut'].includes(f.type.toLowerCase()) ||
          f.history === 'wechat-account',
      )
    ) {
      registry[itemKey] = {
        ...cur,
        resource: 'wechat',
        ...(cur.platform === '通用' ? { platform: '微信' } : {}),
      };
    }
  }

  const hasBrowserSkill = keys.some((k) => profileFor(k, registry).resource === 'browser');
  const shouldInspectBrowsers =
    deps.inspectBrowsers !== undefined ||
    (deps.forms === undefined && deps.dispatch === undefined);
  if (mode !== 'plan' && shouldInspectBrowsers && hasBrowserSkill) {
    let bList: any[] = [];
    let browserFetchError: string | undefined;
    try {
      const bFn = deps.inspectBrowsers ?? inspectBrowsers;
      const bRes = await bFn(root, device as 'local' | 'test-pc', environment);
      bList = Array.isArray(bRes.items) ? bRes.items : [];
    } catch (err) {
      browserFetchError = err instanceof Error ? err.message : String(err ?? '');
    }
    if (browserFetchError && browserArg) {
      return blocked(`无法向当前客户端核对浏览器档案 ${browserArg}：${browserFetchError}`, {
        code: 'PROFILE_UNAVAILABLE',
        device,
        environment,
      });
    }
    if (browserId) {
      const matchedBrowser = bList.find((b) => b.browserId === browserId);
      if (matchedBrowser) {
        browserName = matchedBrowser.name;
      } else if (bList.length) {
        if (browserArg) {
          const available = bList
            .map((b) => `${b.name || '未命名'}(${b.browserId})`)
            .join('、');
          return blocked(
            `指定的浏览器档案 ${browserId} 在当前客户端中不存在（当前可用：${available}）`,
            { code: 'PROFILE_NOT_FOUND', device, environment },
          );
        }
        // 素材池里的默认浏览器与当前客户端不匹配时，丢弃旧 ID 并自动挑选当前客户端可用档案。
        browserId = undefined;
      }
    }
    if (!browserId && bList.length) {
      const firstBrowserSkill = keys.find((k) => profileFor(k, registry).resource === 'browser');
      const targetPlatform = matched.platform ?? (firstBrowserSkill ? profileFor(firstBrowserSkill, registry).platform : '');
      const firstItem = formItems.find((x: any) => firstBrowserSkill && x?.skillId === profileFor(firstBrowserSkill, registry).skillId);
      const flattenNodes = (rows: any[]): any[] =>
        rows.flatMap((n) => (n && typeof n === 'object' ? [n, ...(Array.isArray(n.children) ? flattenNodes(n.children) : [])] : []));
      const rawPicker = Array.isArray(firstItem?.form)
        ? flattenNodes(firstItem.form).find((f: any) => String(f?.type ?? '').toLowerCase() === 'browser-picker' && Array.isArray(f?.engines))
        : undefined;
      const picked = pickBestBrowser(bList, targetPlatform, rawPicker?.engines ?? []);
      if (picked) {
        browserId = picked.browserId;
        browserName = picked.name;
      }
    }
  }

  const hasWechat = keys.some((k) => {
    const p = profileFor(k, registry);
    return p.platform === '微信' || p.resource === 'wechat';
  });
  let defaultWechatAcct: string | undefined;
  let defaultWechatAccounts: string[] | undefined;
  let onlineWechatAccounts: string[] | undefined;
  let defaultWechatQueryAcct: string | undefined;
  if (hasWechat) {
    if (!accountArg || accountArg.toLowerCase() === 'auto') {
      try {
        const login = await wechatFn(root, device as 'local' | 'test-pc', environment);
        const items = login.ok && Array.isArray(login.data?.items) ? login.data.items : [];
        const onlineIds = [...new Set<string>(items
          .filter((a: any) => a.loggedIn && (a.wechatId || a.accountId))
          .map((a: any) => String(a.wechatId || a.accountId).trim())
          .filter(Boolean))];
        const chosen =
          items.find((a: any) => a.loggedIn && a.wechatId) ??
          items.find((a: any) => a.loggedIn && a.accountId);
        if (chosen) {
          defaultWechatAcct = chosen.wechatId || chosen.accountId;
          defaultWechatQueryAcct = chosen.accountId || chosen.wechatId;
        }
        if (onlineIds.length) {
          onlineWechatAccounts = onlineIds;
          const take = accountCount ? Math.min(accountCount, onlineIds.length) : 1;
          defaultWechatAccounts = onlineIds.slice(0, take);
        }
      } catch {
        // 仅预览模式允许回退历史池
      }
      if (!defaultWechatAcct && mode === 'plan') {
        try {
          const poolIds = loadPoolFn(root).privatePool.wechatAccounts.map((a) => a.id).filter(Boolean);
          if (poolIds.length) {
            defaultWechatAcct = poolIds[0];
            defaultWechatQueryAcct = poolIds[0];
            onlineWechatAccounts = poolIds;
            const take = accountCount ? Math.min(accountCount, poolIds.length) : Math.min(2, poolIds.length);
            defaultWechatAccounts = poolIds.slice(0, take);
          }
        } catch {
          // 留空交由动态填参处理
        }
      }
    } else {
      const parsedAccts = [...new Set(accountArg.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean))];
      if (!parsedAccts.length || (accountCount !== undefined && accountCount !== parsedAccts.length))
        return blocked('指定账号与账号数量不一致');
      if (mode !== 'plan' && keys.some(k => profileFor(k, registry).slug === 'wx-batch-timeline')) {
        try {
          const login = await wechatFn(root, device as 'local' | 'test-pc', environment);
          const items = login.ok && Array.isArray(login.data?.items) ? login.data.items : [];
          const selected = parsedAccts.map(id => items.find((a: any) => a.loggedIn && (a.wechatId === id || a.accountId === id)));
          if (selected.some(a => !a) || new Set(selected).size !== parsedAccts.length)
            return blocked('指定微信账号未全部在线或重复，未提交');
          defaultWechatQueryAcct = selected[0].accountId || parsedAccts[0];
        } catch {
          return blocked('未能确认指定微信账号在线，未提交');
        }
      }
      accountCount = parsedAccts.length;
      defaultWechatAcct = parsedAccts[0];
      defaultWechatQueryAcct ??= parsedAccts[0];
      defaultWechatAccounts = parsedAccts;
      onlineWechatAccounts = parsedAccts;
    }
    if (accountCount && accountCount > (onlineWechatAccounts?.length ?? 0))
      return blocked('可用微信账号不足，未按更少账号执行');
  }

  const runId = randomUUID();

  const sharedAutoOvr = (profile: Profile): AutoFillOverrides => {
    const isWechat = profile.platform === '微信' || profile.resource === 'wechat';
    return {
      ...(targets ? { targets } : {}),
      ...(targetFile ? { targetFile } : {}),
      ...(isWechat ? { allowPoolWechatFallback: mode === 'plan' } : {}),
      ...(isWechat && defaultWechatAcct ? { accountId: defaultWechatAcct } : {}),
      ...(isWechat && defaultWechatAccounts?.length ? { accounts: defaultWechatAccounts } : {}),
      ...(isWechat && onlineWechatAccounts?.length ? { availableAccounts: onlineWechatAccounts } : {}),
      ...(isWechat && accountCount !== undefined ? { accountCount } : {}),
      ...(actionsArg !== undefined ? { actions: actionsArg } :
        profile.skillId === 'com.wanfan.sph-action' ? { actions: ['like'] } : {}),
      ...(sourceUid && profile.skillId.endsWith('-action') ? { sourceUid, actionKey } : {}),
      ...(notifyEmail ? { notifyEmail } : {}),
      ...(sourceModeArg !== undefined ? { sourceMode: sourceModeArg } : {}),
      ...(momentsSpec ? { momentsSpec } : {}),
      ...(shuffle ? { shuffle } : {}),
      ...(hideTags?.length ? { hideTags } : {}),
      ...(remindTags?.length ? { remindTags } : {}),
      ...(negativeCase ? { negativeCase } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(profile.resource === 'browser' && browserId ? { browserId } : {}),
    };
  };

  const buildSpec = (
    skillKey: string,
    liveItem: { version: string; form: Record<string, any>[]; input_schema?: Record<string, any>[] },
    baseOvr: AutoFillOverrides,
    allowAutoFill = true,
  ) => {
    const profile = profileFor(skillKey, registry);
    const ovr: AutoFillOverrides = {
      ...sharedAutoOvr(profile),
      ...baseOvr,
    };
    const filled = fillFn({
      root,
      runId,
      skillId: profile.skillId,
      device: device as 'local' | 'test-pc',
      environment,
      rawForm: liveItem.form,
      inputSchema: liveItem.input_schema,
      overrides: ovr,
    });
    return { ovr, filled, allowAutoFill };
  };

  // 整个平台联跑时优先绑定本轮基准任务，历史缓存只用于独立执行。
  const currentLinks = new Map<string,{uid:string,urls:string[]}>();
  const cacheOutputs = (
    profile: Profile,
    taskUid: string | undefined,
    evidence: Report | undefined,
    detail?: Record<string, unknown[]>,
    baseline = false,
  ): string[] => {
    const stored: string[] = [];
    const now = new Date().toISOString();
    const rows = detail ?? extractEvidenceRows(evidence);
    const platKey = platformKeyOf(profile.platform);
    if (rows && platKey) {
      const extracted = extractSocialArtifacts(rows, platKey, profile.skillId);
      for (const [art, urls] of Object.entries(extracted)) {
        if (!Array.isArray(urls) || !urls.length) continue;
        if (baseline && taskUid && ARTIFACT_PRODUCERS[art as keyof typeof ARTIFACT_PRODUCERS]?.skillId === profile.skillId)
          currentLinks.set(art, { uid: taskUid, urls });
        recordArtifactFn(root, `${art}:${device}:${environment}:${profile.skillId}`, {
          artifactType: art as any,
          device,
          environment,
          taskUid,
          skillId: profile.skillId,
          updatedAt: now,
          items: urls,
        });
        stored.push(`${art}(${urls.length})`);
      }
    }
    if (taskUid) {
      recordArtifactFn(root, `task_result:${device}:${environment}:${profile.skillId}`, {
        artifactType: 'task_result',
        device,
        environment,
        taskUid,
        skillId: profile.skillId,
        taskName: profile.name,
        updatedAt: now,
        items: [{ taskUid, skillId: profile.skillId, taskName: profile.name }],
      });
      stored.push('task_result');
    }
    return stored;
  };

  const executeOneCase = async (
    skillKey: string,
    liveItem: { version: string; form: Record<string, any>[]; input_schema?: Record<string, any>[] },
    caseMeta: { id: string; label: string; kind: 'baseline' | 'branch' | 'negative' },
    overrides: AutoFillOverrides,
    preFilled?: ReturnType<typeof fillParamsFromPool>,
    observe?: (uid:string, rows:Record<string,unknown[]>, params:Record<string,any>)=>void,
  ) => {
    const profile = profileFor(skillKey, registry);
    const isNeg = caseMeta.kind === 'negative';
    const isMonitor = isMonitorSkill(profile) && !isNeg;
    const stop = (summary: string) => ({
      mode, status: 'BLOCKED' as const, caseId: caseMeta.id, caseLabel: caseMeta.label,
      caseKind: caseMeta.kind, skill: profile.name, skillId: profile.skillId,
      version: liveItem.version, device, environment, summary, issues: [summary],
    });
    const runPlan: Plan = {
      ...fetchPlan,
      scenario: isNeg ? 'negative' : 'normal',
      skills: [skillKey],
    };
    const baseOvr: AutoFillOverrides = {
      ...sharedAutoOvr(profile),
      ...overrides,
      mode: isNeg ? 'negative' : 'normal',
    };
    let filled =
      preFilled ??
      fillFn({
        root,
        runId,
        skillId: profile.skillId,
        device: device as 'local' | 'test-pc',
        environment,
        rawForm: liveItem.form,
        inputSchema: liveItem.input_schema,
        overrides: baseOvr,
      });

    const upstreamRan: string[] = [];
    const upstreamHints: string[] = [];
    if (filled.missingArtifacts.length) {
      let wechatFetched = false;
      if (defaultWechatQueryAcct) {
        for (const miss of filled.missingArtifacts) {
          if (miss.type !== 'wechat_contacts' && miss.type !== 'wechat_groups') continue;
          try {
            const reply = await wechatFn(
              root,
              device as 'local' | 'test-pc',
              environment,
              miss.type === 'wechat_contacts'
                ? { contacts: defaultWechatQueryAcct, all: true }
                : { chatrooms: defaultWechatQueryAcct, all: true },
            );
            if (reply.ok && Array.isArray(reply.data?.items)) {
              recordArtifactFn(root, `${miss.type}:${device}:${environment}:${defaultWechatQueryAcct}`, {
                artifactType: miss.type,
                device,
                environment,
                updatedAt: new Date().toISOString(),
                items: reply.data.items,
              });
              wechatFetched = true;
              upstreamRan.push(miss.type);
            }
          } catch {
            upstreamHints.push('自动读取' + (miss.producer?.label ?? miss.type) + '失败');
          }
        }
      }
      if (wechatFetched) {
        filled = buildSpec(skillKey, liveItem, baseOvr).filled;
      }
    }

    if (filled.missingArtifacts.length) {
      const producers = new Map<string, typeof filled.missingArtifacts>();
      for (const miss of filled.missingArtifacts) {
        const pid = miss.producer?.skillId;
        if (!pid || pid === profile.skillId) continue;
        const list = producers.get(pid) ?? [];
        list.push(miss);
        producers.set(pid, list);
      }
      if (mode === 'check') {
        for (const [pid, list] of producers) {
          const upEntry = Object.values(registry).find((p) => p.skillId === pid);
          const label = list.map((m) => m.producer?.label ?? m.type).join('、');
          upstreamHints.push(`缺少上游数据（${label}），实跑时可先执行${upEntry?.name ?? pid}`);
        }
      } else if (!isBatch) {
        let cachedAny = false;
        for (const [pid] of producers) {
          const upPair = Object.entries(registry).find(([, p]) => p.skillId === pid);
          if (!upPair) continue;
          const [upKey, upProfile] = upPair;
          try {
            const upPlan: Plan = { ...fetchPlan, scenario: 'normal', skills: [upKey] };
            const upFormRes = await formsFn(root, upPlan, { host, environment, requests: {} });
            const upItem = upFormRes.items.find((x: any) => x.skillId === pid) as any;
            if (!upItem || !('form' in upItem) || !Array.isArray(upItem.form)) continue;
            const upFilled = fillFn({
              root,
              runId: randomUUID(),
              skillId: pid,
              device: device as 'local' | 'test-pc',
              environment,
              rawForm: upItem.form,
              overrides: { mode: 'normal', ...(upProfile.resource === 'browser' && browserId ? { browserId } : {}) },
            });
            if (upFilled.missingArtifacts.length) {
              upstreamHints.push(`上游技能「${upProfile.name}」也缺少前置数据，未继续递归`);
              continue;
            }
            let upEvidence: Report | undefined;
            const upstreamRows = new Map<string,Record<string,unknown[]>>();
            const upBatch = await dispatchFn(
              root,
              { ...upPlan, action: 'wait' },
              {
                input: {
                  host,
                  environment,
                  requests: {
                    [pid]: {
                      version: upItem.version,
                      params: upFilled.params,
                      scenario: 'normal',
                      ...(upProfile.resource === 'browser' && browserId ? { browserIds: [browserId] } : {}),
                    },
                  },
                },
                onEvidence: (r) => { upEvidence = r; },
              },
              { hooks: { onRawRows: (uid, rows) => { upstreamRows.set(uid, rows); }, onSphRows: (uid, rows) => { upstreamRows.set(uid, rows); } } },
            );
            if (Array.isArray(upBatch)) continue;
            const upRow = upBatch.rows[0];
            const upTaskUid = upRow?.knownIds?.[0] ?? upRow?.taskUid ?? upRow?.tasks?.[0]?.taskUid;
            const upState = upRow?.rawStatus ?? upRow?.state ?? upRow?.tasks?.[0]?.outcome;
            const saved = pid.startsWith('com.wanfan.sph-') && (!upTaskUid || upState !== 'completed')
              ? [] : cacheOutputs(upProfile, upTaskUid, upEvidence, upTaskUid ? upstreamRows.get(upTaskUid) : undefined);
            if (saved.length) {
              cachedAny = true;
              upstreamRan.push(upProfile.name);
            } else {
              upstreamHints.push(`上游技能「${upProfile.name}」未产出可用明细`);
            }
          } catch {
            upstreamHints.push(`补跑上游技能「${upProfile.name}」失败`);
          }
        }
        if (cachedAny) filled = buildSpec(skillKey, liveItem, baseOvr).filled;
      }
    }

    const missing = filled.missingArtifacts.find(m =>
      ['wechat_account', 'moments', 'notify_email'].includes(m.type) ||
      (profile.skillId.endsWith('-action') && ['task_result', 'xhs_author_url', 'douyin_author_url'].includes(m.type)));
    if (missing) return stop(missing.producer?.label && missing.producer.label !== '已登录微信账号'
      ? missing.producer.label : missing.type === 'wechat_account' ? '未检测到已登录微信账号' : '缺少必要数据：' + missing.type);

    const fields = parseLiveForm(liveItem.form);
    const picker = fields.find(f => f.type === 'task-source-picker');
    if (profile.skillId.endsWith('-action') && (sourceUid || profile.platform === '视频号')) {
      const source = picker && filled.params[picker.key];
      const modeField = fields.find(f => /^source_?mode$/i.test(f.key));
      if (!sourceUid || !actionKey || source?.taskUid !== sourceUid ||
          (modeField && filled.params[modeField.key] !== 'task'))
        return stop('互动需指定匹配的来源任务及单个目标，请用 --source-task 和 --key');
      source.selection = { mode: 'include', keys: [actionKey] };
    }
    if (profile.skillId === 'com.wanfan.sph-action') {
      const requested = actionsArg ?? ['like'];
      const switches = fields.filter(f => ['switch', 'checkbox'].includes(f.type) && detectActionKind(f));
      for (const field of switches) {
        const action = detectActionKind(field)!;
        filled.params[field.key] = requested.includes(action);
      }
      if (!switches.some(f => filled.params[f.key])) return stop('视频号没有匹配的互动动作');
    }
    if (profile.platform === '视频号' && !isNeg && filled.missingArtifacts.length)
      return stop('缺少上游数据：' + filled.missingArtifacts.map((m) => m.producer?.label ?? m.type).join('、'));

    if (mode !== 'plan' && device === 'test-pc' && filled.generatedFiles.length) {
      let paths: Map<string, string>;
      try {
        paths = stageFilesForDevice(
          'test-pc',
          filled.generatedFiles,
          runId,
          deps.stageFileForDevice ? { stageSingle: stageFn } : undefined,
        );
      } catch (err) {
        const summary = profile.name + '：临时文件上传失败';
        return {
          mode, status: 'BLOCKED' as const, caseId: caseMeta.id, caseLabel: caseMeta.label,
          caseKind: caseMeta.kind, skill: profile.name, skillId: profile.skillId,
          version: liveItem.version, device, environment, summary,
          issues: [err instanceof Error ? err.message : summary],
        };
      }
      filled.params = replacePathsDeep(filled.params, paths);
      filled.generatedFiles = [...paths.values()];
    }

    if (mode === 'run' && !isNeg && profile.resource === 'browser' && browserId) {
      const pickerKey = fields.find((f) => f.type.toLowerCase() === 'browser-picker')?.key ?? 'browser';
      if (filled.params[pickerKey] === undefined) {
        filled.params = { ...filled.params, [pickerKey]: { browserIds: [browserId] } };
      }
    }

    const reqSpec: Spec = {
      version: liveItem.version,
      params: filled.params,
      scenario: isNeg ? 'negative' : 'normal',
      ...(profile.resource === 'browser' && browserId ? { browserIds: [browserId] } : {}),
    };
    const reqInput: Input = {
      host,
      environment,
      requests: { [profile.skillId]: reqSpec },
    };

    if (mode === 'check') {
      const pre = await dispatchFn(root, { ...runPlan, action: 'preflight' }, { input: reqInput });
      if (Array.isArray(pre)) throw Error('预检返回格式异常');
      const row = pre.rows[0];
      const valid = row?.validation?.valid ?? null;
      const blockedRow = row?.status === 'BLOCKED';
      const failedRow = row?.status === 'FAIL' || valid === false;
      const status = blockedRow ? 'BLOCKED' : failedRow ? 'FAIL' : 'RECORDED';
      const issues: string[] = [];
      if (row?.reason && (blockedRow || failedRow)) issues.push(row.reason);
      if (row?.validation?.missingKeys?.length)
        issues.push('缺少必填项：' + row.validation.missingKeys.join('、'));
      if (row?.validation?.invalidKeys?.length)
        issues.push('参数格式有误：' + row.validation.invalidKeys.join('、'));
      if (row?.validation?.ignoredKeys?.length)
        issues.push('以下参数可能不会生效：' + row.validation.ignoredKeys.join('、'));
      return {
        mode: 'check' as const,
        caseId: caseMeta.id,
        caseLabel: caseMeta.label,
        caseKind: caseMeta.kind,
        status,
        skill: profile.name,
        skillId: profile.skillId,
        version: liveItem.version,
        device,
        environment,
        browserId: browserId ?? 'auto',
        ...(browserName ? { browserName } : {}),
        preflightPassed: valid === true,
        valid,
        batch: pre.batch,
        autoFilled: {
          usedArtifacts: filled.usedArtifacts,
          branches: filled.branches,
          generatedFiles: filled.generatedFiles,
          missingArtifacts: filled.missingArtifacts.map((m) => m.producer?.label ?? m.type),
          ...(filled.unfilledRequired?.length ? { unfilledRequired: filled.unfilledRequired } : {}),
          upstreamRan,
          upstreamHints,
        },
        issues,
        summary: blockedRow
          ? `${profile.name}（${liveItem.version}，${environment}）预检受阻`
          : valid === true
            ? `${profile.name}（${liveItem.version}，${environment}）预检通过`
            : valid === false
              ? `${profile.name}（${liveItem.version}，${environment}）预检未通过`
              : `${profile.name}（${liveItem.version}，${environment}）已完成表单校验，部分字段需客户端实测`,
      };
    }

    let collected: Report | undefined;
    if (enqueue) {
      const result = { ...stop('待提交'), status: 'PENDING' as const, issues: [] as string[] };
      pending.set(skillKey, { spec: reqSpec, result });
      return result;
    }
    const submitAction = isMonitor ? 'submit' : 'wait';
    // 本次执行按任务号关联明细，批次汇总仅引用证据文件。
    const details = new Map<string,Record<string,unknown[]>>();
    const duplicateWorks = new Map<string, unknown[]>();
    const batch = await dispatchFn(
      root,
      { ...runPlan, action: submitAction },
      { input: reqInput, onEvidence: (r) => { collected = r; } },
      { hooks: {
        onRawRows: (uid, rows) => { details.set(uid, rows); },
        onSphRows: (uid, rows) => { details.set(uid, rows); },
        onSphDuplicateWorks: (uid, rows) => { duplicateWorks.set(uid, rows); },
      } },
    );
    if (Array.isArray(batch)) throw Error('执行返回格式异常');
    let row = batch.rows[0];
    let task = row?.tasks?.[0];
    const taskUid = row?.knownIds?.[0] ?? row?.taskUid ?? task?.taskUid;
    let terminal = row?.rawStatus ?? row?.state ?? task?.outcome;
    let monitorRunning = false;
    if (isNeg && (row?.status === 'BLOCKED' || [row?.code, row?.queryCode].some(code =>
      code && ['LOGIN_REQUIRED', 'NOT_PURCHASED', 'SKILL_NOT_READY', 'PROFILE_REQUIRED',
        'MAIN_UNAVAILABLE', 'CLIENT_READ_FAILED', 'CLIENT_NETWORK_ERROR', 'ACCOUNT_CHANGED'].includes(code)))) {
      return { ...stop(row.reason || '前置条件不满足，无法验证负向用例'), code: row.code ?? row.queryCode, batch: batch.batch, taskUid };
    }

    if (isMonitor && row?.submission === 'accepted' && taskUid) {
      terminal = 'accepted';
      try {
        const prog = await dispatchFn(root, { ...runPlan, action: 'progress', latest: true }, { id: batch.batch });
        if (!Array.isArray(prog) && prog.rows[0]) {
          row = prog.rows[0];
          task = row.tasks?.[0];
          terminal = row?.rawStatus ?? row?.state ?? task?.outcome ?? 'accepted';
          monitorRunning = terminal === 'running' && !row.queryCode && row.status === 'RECORDED' &&
            (task?.taskUid ?? row.taskUid ?? row.knownIds?.[0]) === taskUid;
        }
      } catch {
        // 受理回执不能替代进度，本次仍按未核实处理。
        terminal = 'accepted';
      }
    }

    // 所有正向 --auto --run 提交统一留存轻量私有快照，供续跑与回溯，不写单技能 if
    if (!isNeg && batch.batch) {
      try {
        const snapDir = resolve(root, 'data/private/link-qa/auto-submissions');
        mkdirSync(snapDir, { recursive: true });
        writeFileSync(
          resolve(snapDir, `${batch.batch}.json`),
          JSON.stringify(
            {
              batch: batch.batch,
              taskUid,
              skillId: profile.skillId,
              skill: profile.name,
              device,
              host,
              environment,
              version: liveItem.version,
              createdAt: new Date().toISOString(),
              submittedParams: filled.params,
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
      } catch {
        // 私有快照写入失败不影响主流程回报
      }
    }

    const verification = verifyFn({
      skillId: profile.skillId,
      skillName: profile.name,
      host,
      taskUid,
      expectedGeneration: task?.expectedGeneration,
      actualGeneration: collected?.generation ?? task?.generation,
      terminal,
      mode: isNeg ? 'negative' : 'normal',
      monitorRunning,
      submittedParams: filled.params,
      counts: row?.counts ?? task?.counts,
      rows: (taskUid && details.get(taskUid)) || extractEvidenceRows(collected),
      errorMessage:
        (typeof row?.raw?.errorMessage === 'string' ? row.raw.errorMessage : undefined) ??
        (typeof row?.raw?.message === 'string' ? row.raw.message : undefined) ??
        (row?.status === 'BLOCKED' ? row?.reason : undefined),
      rejected:
        row?.submission === 'rejected' ||
        row?.code === 'CLIENT_REJECTED' ||
        row?.code === 'VALIDATION_FAILED',
    });

    const detail = taskUid ? details.get(taskUid) : undefined;
    const completed = !isNeg && !isMonitor && terminal === 'completed' && !!taskUid;
    // 基于数据结构而非硬编码 skillId：含 accounts+moments 数组时自动逐条核对 publication 并回流活水池
    const isMomentsPayload = !isNeg && Array.isArray(filled.params.moments) && Array.isArray(filled.params.accounts);
    if (isMomentsPayload && terminal === 'completed') {
      const pubRows = ((detail ?? extractEvidenceRows(collected))?.publication) as any[] | undefined;
      const mCheck = checkMomentsBatch(
        { accounts: filled.params.accounts, moments: filled.params.moments },
        pubRows,
      );
      if (mCheck.failures.length) {
        verification.issues.push(...mCheck.failures);
        verification.verdict = 'FAIL';
        verification.summary = mCheck.failures.slice(0, 3).join('；');
      } else if (mCheck.ambiguous.length && verification.verdict === 'PASS') {
        verification.missingEvidence.push(...mCheck.ambiguous);
        verification.verdict = 'UNVERIFIED';
        verification.summary = mCheck.ambiguous.slice(0, 3).join('；');
      } else if (taskUid && mCheck.doneCount > 0 && verification.verdict !== 'FAIL') {
        recordPublishedMoments(root, {
          taskUid,
          batch: batch.batch,
          device,
          environment,
          accounts: filled.params.accounts,
          moments: filled.params.moments,
          skillId: profile.skillId,
        });
      }
    }
    if (completed && profile.platform === '视频号' && verification.verdict !== 'FAIL') {
      const {checkSph} = await import('./sph.ts');
      const slug = profile.skillId.split('.').pop()!;
      const rows = (detail?.custom ?? []) as Record<string,any>[];
      const sources = detail && duplicateWorks.has(taskUid)
        ? { ...detail, video: [...(detail.video ?? []), ...duplicateWorks.get(taskUid)!] } : detail;
      const checked = sources && checkSph(slug,filled.params,sources);
      const problems = checked?.failures ?? [];
      let missing = !rows.length ? '缺少本轮有效结果明细' : '';
      if (slug==='sph-author' && (!sources?.video?.length || sources.video.some(v=>!(v as any)?.author_url)))
        missing='缺少作品发布者归属证据';
      if (slug==='sph-action') {
        const check = checkSocialOutcome({ skillId: profile.skillId, params: filled.params, tables: detail ?? {}, actionKey });
        problems.push(...check.failures);
        if (checked && 'missingReceipts' in checked && checked.missingReceipts?.length)
          missing = checked.missingReceipts.join('、');
        if (rows.some(r => !(r.user_id || r.unique_id || r.user_key || r.author_url || r.target_url || r.uid)))
          missing = '缺少互动对象身份';
      }
      if (slug==='sph-user' && rows.some(r=>!(r.user_id || r.unique_id || r.user_key || r.author_url))) missing='缺少用户身份';
      if (slug==='sph-keyword' && !sources?.video?.length) missing='缺少本轮作品来源';
      if (problems.length) {
        verification.issues.push(...problems);
        verification.verdict='FAIL';
        verification.summary=problems.join('、');
      } else if (missing) {
        verification.missingEvidence.push(missing);
        verification.verdict='UNVERIFIED';
        verification.summary=missing;
      }
    } else if (completed && detail && (profile.platform === '抖音' || profile.platform === '小红书') && verification.verdict !== 'FAIL') {
      const socialCheck = checkSocialOutcome({
        skillId: profile.skillId,
        params: filled.params,
        tables: detail,
        actionKey,
      });
      if (socialCheck.failures.length) {
        verification.issues.push(...socialCheck.failures);
        verification.verdict = 'FAIL';
        verification.summary = socialCheck.failures.join('、');
      }
    }
    if (completed && observe && taskUid && verification.verdict !== 'FAIL') {
      observe(taskUid, detail ?? {}, filled.params);
    }
    const cachedArtifacts = completed && verification.verdict !== 'FAIL' && !caseMeta.id.startsWith('compare-')
      ? cacheOutputs(profile, taskUid, collected, detail, caseMeta.kind==='baseline' && verification.verdict==='PASS')
      : !isNeg && isMonitor && taskUid ? cacheOutputs(profile, taskUid, undefined) : [];

    return {
      mode: 'run' as const,
      caseId: caseMeta.id,
      caseLabel: caseMeta.label,
      caseKind: caseMeta.kind,
      status: row?.status === 'BLOCKED' && !taskUid ? 'BLOCKED' : verification.verdict,
      verdict: verification.verdict,
      summary: verification.summary,
      issues: verification.issues,
      missingEvidence: verification.missingEvidence,
      checks: verification.checks,
      skill: profile.name,
      skillId: profile.skillId,
      version: liveItem.version,
      device,
      environment,
      browserId: browserId ?? 'auto',
      ...(browserName ? { browserName } : {}),
      batch: batch.batch,
      taskUid,
      terminal,
      cachedArtifacts,
      autoFilled: {
        usedArtifacts: filled.usedArtifacts,
        branches: filled.branches,
        generatedFiles: filled.generatedFiles,
        missingArtifacts: filled.missingArtifacts.map((m) => m.producer?.label ?? m.type),
        ...(filled.unfilledRequired?.length ? { unfilledRequired: filled.unfilledRequired } : {}),
        upstreamRan,
        upstreamHints,
      },
    };
  };

  if (!isBatch) {
    const key = keys[0];
    const profile = profileFor(key, registry);
    const item = formItems.find((x: any) => x.skillId === profile.skillId) as any;
    if (!item || !('form' in item) || !Array.isArray(item.form)) {
      return blocked(item?.code ? '读取技能表单受阻：' + item.code : '未读取到技能实时表单', {
        skill: profile.name,
        skillId: profile.skillId,
      });
    }
    const single = await executeOneCase(
      key,
      { version: item.version, form: item.form, input_schema: item.input_schema },
      { id: negative ? 'negative' : 'baseline', label: negative ? '负向异常边界' : '主路径基线', kind: negative ? 'negative' : 'baseline' },
      { mode: negative ? 'negative' : 'normal' },
    );
    return single;
  }

  const skillReports: any[] = [];
  const totals = {
    skills: keys.length,
    cases: 0,
    PASS: 0,
    FAIL: 0,
    RECORDED: 0,
    UNVERIFIED: 0,
    BLOCKED: 0,
    NOT_PURCHASED: 0,
    SKILL_NOT_READY: 0,
    monitorStarted: 0,
  };

  for (const key of keys) {
    const profile = profileFor(key, registry);
    const item = formItems.find((x: any) => x.skillId === profile.skillId) as any;
    const layer = skillTier(profile) === 0 ? '上游采集' : skillTier(profile) === 2 ? '持续监控' : '下游执行';
    if (!item || !('form' in item) || !Array.isArray(item.form)) {
      const code = item?.code || 'FORM_MISSING';
      if (code === 'NOT_PURCHASED') totals.NOT_PURCHASED++;
      else if (code === 'SKILL_NOT_READY') totals.SKILL_NOT_READY++;
      totals.BLOCKED++;
      skillReports.push({
        skill: profile.name,
        skillId: profile.skillId,
        layer,
        status: 'BLOCKED',
        code,
        reason:
          code === 'NOT_PURCHASED'
            ? '当前账号未购买该技能，已跳过并继续其余技能'
            : code === 'SKILL_NOT_READY'
              ? '当前机器技能包尚未就绪，已跳过并继续其余技能'
              : `未读取到实时表单（${code}）`,
        cases: [],
      });
      continue;
    }

    const resolveGuideCard = (p: Profile): string | undefined => {
      const slugCard = resolve(root, 'docs/qa-kb/cards', `${p.slug}.md`);
      if (existsSync(slugCard)) return `docs/qa-kb/cards/${p.slug}.md`;
      const platMap: Record<string, string> = { 抖音: 'douyin.md', 小红书: 'xhs.md', 视频号: 'sph.md', 微信: 'wechat.md' };
      const platFile = platMap[p.platform];
      if (platFile && existsSync(resolve(root, 'docs/qa-kb/cards', platFile))) return `docs/qa-kb/cards/${platFile}`;
      return undefined;
    };

    // 默认只跑主路径时传 onlyBaseline=true，只给 baseline 备料，不提前给全部分支和负向造表浪费时间。
    const onlyBaseline = !full && mode !== 'plan' && !negative;
    const derived = deriveFn({
      root,
      runId,
      skillId: profile.skillId,
      device: device as 'local' | 'test-pc',
      environment,
      rawForm: item.form,
      inputSchema: item.input_schema,
      baseOverrides: sharedAutoOvr(profile),
      ...(onlyBaseline ? { onlyBaseline: true } : {}),
    });
    const selectedCases = negative
      ? derived.filter(c => c.kind === 'negative')
      : full || mode === 'plan'
        ? derived
        : [derived.find((c) => c.kind === 'baseline') ?? derived[0]].filter(Boolean);

    if (mode === 'plan') {
      const guideCard = resolveGuideCard(profile);
      totals.cases += selectedCases.length;
      skillReports.push({
        skill: profile.name,
        skillId: profile.skillId,
        version: item.version,
        layer,
        ...(guideCard ? { guideCard } : {}),
        status: 'PLANNED',
        cases: selectedCases.map((c) => ({
          id: c.id,
          label: c.label,
          kind: c.kind,
          usedArtifacts: c.filled.usedArtifacts,
          missingArtifacts: c.filled.missingArtifacts.map((m) => m.producer?.label ?? m.type),
          ...(c.filled.unfilledRequired?.length ? { unfilledRequired: c.filled.unfilledRequired } : {}),
          branches: c.filled.branches,
        })),
      });
      continue;
    }

    const caseResults: any[] = [];
    const compare = full && mode === 'run' && /^com\.(wanfan|worker3)\.(sph|dy|xhs)-(keyword|author|video)$/.test(profile.skillId);
    const fields = compare ? parseLiveForm(item.form) : [];
    const filters = [
      { label: /触发词/, column: 'comment', altCols: ['comment', 'content'], exclude: false },
      { label: /昵称屏蔽词/, column: 'nick_name', altCols: ['nick_name', 'nickname'], exclude: true },
      { label: /评论屏蔽词/, column: 'comment', altCols: ['comment', 'content'], exclude: true },
      { label: /IP属地/, column: 'ip_label', altCols: ['ip_label', 'ip_location', 'ip'], exclude: false },
    ].flatMap((rule) => {
      const field = fields.find((f) => rule.label.test(f.label) && !f.required);
      return field ? [{ ...rule, field, displayLabel: field.label }] : [];
    });
    const dedup = fields.find((f) => /去重/.test(f.label) && f.type === 'switch');
    const probes = new Map<string, { source: string; rule: typeof filters[number]; word: string }>();
    for (const c of selectedCases) {
      let linkSource: string | undefined;
      if (mode === 'run' && c.kind !== 'negative' && (matched.platform === '视频号' || matched.platform === '抖音' || matched.platform === '小红书')) {
        const platKey = platformKeyOf(profile.platform);
        const link = parseLiveForm(item.form).find(
          (f) => f.required && (!profile.skillId.endsWith('-action') || Object.hasOwn(c.filled.params, f.key)) &&
            ['input-list', 'text-list', 'text'].includes(f.type) && /作者|博主|主页|视频|作品|笔记/.test(f.label) && /链接/.test(f.label),
        );
        if (link && platKey) {
          const isAuthorLink = /作者|博主|主页/.test(link.label) || profile.slug === 'xhs-action' ||
            (profile.slug === 'dy-action' && (!actionsArg || actionsArg.includes('follow') || actionsArg.includes('msg')));
          const art = platKey === 'sph'
            ? (isAuthorLink ? 'sph_author_url' : 'sph_work_url')
            : platKey === 'douyin'
              ? (isAuthorLink ? 'douyin_author_url' : 'douyin_work_url')
              : (isAuthorLink ? 'xhs_author_url' : 'xhs_note_url');
          const current = currentLinks.get(art);
          if (current) {
            linkSource = current.uid;
            c.filled.params[link.key] = link.type === 'text' ? current.urls[0] : current.urls.slice(0, 1);
            c.filled.missingArtifacts = c.filled.missingArtifacts.filter((m) => m.type !== art);
          } else if (!enqueue && matched.platform === '视频号' && link.type === 'input-list') {
            caseResults.push({ caseId: c.id, status: 'BLOCKED', summary: '本轮上游未产出可验证链接' });
            totals.cases++; totals.BLOCKED++;
            continue;
          }
        }
      }
      const baseline = compare && c.kind === 'baseline';
      const probe = probes.get(c.id);
      if (baseline) {
        for (const field of fields.filter((f) => !f.required && f.label.includes('屏蔽词'))) delete c.filled.params[field.key];
        for (const { field } of filters) delete c.filled.params[field.key];
        if (dedup) delete c.filled.params[dedup.key];
      }
      let outcome: string | undefined;
      const followups: DerivedTestCase[] = [];
      const res = await executeOneCase(
        key,
        { version: item.version, form: item.form, input_schema: item.input_schema },
        { id: c.id, label: c.label, kind: c.kind },
        c.overrides,
        c.filled,
        (uid, tables, params) => {
          const rawList = tables.custom ?? tables.comments ?? tables.xhs_author_comments ?? tables.xhs_video_comments ?? [];
          const rows = (Array.isArray(rawList) ? rawList : []).filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
          if (probe) {
            const { rule, word } = probe;
            const values = rows.map((r) => {
              // 精准笔记也保留仅靠手机号或微信号命中的线索。
              if (profile.slug === 'xhs-video' && rule.column === 'comment' && !rule.exclude &&
                  ([r.phone, r.wechat].some(v => String(v ?? '').trim()) ||
                   ['手机号线索','微信号线索',word.toLowerCase()].includes(String(r.matched_word ?? '').trim().toLowerCase())))
                return word;
              return rule.altCols.map((col) => r[col]).find((v) => typeof v === 'string' && v.trim());
            });
            if (values.some((v) => typeof v === 'string' && v.toLowerCase().includes(word.toLowerCase()) === rule.exclude))
              outcome = '结果违反' + rule.displayLabel + '条件';
            else if (values.length && values.every((v) => typeof v === 'string' && v.trim())) outcome = '符合';
            return;
          }
          if (!baseline || !dedup) return;
          // 各分支独立使用同一基准，避免上一轮筛选改变下一轮样本。
          for (const rule of filters) {
            const { field, altCols } = rule;
            const value = rows.map((r) => altCols.map((col) => r[col]).find((v) => typeof v === 'string' && v.trim())).find((v) => typeof v === 'string');
            if (typeof value !== 'string') continue;
            const word = field.options?.length
              ? field.options.find((o) => typeof o.value === 'string' && o.value && value.includes(o.value))?.value
              : Array.from(value.trim()).slice(0, 6).join('');
            if (typeof word !== 'string' || !word) continue;
            const id = 'compare-' + field.key;
            probes.set(id, { source: uid, rule, word });
            const next = { ...params, [dedup.key]: false, [field.key]: [word] };
            for (const dep of field.when ?? []) if (typeof dep.key === 'string' && dep.value !== undefined) next[dep.key] = dep.value;
            followups.push({ ...c, id, kind: 'branch', label: '本轮对照 · ' + rule.displayLabel,
              filled: { ...c.filled, params: next } });
          }
        },
      );
      if (baseline && (res.status === 'PASS' || res.status === 'UNVERIFIED')) {
        selectedCases.push(...followups);
        if (!followups.length || followups.length < filters.length)
          Object.assign(res,{status:'UNVERIFIED',verdict:'UNVERIFIED',summary:'基准采集完成，缺少部分筛选对照样本或表单条件'});
      }
      if (probe) {
        Object.assign(res,{sourceTaskUid:probe.source});
        if (outcome && outcome !== '符合')
          Object.assign(res,{status:'FAIL',verdict:'FAIL',summary:outcome,issues:[...('issues' in res ? res.issues ?? [] : []),outcome]});
        else if (outcome === '符合' && probe.rule.exclude && res.status === 'PASS')
          Object.assign(res,{status:'UNVERIFIED',verdict:'UNVERIFIED',summary:'结果未含屏蔽词，缺少该候选再次出现的证据'});
        else if (!outcome && res.status === 'PASS')
          Object.assign(res,{status:'UNVERIFIED',verdict:'UNVERIFIED',summary:'缺少可核对的筛选结果'});
      }
      if (linkSource) Object.assign(res,{linkSourceTaskUid:linkSource});
      caseResults.push(res);
      totals.cases++;
      if (res.status in totals) (totals as any)[res.status]++;
      if (
        mode === 'run' &&
        isMonitorSkill(profile) &&
        c.kind !== 'negative' &&
        (res.status === 'PASS' ||
          (res.status === 'UNVERIFIED' && (res as { terminal?: string }).terminal === 'running'))
      )
        totals.monitorStarted++;
    }
    const skillStatus = caseResults.some((r) => r.status === 'FAIL')
      ? 'FAIL'
      : caseResults.some((r) => r.status === 'BLOCKED')
        ? 'BLOCKED'
        : caseResults.some((r) => r.status === 'UNVERIFIED')
          ? 'UNVERIFIED'
          : mode === 'check' || enqueue
            ? 'RECORDED'
            : 'PASS';
    skillReports.push({
      skill: profile.name,
      skillId: profile.skillId,
      version: item.version,
      layer,
      status: skillStatus,
      cases: caseResults,
    });
  }

  let batchId: string | undefined;
  if (pending.size) {
    const skills = [...pending.keys()];
    const requests = Object.fromEntries(skills.map(key => [profileFor(key, registry).skillId, pending.get(key)!.spec]));
    const batch = await dispatchFn(root, { ...fetchPlan, action: 'submit', skills },
      { input: { host, environment, requests } });
    if (Array.isArray(batch)) throw Error('提交返回格式异常');
    batchId = batch.batch;
    const submissions = skills.map(key => {
      const { spec, result } = pending.get(key)!;
      const { skillId, name } = profileFor(key, registry);
      const row = batch.rows.find(r => r.skillId === skillId);
      const taskUid = row?.knownIds?.[0] ?? row?.taskUid;
      const status = row?.status === 'BLOCKED' || row?.status === 'FAIL' ? row.status
        : row?.submission === 'accepted' && taskUid ? 'RECORDED' : 'UNVERIFIED';
      const summary = status === 'RECORDED' ? '已受理，尚未验收' : row?.reason ?? '未取得明确回执，请按原批次查询';
      Object.assign(result, { batch: batchId, status, summary, taskUid, taskIds: row?.knownIds,
        operationId: row?.operationId, code: row?.code, issues: status === 'RECORDED' ? [] : [summary] });
      skillReports.find(r => r.skillId === skillId).status = status;
      totals[status]++;
      return { skillId, skill: name, version: spec.version, taskUid, status, submittedParams: spec.params };
    });
    try {
      const dir = resolve(root, 'data/private/link-qa/auto-submissions');
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, batchId + '.json'), JSON.stringify({
        batch: batchId, device, host, environment, createdAt: new Date().toISOString(), submissions,
      }, null, 2) + '\n', 'utf8');
    } catch {
      // 回执已落盘，快照失败不能重发。
    }
  }

  const reportDir = resolve(root, 'reports/e2e/auto-runs');
  mkdirSync(reportDir, { recursive: true });
  const reportFile = resolve(reportDir, `${runId}.json`);
  const overallStatus =
    mode === 'plan'
      ? 'RECORDED'
      : totals.FAIL > 0
        ? 'FAIL'
        : totals.BLOCKED > 0
          ? 'BLOCKED'
          : totals.UNVERIFIED > 0
            ? 'UNVERIFIED'
            : mode === 'check' || enqueue
              ? 'RECORDED'
              : 'PASS';
  const targetLabel =
    matched.platform ??
    (keys.length > 1 ? `已选 ${keys.length} 个技能` : profileFor(keys[0], registry).name);
  const skippedSuffix = disabledSkipped.length
    ? ` 已按配置禁用并跳过 ${disabledSkipped.length} 个技能：${disabledSkipped.map((s) => s.skill).join('、')}。`
    : '';
  const summaryText = (enqueue
    ? `${targetLabel}（${device}，${environment}）共 ${totals.skills} 个技能，已受理 ${totals.RECORDED}、受阻 ${totals.BLOCKED}、回执未核实 ${totals.UNVERIFIED}、失败 ${totals.FAIL}。未等待执行结果。`
    : mode === 'plan'
      ? `${targetLabel}（${device}，${environment}）已生成测试方案：${totals.skills} 个技能（跳过未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}），共派生 ${totals.cases} 组测试方法。`
      : mode === 'check'
        ? `${targetLabel}（${device}，${environment}）预检汇总：共 ${totals.skills} 个技能/${totals.cases} 组用例，正常 ${totals.RECORDED}、失败 ${totals.FAIL}、受阻 ${totals.BLOCKED}（未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}）。`
        : `${targetLabel}（${device}，${environment}）实跑汇总：共 ${totals.skills} 个技能/${totals.cases} 组用例，通过 ${totals.PASS}（含监控已启动 ${totals.monitorStarted}）、失败 ${totals.FAIL}、未核实 ${totals.UNVERIFIED}、受阻 ${totals.BLOCKED}（未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}）。`) + skippedSuffix;

  const totalMs = Date.now() - autoStartAt;
  const payload = {
    mode,
    status: overallStatus,
    ...(batchId ? { batch: batchId } : {}),
    platform: matched.platform,
    device,
    host,
    environment,
    browserId: browserId ?? 'auto',
    ...(browserName ? { browserName } : {}),
    full,
    totals,
    timingMs: {
      formsMs,
      execMs: Math.max(0, totalMs - formsMs),
      totalMs,
    },
    ...(disabledSkipped.length ? { disabledSkipped } : {}),
    summary: summaryText,
    report: reportFile,
    skills: skillReports,
  };
  writeFileSync(reportFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

