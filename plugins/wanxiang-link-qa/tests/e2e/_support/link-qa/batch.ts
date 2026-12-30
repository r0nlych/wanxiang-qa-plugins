// 批次保留回执字段和后续只读核验，提交参数只记录指纹，业务明细单独保存。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostname } from 'node:os';
import { folder, labels, record, safeHost, safeId, save, type Report, type Profile } from './report.ts';
import { profiles } from './profiles.ts';
import type { Plan } from './route.ts';

export type Item = {
  ordinal?: number;
  inputSource?: 'built-in' | 'offline-only';
  sampleCase?: string;
  paramsSha256?: string;
  key: string;
  operationId: string;
  initial?: Report;
  tasks?: import('./report.ts').TaskEvidence[];
  file?: string;
};
export type Batch = {
  assetCommit?: string;
  id: string;
  session: string;
  target: Plan['target'];
  host: string;
  environment: string;
  action: Plan['action'];
  scenario: Plan['scenario'];
  created: string;
  items: Item[];
  simulation: boolean;
};
export function sessionKey() {
  const key =
    process.env.ORCA_AGENT_SESSION_ID ||
    process.env.CODEX_THREAD_ID ||
    process.env.CODEX_SESSION_ID;
  return key ? createHash('sha256').update(key).digest('hex') : '';
}
function write(dir: string, name: string, body: string) {
  const tmp = resolve(dir, '.' + randomUUID() + '.tmp');
  writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
  renameSync(tmp, resolve(dir, name));
}
function read(dir: string, name: string) {
  const f = resolve(dir, name);
  if (realpathSync(f) !== f) throw Error('批次路径异常');
  return JSON.parse(readFileSync(f, 'utf8'));
}
const valid = /^QA-\d{8}-[0-9a-f-]{36}$/;
export function begin(
  root: string,
  plan: Plan,
  host: string,
  env: Batch['environment'],
  simulation = false,
) {
  const created = new Date().toISOString(),
    id = 'QA-' + created.slice(0, 10).replaceAll('-', '') + '-' + randomUUID();
  const b: Batch = {
    id,
    created,
    target: plan.target,
    host,
    environment: env,
    session: sessionKey(),
    action: plan.action,
    scenario: plan.scenario,
    simulation,
    items: plan.skills.map((key) => ({ key, operationId: randomUUID() })),
  };
  const dir = folder(root, { slug: 'batches' } as Profile, id);
  checkpoint(dir, b);
  return { dir, b };
}
export function checkpoint(dir: string, b: Batch) {
  write(dir, 'batch.json', JSON.stringify(b, null, 2));
}
export function publish(dir: string, b: Batch) {
  checkpoint(dir, b);
  if (b.session && !b.simulation) {
    const parent = resolve(dir, '..');
    write(parent, b.session + '.json', JSON.stringify({ id: b.id }));
    if (['submit', 'wait'].includes(b.action))
      write(parent, b.session + '-tasks.json', JSON.stringify({ id: b.id }));
  }
}
export function loadBatch(root: string, id?: string, tasks = false) {
  const parent = resolve(realpathSync(root), 'reports/e2e/batches');
  if (!existsSync(parent) || realpathSync(parent) !== parent) throw Error('未找到测试批次');
  const session = sessionKey(),
    explicit = !!id;
  if (!id) {
    if (!session) throw Error('本对话没有可确认的批次，请指定批次号');
    const name = session + (tasks ? '-tasks' : '') + '.json';
    if (!existsSync(resolve(parent, name))) throw Error('本对话没有对应批次，请指定批次号');
    id = read(parent, name).id;
  }
  if (!id || !valid.test(id)) throw Error('无效批次编号');
  const dir = resolve(parent, id);
  if (!existsSync(dir) || realpathSync(dir) !== dir) throw Error('批次不存在');
  const b: Batch = read(dir, 'batch.json');
  if (
    b.id !== id ||
    (!explicit && b.session !== session) ||
    !['test-pc', 'local'].includes(b.target) ||
    !safeHost(b.host) ||
    !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(b.environment ?? '') ||
    !Array.isArray(b.items) ||
    b.items.some(
      (i) =>
        !Object.hasOwn(profiles, i.key) ||
        (i.initial && i.initial.skillId !== profiles[i.key].skillId),
    )
  )
    throw Error('批次或业务身份不一致');
  return { b, dir };
}
export function result(
  p: Profile,
  status: 'BLOCKED' | 'UNVERIFIED',
  reason: string,
  mode: Report['mode'] = 'live',
) {
  const run = record(p, mode);
  run.step('调度', { status, reason });
  return run.result();
}
export function persist(root: string, r: Report, p: Profile, existingDir?: string) {
  const dir = existingDir ?? folder(root, p, r.batch);
  save(dir, r);
  return p.slug + '/' + r.batch + '/report.json';
}
function taskReason(task: import('./report.ts').TaskEvidence) {
  if (task.status === 'UNVERIFIED' || task.status === 'BLOCKED')
    return '本轮任务证据未核齐，请按任务号检查，勿重发';
  if (task.waitReason === 'needs_review') return '任务等待人工复核';
  switch (task.outcome) {
    case 'failed': return '任务执行失败，请核对本轮错误和场景预期';
    case 'completed': return '任务已完成，业务效果需独立核验';
    case 'cancelled': return '任务已取消';
    case 'running': return '任务正在执行';
    case 'queued': return '任务排队中';
    default: return '已查询任务，请核对当前状态和等待原因';
  }
}
// 统计表单层的输入范围，不将显式传值、默认值和已验证的业务效果混为一谈。
function fieldCoverage(items: Item[]) {
  const groups = new Map<string, {
    skillId: string; version: string; declared: Set<string>; provided: Set<string>;
    active: Set<string>; unchecked: Set<string>;
  }>();
  for (const {initial: row} of items) {
    const v = row?.validation;
    if (!row?.skillId || !row.version || !v?.declaredKeys?.length || !v.providedKeys) continue;
    const key = JSON.stringify([row.skillId, row.version]);
    const group = groups.get(key) ?? {
      skillId: row.skillId, version: row.version, declared: new Set<string>(), provided: new Set<string>(),
      active: new Set<string>(), unchecked: new Set<string>(),
    };
    for (const k of v.declaredKeys) group.declared.add(k);
    for (const k of v.providedKeys) {
      group.provided.add(k);
      if (!v.ignoredKeys.includes(k)) group.active.add(k);
    }
    for (const k of [...v.uncheckedKeys, ...v.uncertainIntegerKeys])
      if (group.declared.has(k)) group.unchecked.add(k);
    groups.set(key, group);
  }
  return Array.from(groups.values(), g => ({
    skillId: g.skillId, version: g.version, declared: g.declared.size, provided: g.provided.size,
    notProvided: [...g.declared].filter(k => !g.provided.has(k)),
    alwaysIgnored: [...g.provided].filter(k => !g.active.has(k)),
    needsClientCheck: [...g.unchecked],
  }));
}
export function summary(dir: string, b: Batch, failedOnly = false) {
  // 批次只是按操作归档的证据索引，终态和错误来自 MCP，业务判定由 Agent 完成。
  const rows = b.items.map((i) => {
    const r = i.initial,
      tasks = i.tasks ?? r?.tasks ?? [];
    const one = tasks.length === 1 ? tasks[0] : undefined;
    return {
      skill: profiles[i.key].name,
      installation: r?.installation,
      ordinal: i.ordinal,
      inputSource: i.inputSource,
      sampleCase: i.sampleCase,
      paramsSha256: i.paramsSha256,
      skillId: r?.skillId,
      operationId: i.operationId,
      taskUid: r?.taskUid,
      knownIds: r?.taskIds,
      submission: r?.outcome,
      raw: r?.raw,
      code: r?.code,
      queryCode: one?.queryCode,
      resultFilter: one?.resultFilter,
      rejectedBy: r?.rejectedBy,
      expectedError: r?.expectedError,
      reviewNote: r?.reviewNote,
      expectations: r?.expectations,
      version: r?.version,
      validation: r?.validation,
      platformLogin: r?.platformLogin,
      rawStatus: one?.rawStatus ?? r?.rawStatus,
      waitReason: one?.waitReason ?? r?.waitReason,
      state: one ? (one.outcome ?? 'unknown') : r?.outcome,
      status: one?.status ?? r?.status ?? 'UNVERIFIED',
      reason: one ? taskReason(one) : tasks.length ? '多项任务，请逐项核对执行状态' : r?.steps.at(-1)?.reason,
      counts: one?.counts ?? r?.counts,
      elapsedMs: r?.elapsedMs,
      file: i.file,
      tasks,
    };
  });
  const totals = Object.fromEntries(
    Object.keys(labels).map((k) => [k, rows.filter((r) => r.status === k).length]),
  );
  const kbCandidates = rows
    .filter((r) => r.status === 'FAIL' || r.status === 'BLOCKED' || r.status === 'UNVERIFIED' ||
      r.tasks.some((t) => t.outcome === 'failed' || t.status === 'UNVERIFIED'))
    .map((r) => ({
      type:
        r.status === 'FAIL' || r.tasks.some((t) => t.outcome === 'failed')
          ? '待复核异常'
          : r.status === 'BLOCKED'
            ? '阻塞/前置条件缺口'
            : r.submission === 'accepted'
              ? '待补充验收证据'
              : '受理不明/待核对',
      skill: r.skill,
      skillId: r.skillId,
      status: r.status,
      summary:
        r.reason ||
        r.code ||
        r.waitReason ||
        r.rejectedBy ||
        '受理或证据未核齐，需按批次核对客户端',
    }));
  const index = {
    batch: b.id,
    assetCommit: b.assetCommit,
    created: b.created,
    updated: new Date().toISOString(),
    source: hostname(),
    simulation: b.simulation,
    target: b.target,
    host: b.host,
    environment: b.environment,
    action: b.action,
    scenario: b.scenario,
    total: rows.length,
    accepted: rows.filter((r) => r.submission === 'accepted').length,
    acceptedTasks: rows.reduce(
      (n, r) => n + (r.submission === 'accepted' ? (r.knownIds?.length ?? (r.taskUid ? 1 : 0)) : 0),
      0,
    ),
    fieldCoverage: b.action === 'preflight' ? fieldCoverage(b.items) : undefined,
    formChecks: b.action === 'preflight' ? {
      valid: rows.filter(r => r.validation?.valid === true).length,
      invalid: rows.filter(r => r.validation?.valid === false).length,
      needsClientCheck: rows.filter(r => r.validation?.valid === null).length,
      noResult: rows.filter(r => !r.validation).length,
    } : undefined,
    totals,
    kbCandidates,
    rows,
  };
  write(dir, 'report.json', JSON.stringify(index, null, 2));
  return { ...index, failedOnly, report: resolve(dir, 'report.json') };
}
