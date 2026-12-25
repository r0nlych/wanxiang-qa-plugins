// 一个批次保留原始回执和后续只读核验，批次文件绝不记录账号、请求参数或凭据。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostname } from 'node:os';
import { folder, labels, record, safeId, save, type Report, type Profile } from './report.ts';
import { profiles } from './profiles.ts';
import type { Plan } from './route.ts';

export type Item = {
  ordinal?: number;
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
  environment: 'dev' | 'test';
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
    !safeId(b.host) ||
    !['dev', 'test'].includes(b.environment) ||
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
      paramsSha256: i.paramsSha256,
      skillId: r?.skillId,
      operationId: i.operationId,
      taskUid: r?.taskUid,
      knownIds: r?.taskIds,
      submission: r?.outcome,
      raw: r?.raw,
      code: r?.code,
      rejectedBy: r?.rejectedBy,
      expectedError: r?.expectedError,
      expectations: r?.expectations,
      version: r?.version,
      validation: r?.validation,
      platformLogin: r?.platformLogin,
      rawStatus: one?.rawStatus ?? r?.rawStatus,
      waitReason: one?.waitReason ?? r?.waitReason,
      state: one?.outcome ?? r?.outcome,
      status: one?.status ?? r?.status ?? 'UNVERIFIED',
      reason: r?.steps.at(-1)?.reason,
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
    .filter((r) => r.status === 'FAIL' || r.status === 'BLOCKED' || r.status === 'UNVERIFIED')
    .map((r) => ({
      type:
        r.status === 'FAIL'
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
    totals,
    kbCandidates,
    rows,
  };
  write(dir, 'report.json', JSON.stringify(index, null, 2));
  return { ...index, failedOnly, report: resolve(dir, 'report.json') };
}
