import { inspectEvidence, offlineCheck } from './report.ts';
import { createHash } from 'node:crypto';
import { assets } from './assets.ts';
import { ReadRefusal } from './rpc.ts';
import { taskEvidence } from './session.ts';
import { validVersion, timing } from './runtime.ts';
// 统一调度只负责选择与记录。单技能组参、授权、等待、业务核验仍由现有公共模块负责。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { inventory, route, type Plan } from './route.ts';
import {
  begin,
  checkpoint,
  loadBatch,
  persist,
  publish,
  result,
  summary,
  type Item,
  type Batch,
} from './batch.ts';
import { profiles } from './profiles.ts';
import {
  folder,
  project,
  record,
  safeId,
  validGeneration,
  type Profile,
  type Report,
} from './report.ts';
import { targetHost, openConnection, runHosted, queryHosted, type Connection } from './mcp.ts';
import { backends, identifier, loadSkill, negativeSample, type Installation, type Options } from './controlled.ts';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
type Spec = {
  offlineOnly?: boolean;
  version?: string;
  timeoutMs?: number;
  pollMs?: number;
  resourceId?: string;
  browserIds?: string[];
  params?: unknown;
  operationId?: string;
  scenario?: string;
  scenarioName?: string;
  file?: string;
  taskUid?: string;
  generation?: number;
};
type Input = {
  host: string;
  environment: 'test' | 'dev';
  assetCommit?: string;
  requests: Record<string, Spec | Spec[]>;
};
type Hooks = Pick<Options, 'generation'>;
type Query = 'progress' | 'results' | 'wait';
export type Runtime = {
  hooks?: Hooks;
  simulate?: {
    submit: (p: Profile, id: string) => Promise<Report>;
    query: (p: Profile, receipt: Report, mode: Query) => Promise<Report>;
  };
};
function localCheck(root: string, p: Profile, action: 'data' | 'offline') {
  const r = record(p, action),
    dir = folder(root, p, r.result().batch);
  let data: unknown;
  if (action === 'data' || p.workspaceData) {
    const prepared = p.prepare(root);
    data = prepared.data;
    r.step('备数', prepared.check);
  }
  if (action === 'offline' && (!p.workspaceData || r.result().status === 'PASS')) {
    const check = offlineCheck(p, root, dir, 'HEAD');
    if (check.version) r.identity.version = check.version;
    r.step('离线检查', check);
  }
  return { report: r.result(), dir, data };
}
function verify(p: Profile, host: string, spec?: Spec) {
  if (!spec?.file || !safeId(spec.taskUid) || !validGeneration(spec.generation))
    return result(p, 'UNVERIFIED', '缺少指定报告、任务号或代次', 'verify');
  return inspectEvidence(p, read(spec.file), host, spec.taskUid, spec.generation);
}
export async function dispatch(
  root: string,
  plan: Plan,
  opts: { id?: string; input?: Input; submitted?: boolean } = {},
  runtime: Runtime = {},
) {
  const { id } = opts;
  let input = opts.input;
  if (plan.action === 'list') return inventory().filter((i) => plan.skills.includes(i.key));
  if (id && !plan.latest) throw Error('已有批次只能查询，不能重发');

  const local = ['offline', 'data'].includes(plan.action);
  if (local && !plan.explicitTarget) plan = { ...plan, target: 'local' };
  const host = targetHost(root, plan.target) ?? 'test-pc';
  // 只从指定目标和当前场景的私有预设取参数，绝不从其他批次或离线负例拼装实跑请求。
  if (!input && !plan.latest && ['submit', 'wait', 'preflight'].includes(plan.action)) {
    const preset = resolve(
      root,
      'data/private/link-qa',
      plan.target + '-' + plan.scenario + '.json',
    );
    const legacy = resolve(root, 'data/private/link-qa', plan.target + '-quick.json');
    if (existsSync(preset)) input = read(preset);
    else if (plan.action !== 'preflight' && plan.scenario === 'normal' && existsSync(legacy)) {
      // 旧快捷样本只服务本机明确保存过的技能，不能跨机器或覆盖显式请求。
      const quick: Input = read(legacy);
      if (plan.skills.some(k => Object.hasOwn(quick.requests, profiles[k].skillId))) {
        // 混合平台批次要保留其他业务自行登记的快捷值。
        input = { ...quick, requests: { ...quick.requests } };
        for (const key of plan.skills) {
          const p = profiles[key];
          if (p.quick && !Object.hasOwn(input.requests, p.skillId))
            input.requests[p.skillId] = { params: p.quick };
        }
      }
    }
  }
  if (
    input &&
    (!['dev', 'test'].includes(input.environment) ||
      !input.requests ||
      typeof input.requests !== 'object')
  )
    throw Error('缺少受控请求范围');
  if (input && input.host !== host) throw Error('请求目标不符，未提交');
  // 只展开 Agent 明确给出的请求。分组顺序与导出顺序一致，不自动排列组合。
  if (input && (plan.latest || local || Array.isArray(input.requests)))
    throw Error('请求目标不适用于本次操作');
  if (input?.assetCommit !== undefined) {
    const source = assets(root);
    if (source.dirty || source.commit !== input.assetCommit)
      throw Error('请求目标资产版本已变化，请重新读取资产');
  }
  const operations = new Set<string>();
  const cases = plan.skills.flatMap((key) => {
    const given = input?.requests[profiles[key].skillId];
    const group = Array.isArray(given) ? given : [given];
    if (!group.length || (Array.isArray(given) && plan.action === 'verify'))
      throw Error('请求目标缺少有效分组');
    return group.map((spec, index) => {
      if (spec !== undefined && (!spec || Array.isArray(spec) || typeof spec !== 'object'))
        throw Error('请求目标分组格式不正确');
      if (spec?.operationId !== undefined) {
        if (typeof spec.operationId !== 'string' || operations.has(spec.operationId.toLowerCase()))
          throw Error('请求目标操作号重复或无效');
        operations.add(spec.operationId.toLowerCase());
      }
      return { key, spec, ordinal: index + 1 };
    });
  });
  const { dir, b } = plan.latest
    ? loadBatch(root, id, opts.submitted)
    : begin(root, { ...plan, skills: cases.map(c => c.key) }, host, input?.environment ?? 'dev', !!runtime.simulate);
  if (!plan.latest && input?.assetCommit) b.assetCommit = input.assetCommit;
  if (plan.explicitTarget && plan.target !== b.target) throw Error('目标与批次不符，未切换机器');
  if (plan.latest && b.simulation !== !!runtime.simulate) throw Error('模拟与实际批次相互隔离');
  const canConnect = targetHost(root, b.target) === b.host;
  let connection: Connection | undefined;
  const connect = () =>
    (connection ??= openConnection(root, b.target, b.host, backends[b.environment]));
  const data: Record<string, unknown> = {};
  function setReport(item: Item, r: Report, stage: 'initial', existing?: string) {
    item[stage] = r;

    item.file = persist(root, r, profiles[item.key], existing);
    checkpoint(dir, b);
  }
  async function submit(item: Item, p: Profile, given?: Spec): Promise<Report> {
    const pre = plan.action === 'preflight',
      neg = plan.scenario === 'negative';
    if (neg && !p.negative && given?.params === undefined)
      return result(p, 'BLOCKED', '未提供异常参数，未替换为正常任务');
    if (runtime.simulate) return runtime.simulate.submit(p, item.operationId);
    if (!canConnect) return result(p, 'BLOCKED', '请检查数据目录的 config/local/test-pc.local.json 与目标主机绑定，未切换机器');
    // 明确请求优先。自动备数按每个业务自己的场景取值，绝不将正常样本用于负向或边界。
    const spec: Spec | undefined =
      given ??
      (input
        ? undefined
        : neg && p.negative
          ? { scenario: 'negative' }
          : plan.scenario === 'normal' && pre && p.resource === 'browser'
            ? { scenario: 'normal', params: (p.prepare().data as { params?: unknown })?.params }
            : plan.scenario === 'normal' && p.quick
              ? { scenario: 'normal', params: p.quick }
              : undefined);
    if (
      !spec ||
      (spec.version !== undefined && !validVersion(spec.version)) ||
      (spec.resourceId !== undefined &&
        (typeof spec.resourceId !== 'string' || !spec.resourceId.trim()))
    )
      return result(p, 'BLOCKED', '缺少对应业务的可执行参数或指定版本、档案无效');
    if ((spec.scenario ?? 'normal') !== plan.scenario)
      return result(p, 'BLOCKED', '场景不匹配，未替换参数');
    const params = neg && spec.params === undefined ? negativeSample(p) : spec.params;
    if (!pre && spec.offlineOnly) return result(p, 'BLOCKED', '仅供离线的数据不能下发');
    if (params === undefined) return result(p, 'BLOCKED', '缺少此场景的明确参数，未使用离线占位值');
    // 报告只导出参数指纹。原文留在私有请求文件，禁止把账号或原始参数写进批次。
    item.paramsSha256 = createHash('sha256').update(JSON.stringify(params)).digest('hex');
    checkpoint(dir, b);
    const options = {
      ...runtime.hooks,
      device: b.target,
      host: b.host,
      version: spec.version ?? '',
      pollMs: spec.pollMs,
      resourceId: spec.resourceId,
      browserIds: spec.browserIds,
      scenarioName: pre ? undefined : spec.scenarioName,
      operationId: item.operationId,
      backend: backends[b.environment],
      intent: pre ? ('preflight' as const) : neg ? ('negative' as const) : ('normal' as const),
    };
    return runHosted(root, p, options, params, timing(spec.timeoutMs, 120000), true, connect());
  }
  // 同一操作下所有已受理任务分别查询。保留各自的证据路径，不用最后一个任务覆盖其他任务。
  async function probe(item: Item, mode: Query) {
    const first = item.initial,
      p = profiles[item.key];
    if (
      !first ||
      first.outcome !== 'accepted' ||
      first.intent === 'negative' ||
      b.scenario === 'negative'
    )
      return;
    const ids = [
      ...new Set(first.taskIds?.length ? first.taskIds : first.taskUid ? [first.taskUid] : []),
    ];
    if (
      !ids.length ||
      !ids.every(safeId) ||
      first.host !== b.host ||
      first.skillId !== p.skillId ||
      (first.version !== undefined && !validVersion(first.version)) ||
      first.operationId !== item.operationId ||
      first.mode !== (runtime.simulate ? 'simulation' : 'live')
    )
      throw Error('回执不符合原批次，禁止查错任务');
    item.tasks ??= [];
    for (const taskUid of ids) {
      const old = item.tasks.find((t) => t.taskUid === taskUid);
      if (plan.action === 'report' && old?.evidence && old.outcome === 'completed') continue;
      let r: Report;
      try {
        r = runtime.simulate
          ? await runtime.simulate.query(p, { ...first, taskUid }, mode)
          : !canConnect
            ? result(p, 'BLOCKED', '原目标不可用，未切换主机')
            : await queryHosted(
                connect(),
                first.resultKinds ? { ...p, tables: first.resultKinds } : p,
                {
                  ...runtime.hooks,
                  device: b.target,
                  accountContext: first.accountContext,
                  host: b.host,
                  version: first.version ?? '',
                  backend: backends[b.environment],
                  intent: 'normal',
                  operationId: item.operationId,
                  expectedGeneration: old?.generation ?? old?.expectedGeneration,
                },
                taskUid,
                mode,
              );
        if (
          (r.taskUid && r.taskUid !== taskUid) ||
          (r.host && r.host !== b.host) ||
          r.skillId !== p.skillId ||
          (r.version && r.version !== first.version)
        )
          throw Error('查询身份不符');
      } catch {
        r = result(p, 'UNVERIFIED', '未取得本次查询结果，禁止重发');
      }
      const file = persist(root, r, p);
      const next = taskEvidence(r, taskUid, file);
      // 原始明细只保存在独立证据文件中，不随每轮查询反复回传。
      if (next.evidence) next.evidence = { file };
      if (old) next.expectedGeneration = old.generation ?? old.expectedGeneration;
      if (
        old?.evidence &&
        mode === 'progress' &&
        old.generation !== undefined &&
        old.generation === r.generation
      )
        next.evidence = old.evidence;
      if (old) item.tasks[item.tasks.indexOf(old)] = next;
      else item.tasks.push(next);
      checkpoint(dir, b);
    }
  }
  try {
    if (!plan.latest) {
      for (const [i, item] of b.items.entries()) {
        const p = profiles[item.key];
        let existing: string | undefined, r: Report;
        try {
          const { spec, ordinal } = cases[i];
          item.ordinal = ordinal;
          if (spec?.operationId !== undefined) {
            if (
              typeof spec.operationId !== 'string' ||
              !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(spec.operationId)
            ) {
              setReport(item, result(p, 'BLOCKED', '指定操作号不合法，未提交'), 'initial');
              continue;
            }
            item.operationId = spec.operationId;
            checkpoint(dir, b);
          }
          if (local) {
            if (plan.target !== 'local')
              r = result(
                p,
                'BLOCKED',
                '不在主力机代跑测试机离线检查',
                plan.action === 'data' ? 'data' : 'offline',
              );
            else {
              const check = localCheck(root, p, plan.action === 'data' ? 'data' : 'offline');
              r = check.report;
              existing = check.dir;
              if (plan.action === 'data') data[item.key] = check.data;
            }
          } else if (plan.action === 'verify') r = verify(p, host, spec);
          else r = await submit(item, p, spec);
        } catch (e) {
          r = result(
            p,
            e instanceof Error && e.message.startsWith('缺少受控 MCP') ? 'BLOCKED' : 'UNVERIFIED',
            e instanceof Error && e.message.startsWith('缺少受控 MCP') ? e.message : '输入或执行证据不完整，保留操作号，不重试',
            runtime.simulate ? 'simulation' : local ? 'offline' : 'live',
          );
        }
        setReport(item, r, 'initial', existing);
        if (
          ['submit', 'wait'].includes(b.action) &&
          b.scenario === 'negative' &&
          (r.outcome === 'accepted' ||
            r.outcome === 'unknown' ||
            r.taskIds?.length ||
            r.status === 'UNVERIFIED')
        ) {
          for (const next of b.items.filter((i) => !i.initial))
            setReport(
              next,
              result(profiles[next.key], 'BLOCKED', '前项异常请求可能被受理，停止后续提交'),
              'initial',
            );
          break;
        }
      }
      publish(dir, b);
    }
    // 先收齐下发回执再按需等待。所有历史操作都是只读，永远不进入 submit。
    if (plan.latest || plan.action === 'wait') {
      const mode =
        plan.action === 'progress' ? 'progress' : plan.action === 'wait' ? 'wait' : 'results';
      for (const item of b.items) {
        if (plan.action === 'report' && plan.failedOnly) continue;
        await probe(item, mode);
      }
    }
    return {
      ...summary(dir, b, plan.failedOnly),
      requestAction: plan.action,
      ...(plan.action === 'data' ? { data } : {}),
    };
  } finally {
    await connection?.close();
  }
}
// 默认只读。单独的准备模式仅允许明确指定测试机和技能范围，不进入业务调度。
export async function forms(root: string, plan: Plan, input?: Input, ensure = false) {
  if (ensure && (plan.target !== 'test-pc' || !plan.explicitTarget || plan.action !== 'list'))
    throw Error('请指定测试机并使用列出技能的范围单独准备');
  const host = targetHost(root, plan.target);
  const env = input?.environment ?? 'dev';
  if (!host && plan.target === 'test-pc')
    throw Error('未找到测试机绑定，请检查数据目录的 config/local/test-pc.local.json 和 SSH 别名 test-pc');
  if (!host || (input && input.host !== host) || !['dev', 'test'].includes(env) ||
      plan.latest || !plan.skills.length) throw Error('请求目标不明确');
  // 先核对全部准备范围，避免读到后面的无效分组时前面已经发生安装。
  const targets = plan.skills.map(key => {
    const profile = profiles[key], skillId = profile.skillId;
    const requested = input?.requests?.[skillId];
    const group = Array.isArray(requested) ? requested : [requested];
    if (!group.length || (ensure && input && group.some(s =>
      !s || typeof s !== 'object' || Array.isArray(s) || s.offlineOnly)))
      throw Error('请求目标缺少有效分组');
    const versions = new Set(group.map(s => s?.version));
    for (const version of versions)
      if (version !== undefined && !validVersion(version)) throw Error('请求目标版本无效');
    return { key, profile, skillId, versions };
  });
  const conn = openConnection(root, plan.target, host, backends[env]);
  try {
    const signal = AbortSignal.timeout(60000);
    await conn.client.init(signal);
    const info = await conn.client.probe(signal);
    if (info.target !== host || info.identifier !== identifier || info.backend !== conn.backend)
      throw Error('请求目标环境不匹配');
    const items = [];
    for (const { key, profile, skillId, versions } of targets) {
      for (const version of versions) {
        let installation: Installation | undefined;
        try {
          const current = await loadSkill(conn.client, profile, version,
            ensure ? AbortSignal.timeout(200000) : signal,
            ensure ? { host, backend: conn.backend, record: i => { installation = i; } } : undefined);
          items.push({ key, skillId, ...current, installation });
        } catch (error) {
          if (!(error instanceof ReadRefusal)) throw error;
          items.push({ key, skillId, version, code: error.code, rejectedBy: error.by, installation });
          if (['CLIENT_NETWORK_ERROR', 'LOGIN_REQUIRED', 'ACCOUNT_CHANGED', 'TARGET_MISMATCH',
            'INSTALL_UNCONFIRMED', 'OUTCOME_UNKNOWN'].includes(error.code))
            return { host, environment: env, items, incomplete: true };
        }
      }
    }
    return { host, environment: env, items };
  } finally {
    await conn.close();
  }
}
export async function main(args: string[]) {
  const [phrase = '', ...flags] = args;
  if (phrase === '--assets') {
    const root = project();
    if (flags.length) throw Error('请单独使用 --assets');
    return assets(root, true);
  }
  const opts: { id?: string; input?: Input; submitted?: boolean } = {
    submitted: /下发|提交|进度/.test(phrase),
  };
  let preview = false, readForms = false, ensure = false;
  while (flags.length) {
    const flag = flags.shift();
    if (flag === '--preview') preview = true;
    else if (flag === '--forms') readForms = true;
    else if (flag === '--ensure-ready') ensure = true;
    else if (flag === '--batch' && flags[0]) opts.id = flags.shift();
    else if (flag === '--requests' && flags[0]) opts.input = read(flags.shift()!);
    else throw Error('仅支持 --preview、--forms、--ensure-ready、--batch 和 --requests，--assets 单独使用');
  }
  const plan = route(phrase);
  if (ensure && (preview || readForms || opts.id)) throw Error('请指定独立的技能准备操作');
  if (preview || (!readForms && !ensure && plan.action === 'list'))
    return { ...plan, items: inventory().filter((i) => plan.skills.includes(i.key)) };
  const root = project();
  if (readForms || ensure) {
    if (opts.id) throw Error('仅支持按技能查询表单');
    const r = await forms(root, plan, opts.input, ensure);
    if (ensure && r.items.some(item => 'code' in item)) process.exitCode = 2;
    return r;
  }
  const r = await dispatch(root, plan, opts);
  if (!Array.isArray(r))
    process.exitCode = r.totals.FAIL
      ? 1
      : r.totals.BLOCKED || r.rows.some((i) => i.state === 'unknown')
        ? 2
        : 0;
  return r;
}
