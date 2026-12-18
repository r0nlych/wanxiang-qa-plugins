// 只允许固定的判定文案和非敏感统计进入报告，绝不展开原始回执、异常、账号或文件内容。
import { existsSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';

export type Verdict = 'RECORDED' | 'PASS' | 'FAIL' | 'BLOCKED' | 'UNVERIFIED';
export type Mode =
  'selftest' | 'offline' | 'data' | 'verify' | 'live' | 'simulation' | 'invalid' | 'plan';
export const labels = {
  RECORDED: '已记录',
  PASS: '通过',
  FAIL: '失败',
  BLOCKED: '阻塞',
  UNVERIFIED: '未验证',
};
export type Check = {
  status: Verdict;
  reason: string;
  videos?: number;
  customers?: number;
  checks?: number;
  files?: number;
  failed?: number;
  applications?: number;
};
export type Profile = {
  platform: string;
  category: string;
  aliases?: string[];
  negative?: { sample: () => Record<string, unknown>; expected: string };
  tests: string[];
  revision?: boolean;
  workspaceData?: boolean;
  prepare: (root?: string) => { check: Check; data?: unknown };
  offline: (root: string, out: string, revision: string) => Check & { version?: string };
  name: string;
  slug: string;
  skillId: string;
  versions: readonly string[];
  quick?: Record<string, unknown>;
  resource: 'browser' | 'wechat' | 'local' | 'video';
  tables: string[];
  expectations?: string[];
  selfCheck?: () => Check;
  scenario?: import('../../market-v2/registry.ts').Scenario;
};
export type Target = { host: string; taskUid: string; generation: number };
export const safeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value) && !/^\d{11}$/.test(value);
export const validGeneration = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0;
// 保留原维护仓的工作目录。独立安装时将用户数据放到插件缓存以外。
export function isWorkspace(dir: string) {
  const file = resolve(dir, 'package.json');
  return existsSync(resolve(dir, 'plugins/wanxiang-link-qa/build.py')) && existsSync(file)
    && JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).name === 'worker3-tests';
}
export function project() {
  const env = process.env.WANXIANG_QA_ROOT;
  if (env && !isAbsolute(env)) throw Error('请指定 WANXIANG_QA_ROOT 绝对路径');
  if (!env) {
    for (let d = process.cwd(); ; d = dirname(d)) {
      for (const candidate of [d, resolve(d, 'worker3-tests')])
        if (isWorkspace(candidate)) return realpathSync(candidate);
      if (dirname(d) === d) break;
    }
  }
  const dir = env || resolve(homedir(), '.wanxiang-link-qa');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return realpathSync(dir);
}
// 独立安装只自检分发样本，源码比对必须在维护仓进行。
export function offlineCheck(p: Profile, root: string, dir: string, revision: string): Check & {version?: string} {
  if (isWorkspace(root)) return p.offline(root, dir, revision);
  const check = p.selfCheck?.();
  if (check && check.status !== 'PASS') return check;
  return {status: 'RECORDED', reason: check ? '已自检内置样本，未比对源码、未执行产品'
    : '仅记录本地离线资料，未比对源码、未执行产品'};
}
const expected: Record<string, string> = {
  只读预检: '只检查参数，不提交任务',
  请求准备: '在授权前记录操作号和最终请求摘要',
  执行前检查: '本轮目标、技能和请求已绑定',
  提交: '一次提交，保留全部回执及其任务号',
  等待终态: '同机同任务取得明确终态和代次',
  收集证据: '记录同一任务的结果和证据缺口',
  指定报告复核: '目标、任务、代次及业务证据一致',
  离线备数: '样本完整可读且仅供离线',
  插件自检: '全部合成断言通过',
  备数: '生成完整样本且不提交',
  离线检查: '所选版本的离线检查通过',
};
export function record(profile: Profile, mode: Mode) {
  const start = Date.now(),
    batch = randomUUID(),
    steps: { stage: string; expected: string; status: Verdict; reason: string; ms: number }[] = [];
  const identity: {
    installation?: import('./controlled.ts').Installation;
    raw?: Record<string, unknown>;
    evidence?: unknown;
    tasks?: TaskEvidence[];
    expectedError?: string;
    host?: string;
    accountContext?: string;
    version?: string;
    resultKinds?: string[];
    platformLogin?: 'unverified' | 'confirmed' | 'required';
    waitReason?: string;
    rawStatus?: string;
    operationId?: string;
    intent?: 'normal' | 'negative' | 'preflight';
    taskIds?: string[];
    rejectedBy?: 'mcp' | 'client';
    code?: string;
    outcome?: string;
    validation?: {
      valid: boolean | null;
      missingKeys: string[];
      invalidKeys: string[];
      ignoredKeys: string[];
      uncheckedKeys: string[];
      uncertainIntegerKeys: string[];
      truncatedKeys?: string[];
    };
    taskUid?: string;
    generation?: number;
  } = {};
  const counts: Record<string, number> = {};
  let last = start;
  function step(stage: string, check: Check) {
    const now = Date.now();
    steps.push({
      stage,
      expected:
        identity.intent === 'negative' && stage === '提交'
          ? '客户端拒绝指定异常字段，未创建任务'
          : (expected[stage] ?? '具备本地检查条件'),
      status: check.status,
      reason: check.reason,
      ms: now - last,
    });
    last = now;
    for (const key of [
      'videos',
      'customers',
      'checks',
      'files',
      'failed',
      'applications',
    ] as const) {
      const value = check[key];
      if (validGeneration(value)) counts[key] = value;
    }
  }
  function result() {
    const status: Verdict = steps.some((s) => s.status === 'FAIL')
      ? 'FAIL'
      : steps.some((s) => s.status === 'BLOCKED')
        ? 'BLOCKED'
        : !steps.length || steps.some((s) => s.status === 'UNVERIFIED')
          ? 'UNVERIFIED'
          : steps.some((s) => s.status === 'RECORDED')
            ? 'RECORDED'
            : 'PASS';
    return {
      schema: 2,
      expectations:
        profile.expectations ??
        (profile.scenario ? [profile.scenario.goal, ...profile.scenario.checks] : []),
      batch,
      mode,
      skill: profile.name,
      skillId: profile.skillId,
      source: hostname(),
      ...identity,
      startedAt: new Date(start).toISOString(),
      endedAt: new Date().toISOString(),
      elapsedMs: Date.now() - start,
      status,
      counts,
      steps,
    };
  }
  return { identity, step, result, counts };
}
export type Report = ReturnType<ReturnType<typeof record>['result']>;
export function folder(root: string, profile: Profile, batch: string) {
  if (!/^[a-z0-9-]+$/.test(profile.slug) || !safeId(batch) || batch === '.' || batch === '..')
    throw Error();
  let dir = realpathSync(root);
  for (const part of ['reports', 'e2e', profile.slug, batch]) {
    dir = resolve(dir, part);
    if (part === batch || !existsSync(dir)) mkdirSync(dir);
    if (realpathSync(dir) !== dir) throw Error('报告目录存在重定向');
  }
  return dir;
}
// 记录 JSON 证据，不生成业务通过率或最终报告。
export function save(dir: string, r: Report) {
  writeFileSync(resolve(dir, 'report.json'), JSON.stringify(r, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
}
export type TaskEvidence = {
  expectedGeneration?: number;
  taskUid: string;
  generation?: number;
  outcome?: string;
  rawStatus?: string;
  waitReason?: string;
  raw?: Record<string, unknown>;
  counts: Record<string, number>;
  evidence?: unknown;
  elapsedMs: number;
  file?: string;
  status: Verdict;
};
const salt = randomUUID();
function mask(value: string) {
  return value
    .replace(
      /(bearer\s+|(?:password|token|secret|cookie|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi,
      '$1***',
    )
    .replace(
      /https?:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.\w+|wxid_[\w-]+|(?<!\d)1[3-9]\d{9}(?!\d)/gi,
      '[已脱敏]',
    );
}
// 状态和错误保留原值，敏感内容除外。业务行的文本用同次可比的匿名标记代替。
export function rawReply(r: any) {
  const fields = [
    'ok',
    'outcome',
    'code',
    'message',
    'rejectedBy',
    'operationId',
    'expectedCount',
    'taskIds',
    'status',
    'waitReason',
    'error',
    'errorCode',
    'errorMessage',
    'errors',
    'details',
    'reason',
    'field',
    'detail',
    'nameOfField',
    'taskStatuses',
    'taskUid',
    'skillId',
    'skillVersion',
    'version',
    'generation',
    'finished',
    'total',
    'complete',
    'progress',
    'rawStatuses',
    'valid',
    'missingKeys',
    'invalidKeys',
    'uncheckedKeys',
    'ignoredKeys',
    'truncatedKeys',
    'uncertainIntegerKeys',
  ];
  const clean = (v: any): unknown =>
    typeof v === 'string'
      ? mask(v)
      : Array.isArray(v)
        ? v.map(clean)
        : v && typeof v === 'object'
          ? pick(v)
          : v;
  function pick(o: any): Record<string, unknown> {
    return Object.fromEntries(
      fields.filter((k) => o?.[k] !== undefined).map((k) => [k, clean(o[k])]),
    );
  }
  return { ...pick(r), ...(r?.data ? { data: pick(r.data) } : {}) };
}
export function redactRows(value: any, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => redactRows(v, key));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactRows(v, k)]));
  if (value == null || typeof value === 'boolean') return value;
  if (
    typeof value === 'number' &&
    !/phone|mobile|wechat|account|uid|(^|_)id$/i.test(key) &&
    !/^\d{11}$/.test(String(value))
  )
    return value;
  if (
    typeof value === 'string' &&
    /^(status|state|kind|code|type|round)$/i.test(key) &&
    safeId(value)
  )
    return value;
  return '#' + createHmac('sha256', salt).update(String(value)).digest('hex').slice(0, 16);
}
export function inspectEvidence(
  p: Profile,
  e: any,
  host: string,
  taskUid: string,
  generation: number,
) {
  const r = record(p, 'verify');
  Object.assign(r.identity, { host, taskUid, generation });
  const actual = e?.generation ?? e?.proof?.summary?.generation;
  if (
    !safeId(host) ||
    !safeId(taskUid) ||
    !validGeneration(generation) ||
    e?.host !== host ||
    e?.taskUid !== taskUid ||
    e?.skillId !== p.skillId ||
    actual !== generation ||
    (e.proof?.summary?.generation !== undefined && e.proof.summary.generation !== generation) ||
    (e.version !== undefined && (typeof e.version !== 'string' || !e.version.trim())) ||
    (e.version !== undefined && e.snapshotVersion !== undefined && e.snapshotVersion !== e.version)
  ) {
    r.step('指定报告复核', { status: 'UNVERIFIED', reason: '证据目标、版本或代次不明，未关联' });
  } else {
    r.identity.version = e.version;
    r.identity.evidence = redactRows(e);
    r.step('指定报告复核', {
      status: 'RECORDED',
      reason: '已提取指定轮次的脱敏证据，交由 Agent 分析',
    });
  }
  return r.result();
}
