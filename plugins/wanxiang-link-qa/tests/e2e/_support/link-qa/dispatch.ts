import { inspectEvidence, offlineCheck } from './report.ts';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { assets } from './assets.ts';
import {
  ARTIFACT_PRODUCERS,
  extractSocialArtifacts, loadPool, recordArtifact, stageFileForDevice, stageFilesForDevice,
  type MomentItem, type MomentsNegativeKind, type TargetEntry,
} from './pool.ts';
import {
  checkMomentsBatch, planMomentsResume, recordPublishedMoments, resumeMomentsBatch,
} from './moments.ts';
export { planMomentsResume, checkMomentsBatch, recordPublishedMoments, resumeMomentsBatch };
import {
  checkSocialOutcome,
  deriveTestCases,
  detectActionKind,
  fillParamsFromPool,
  genericVerify,
  parseLiveForm,
  type DerivedTestCase,
  type AutoFillOverrides,
  type SocialActionKind,
} from './live-engine.ts';
import { wechatFieldChanges } from '../../market-v2/registry.ts';
import { wechatPreflightCases } from '../../market-v2/wechat-preflight.ts';
import { ReadRefusal } from './rpc.ts';
import { taskEvidence } from './session.ts';
import { validVersion, timing } from './runtime.ts';
// 统一调度只负责选择与记录。单技能组参、授权、等待、业务核验仍由现有公共模块负责。
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

import { inventory, profileFor, route, runtimeProfile, runtimeProfiles, selectTarget, type Plan } from './route.ts';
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
import {
  checkReadTarget,
  setupHost,
  targetHost,
  openConnection,
  runHosted,
  queryHosted,
  searchSkills,
  taskCommand,
  type Connection,
  type LiveSkill,
  type TaskCommand,
} from './mcp.ts';
import { backends, loadSkill, negativeSample, type Installation, type Options } from './controlled.ts';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
type Spec = {
  offlineOnly?: boolean;
  sampleCase?: string;
  version?: string;
  timeoutMs?: number;
  pollMs?: number;
  resourceId?: string;
  browserIds?: string[];
  resultFilter?: 'kept' | 'duplicates' | 'all';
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
type Hooks = Pick<Options, 'generation' | 'onRawRows' | 'onSphRows' | 'onSphDuplicateWorks' | 'accountContext' | 'collectFailedFinal'>;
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
  opts: {
    id?: string;
    input?: Input;
    submitted?: boolean;
    querySkill?: string;
    // 仅向当前调用方传递已校验的明细，不写入汇总。
    onEvidence?: (report: Report) => void;
    resultFilter?: 'kept' | 'duplicates' | 'all';
  } = {},
  runtime: Runtime = {},
) {
  const { id } = opts;
  const reg = plan.registry ?? profiles;
  let input = opts.input;
  if (plan.action === 'list') return inventory(reg).filter((i) => plan.skills.includes(i.key));
  if (id && !plan.latest) throw Error('已有批次只能查询，不能重发');

  const local = ['offline', 'data'].includes(plan.action);
  if (local && !plan.explicitTarget) plan = { ...plan, target: 'local' };
  const host = targetHost(root, plan.target) ?? 'test-pc';
  if (plan.samplePreflight) {
    if (plan.action !== 'preflight' || !plan.explicitTarget || plan.scenario !== 'normal' || input || id)
      throw Error('仅支持独立预检微信内置样本，不能混用请求文件或历史批次');
    input = { host, environment: 'dev', requests: {} };
    for (const key of plan.skills) {
      const p = profileFor(key, reg);
      input.requests[p.skillId] = wechatPreflightCases(p, plan.allFields === true);
    }
  }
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
      if (plan.skills.some(k => Object.hasOwn(quick.requests, profileFor(k, reg).skillId))) {
        // 混合平台批次要保留其他业务自行登记的快捷值。
        input = { ...quick, requests: { ...quick.requests } };
        for (const key of plan.skills) {
          const p = profileFor(key, reg);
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
    const given = input?.requests[profileFor(key, reg).skillId];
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
  if (plan.exportOnly && ['submit', 'wait'].includes(plan.action) &&
      cases.some(({ key, spec }) => !['wx-friend-check-qa', 'wx-batch-remark-edit-qa'].includes(key) ||
        (spec?.params as { action?: unknown } | undefined)?.action !== 'export'))
    throw Error('请指定仅导出分支，每组都需要明确 action=export，整批未下发');
  if (plan.observeOnly && ['submit', 'wait'].includes(plan.action) &&
      cases.some(({ key, spec }) => {
        const params = spec?.params as Record<string, unknown> | undefined;
        return key !== 'wx-kefu-qa' || params?.enable_auto_reply !== false ||
          params.enable_greeting !== false || Object.hasOwn(params, 'reply');
      }))
    throw Error('请指定客服只观察参数，每组显式关闭自动回复和问候且不传 reply，整批未下发');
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

    item.file = persist(root, r, profileFor(item.key, reg), existing);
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
    if (params === undefined) return result(p, 'BLOCKED', '缺少此场景的明确参数，未使用离线占位值');
    // 报告只导出参数指纹。原文留在私有请求文件，禁止把账号或原始参数写进批次。
    item.paramsSha256 = createHash('sha256').update(JSON.stringify(params)).digest('hex');
    checkpoint(dir, b);
    if (
      opts.resultFilter !== undefined &&
      !['kept', 'duplicates', 'all'].includes(opts.resultFilter)
    )
      throw Error('结果过滤仅支持 kept、duplicates 或 all');
    const options = {
      ...runtime.hooks,
      device: b.target,
      host: b.host,
      version: spec.version ?? '',
      pollMs: spec.pollMs,
      resourceId: spec.resourceId,
      browserIds: spec.browserIds,
      resultFilter: opts.resultFilter ?? spec.resultFilter,
      scenarioName: pre ? undefined : spec.scenarioName,
      operationId: item.operationId,
      backend: backends[b.environment],
      intent: pre ? ('preflight' as const) : neg ? ('negative' as const) : ('normal' as const),
    };
    const changed = !pre && ['com.wanfan.wx-batch-contact-tags','com.wanfan.wx-batch-remark-edit',
      'com.wanfan.wechat-friend-check','com.wanfan.wx-invite-to-group','com.wanfan.wxauto-add']
      .includes(p.skillId) && (params as Record<string,unknown>)?.action !== 'export';
    try {
      return await runHosted(root, p, options, params, timing(spec.timeoutMs, 120000), true, connect());
    } finally {
      // 可能改变通讯录的任务即使回执不明，也不能继续用旧基线。
      if (changed) {
        const dir = inventoryDir(root, b.host, b.environment);
        if (existsSync(dir)) writeFileSync(resolve(dir,'changed'),item.operationId);
      }
    }
  }
  // 同一操作下所有已受理任务分别查询。保留各自的证据路径，不用最后一个任务覆盖其他任务。
  async function probe(item: Item, mode: Query) {
    const first = item.initial,
      p = profileFor(item.key, reg);
    if (!first || first.outcome !== 'accepted') return;
    // 异常输入也可能由执行器异步拒绝。仍须停发，但允许用户按原批次只读核对已知任务。
    if ((first.intent === 'negative' || b.scenario === 'negative') && !plan.latest) return;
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
      // 旧批次未记录筛选方式，或上次只查看了重复行，生成默认报告时重新读取本轮结果。
      if (plan.action === 'report' && !opts.resultFilter && !runtime.hooks?.onRawRows && old?.resultFilter === 'kept' &&
          old.evidence && old.status === 'RECORDED' && old.outcome === 'completed') continue;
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
                  resultFilter: opts.resultFilter,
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
      if (next.evidence && r.status === 'RECORDED') opts.onEvidence?.(r);
      // 原始明细只保存在独立证据文件中，不随每轮查询反复回传。
      if (next.evidence) {
        next.evidence = { file };
        next.resultFilter = opts.resultFilter ?? 'kept';
      }
      if (old) next.expectedGeneration = old.generation ?? old.expectedGeneration;
      if (
        old?.evidence &&
        mode === 'progress' &&
        old.status === 'RECORDED' && next.status === 'RECORDED' &&
        old.outcome === 'completed' && next.outcome === 'completed' &&
        validGeneration(old.generation) &&
        old.generation === r.generation
      ) {
        next.evidence = old.evidence;
        next.resultFilter = old.resultFilter;
        // 进度回复只含任务计数。结果文件和表级计数必须配套，不能被进度覆盖。
        for (const [key, value] of Object.entries(old.counts))
          if (key.startsWith('tableCounts.') || key.startsWith('duplicateRows.')) next.counts[key] = value;
      }
      if (old) item.tasks[item.tasks.indexOf(old)] = next;
      else item.tasks.push(next);
      checkpoint(dir, b);
    }
  }
  try {
    if (!plan.latest) {
      for (const [i, item] of b.items.entries()) {
        const p = profileFor(item.key, reg);
        let existing: string | undefined, r: Report;
        try {
          const { spec, ordinal } = cases[i];
          item.ordinal = ordinal;
          if (plan.samplePreflight) {
            item.inputSource = 'built-in';
            item.sampleCase = spec?.sampleCase;
          }
          else if (spec?.offlineOnly) item.inputSource = 'offline-only';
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
              result(profileFor(next.key, reg), 'BLOCKED', '前项异常请求可能被受理，停止后续提交'),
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
        if (opts.querySkill && item.key !== opts.querySkill) continue;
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
  const reg = plan.registry ?? profiles;
  // 先核对全部准备范围，避免读到后面的无效分组时前面已经发生安装。
  const targets = plan.skills.map(key => {
    const profile = profileFor(key, reg), skillId = profile.skillId;
    const requested = input?.requests?.[skillId];
    const group = Array.isArray(requested) ? requested : [requested];
    if (!group.length || (ensure && input && group.some(s =>
      s !== undefined && (!s || typeof s !== 'object' || Array.isArray(s) || s.offlineOnly))))
      throw Error('请求目标缺少有效分组');
    const versions = new Set(group.map(s => s?.version));
    for (const version of versions)
      if (version !== undefined && !validVersion(version)) throw Error('请求目标版本无效');
    return { key, profile, skillId, versions };
  });
  const conn = openConnection(root, plan.target, host, backends[env]);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    // 同一连接串行读多份表单，给每次读操作独立时限，避免后一项沿用第一项的剩余时间。
    const batchLimit = AbortSignal.timeout(240000);
    const items = [];
    for (const { key, profile, skillId, versions } of targets) {
      for (const version of versions) {
        let installation: Installation | undefined;
        const before = conn.client.readRetries;
        const retries = () => conn.client.readRetries - before || undefined;
        try {
          const current = await loadSkill(conn.client, profile, version,
            ensure ? AbortSignal.timeout(200000) : AbortSignal.any([batchLimit, AbortSignal.timeout(60000)]),
            ensure ? { host, backend: conn.backend, record: i => { installation = i; } } : undefined);
          const changed = wechatFieldChanges(profile.slug, current.form);
          const baseline = profile.versions.at(-1);
          items.push({ key, skillId, ...current, installation, readRetries: retries(),
            changedFields: changed.length ? changed : undefined,
            referenceVersion: profile.platform === '微信' && !profile.versions.includes(current.version)
              ? baseline : undefined,
          });
        } catch (error) {
          if (!(error instanceof ReadRefusal)) throw error;
          items.push({ key, skillId, version, code: error.code, rejectedBy: error.by, installation, readRetries: retries() });
          if (['CLIENT_NETWORK_ERROR', 'LOGIN_REQUIRED', 'ACCOUNT_CHANGED', 'TARGET_MISMATCH',
            'INSTALL_UNCONFIRMED', 'OUTCOME_UNKNOWN'].includes(error.code))
            return { host, environment: env, items, incomplete: true };
        }
      }
    }
    return { host, environment: env, items, accountContext: plan.skills.every(k=>k.startsWith("sph-")) ? conn.client.accountContext : undefined };
  } finally {
    await conn.close();
  }
}
export type WechatQueryOptions = {
  desktop?: 'host' | 'shadow';
  status?: string;
  contacts?: string;
  chatrooms?: string;
  query?: string;
  label?: string;
  refresh?: boolean;
  all?: boolean;
  limit?: number;
};

// 同一连接中连续读取筛选结果，只有首页可以要求重新盘点。
export async function readWechatPages(
  client: Pick<Connection['client'], 'call'>,
  tool: 'wechat_contacts' | 'wechat_chatrooms',
  args: Record<string, unknown>,
  signal: AbortSignal,
  wanted: number,
) {
  const { refresh, ...filters } = args;
  if (wanted !== Infinity && (!Number.isSafeInteger(wanted) || wanted < 1))
    throw Error('请指定正整数 --limit');
  const items: unknown[] = [];
  let first: { total: number; observedAt: string; taskUid?: string; cached?: boolean; inventoryScope?: string;
    account: { accountId: string; wxid?: string; desktop?: string; sessionId?: number | null } } | undefined;
  const incomplete = () => ({
    ok: false, code: 'INCOMPLETE_INVENTORY', message: '盘点范围、时间或分页不一致，未返回拼接名单',
  });
  for (;;) {
    const after = items.length;
    const limit = Math.min(100, wanted - after);
    const reply = await client.call(tool, {
      ...filters, after, limit, ...(after === 0 && refresh ? { refresh: true } : {}),
    }, signal);
    if (!reply.ok) return reply;
    const data = reply.data;
    if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.total < 0 ||
        data.items.length !== Math.min(limit, data.total - after)) return incomplete();
    if (first && (data.total !== first.total || data.observedAt !== first.observedAt ||
        data.taskUid !== first.taskUid || data.inventoryScope !== first.inventoryScope ||
        data.account?.desktop !== first.account.desktop ||
        data.account?.sessionId !== first.account.sessionId ||
        data.account?.accountId !== first.account.accountId || data.account?.wxid !== first.account.wxid))
      return incomplete();
    items.push(...data.items);
    const complete = items.length === data.total;
    if (data.next !== (complete ? null : items.length)) return incomplete();
    if (complete || items.length === wanted)
      return { ...reply, data: { ...data, cached: first ? first.cached : data.cached, items, complete,
        filtered: Boolean(filters.query || filters.label) } };
    if (!data.account?.accountId || !data.observedAt) return incomplete();
    first ??= data;
  }
}

// 插件不生成报告；好友和群聊查询可能由目标端启动盘点任务。
// 一次全量盘点包含好友和群聊。两张表在同一连接读取，跨进程只复用同账号的完整快照。
type InventoryTool = 'wechat_contacts' | 'wechat_chatrooms';
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
function inventoryDir(root: string, host: string, env: string) {
  return resolve(root, 'data/private/link-qa/inventory', digest([host, env]));
}
export async function sharedInventory(
  root: string, host: string, env: string, client: Pick<Connection['client'], 'call' | 'has'>,
  tool: InventoryTool, args: Record<string, unknown>, signal: AbortSignal, wanted: number,
) {
  const direct = () => readWechatPages(client, tool, args, signal, wanted);
  if (!client.has('wechat_accounts')) return direct();
  const login = await client.call('wechat_accounts', {}, signal);
  if (!login.ok) return login;
  const matches = login.data?.items?.filter((a: any) => a.loggedIn &&
    [a.accountId,a.wechatId,a.wxid].includes(args.accountId));
  if (matches?.length !== 1 || !matches[0].wxid) return direct();
  const a = matches[0];
  const dir = inventoryDir(root, host, env);
  mkdirSync(dir, { recursive:true, mode:0o700 });
  const file = resolve(dir, digest([a.accountId,a.wxid,a.desktop,a.sessionId]) + '.json');
  const lock = file + '.lock';
  // 并行启动的技能共用同一份结果，等待者不另发任务。
  for (;;) {
    signal.throwIfAborted();
    try { mkdirSync(lock); break; }
    catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      if (existsSync(lock) && Date.now()-statSync(lock).mtimeMs > 300000) {
        try { rmdirSync(lock); } catch {}
      }
      await new Promise(done => setTimeout(done, 200));
    }
  }
  try {
    const epoch = () => existsSync(resolve(dir,'changed')) ? readFileSync(resolve(dir,'changed'),'utf8') : '';
    const revision = epoch();
    const valid = (d:any) => d?.complete === true && !d.filtered && d.next === null &&
      d.account?.accountId === a.accountId && d.account.wxid === a.wxid &&
      d.taskUid && d.inventoryScope && Array.isArray(d.items) && d.total === d.items.length &&
      Date.parse(d.observedAt) <= Date.now() && Date.now()-Date.parse(d.observedAt) < 86400000;
    let data:any;
    if (!args.refresh && existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file,'utf8'));
        if (saved.revision === revision && digest(saved.pages) === saved.hash && valid(saved.pages[tool]))
          data = {...saved.pages[tool], cached:true};
      } catch { /* 损坏的快照重新获取 */ }
    }
    if (!data) {
      if (existsSync(file)) unlinkSync(file);
      const full = await readWechatPages(client,tool,{accountId:a.accountId,refresh:args.refresh},signal,Infinity);
      if (!full.ok) return full;
      data = full.data;
      if (valid(data)) {
        const pages:Record<string,any> = {[tool]:data};
        const other = tool === 'wechat_contacts' ? 'wechat_chatrooms' : 'wechat_contacts';
        if (client.has(other)) {
          const second = await readWechatPages(client,other,{accountId:a.accountId},signal,Infinity);
          if (second.ok && valid(second.data) && second.data.taskUid === data.taskUid &&
              second.data.observedAt === data.observedAt && second.data.inventoryScope === data.inventoryScope)
            pages[other] = second.data;
        }
        writeFileSync(file,JSON.stringify({revision,pages,hash:digest(pages)}),{mode:0o600});
      }
    }
    // 与微信 MCP 的检索字段、分页口径保持一致。
    const query = String(args.query ?? '').trim().toLowerCase();
    const label = String(args.label ?? '').trim().toLowerCase();
    const keys = tool === 'wechat_contacts' ? ['wechatId','wxid','nickname','remark'] : ['name','remark','chatroomId'];
    const rows = data.items.filter((r:any) =>
      (!query || keys.some(k => String(r[k] ?? '').toLowerCase().includes(query))) &&
      (!label || r.labels?.some((v:string) => v.toLowerCase().includes(label))));
    const items = rows.slice(0,wanted);
    const complete = items.length === rows.length;
    return {ok:true as const,data:{...data,items,total:rows.length,complete,
      next:complete ? null : items.length,filtered:!!(query || label)}};
  } finally { rmdirSync(lock); }
}

export async function inspectWechat(
  root: string,
  target: 'local' | 'test-pc',
  env: 'dev' | 'test' = 'dev',
  opts: WechatQueryOptions = {},
) {
  if (!['local', 'test-pc'].includes(target) || !['dev', 'test'].includes(env))
    throw Error('目标设备或环境无效');
  if (opts.desktop !== undefined && !['host', 'shadow'].includes(opts.desktop))
    throw Error('desktop 仅支持 host 或 shadow');
  const modes = [
    opts.status !== undefined ? 'status' : '',
    opts.contacts !== undefined ? 'contacts' : '',
    opts.chatrooms !== undefined ? 'chatrooms' : '',
  ].filter(Boolean);
  if (modes.length > 1) throw Error('status、contacts、chatrooms 只能指定其一');
  // 联系人快照只按账号查询，不能静默丢弃用户指定的桌面范围。
  if (opts.desktop !== undefined && (modes[0] === 'contacts' || modes[0] === 'chatrooms'))
    throw Error('--desktop 仅支持微信账号列表和 --status，好友或群聊查询无法限定桌面，未发起查询');
  const list = modes[0] === 'contacts' || modes[0] === 'chatrooms';
  if ([opts.query, opts.label].some(value => value !== undefined && !value.trim()))
    throw Error('请指定非空检索词或标签');
  if ((opts.all || opts.limit !== undefined) && !list)
    throw Error('仅支持对好友或群聊使用 --all 或 --limit');
  if (opts.limit !== undefined && (opts.all || !Number.isSafeInteger(opts.limit) || opts.limit < 1))
    throw Error('请指定正整数 --limit 或 --all，不能同时使用');
  if ((!list && (opts.query !== undefined || opts.refresh)) ||
      (opts.label !== undefined && modes[0] !== 'contacts'))
    throw Error('仅支持好友和群聊检索或刷新，标签仅支持好友，未发起查询');
  const host = targetHost(root, target);
  if (!host && target === 'test-pc')
    throw Error('未找到测试机绑定，请检查数据目录的 config/local/test-pc.local.json 和 SSH 别名 test-pc');
  if (!host) throw Error('请求目标不明确');
  const tool =
    modes[0] === 'status'
      ? 'wechat_status'
      : modes[0] === 'contacts'
        ? 'wechat_contacts'
        : modes[0] === 'chatrooms'
          ? 'wechat_chatrooms'
          : 'wechat_accounts';
  const args: Record<string, unknown> = {};
  if (tool === 'wechat_accounts') {
    if (opts.desktop) args.desktop = opts.desktop;
  } else if (tool === 'wechat_status') {
    args.accountId = opts.status;
    if (opts.desktop) args.desktop = opts.desktop;
  } else {
    args.accountId = tool === 'wechat_contacts' ? opts.contacts : opts.chatrooms;
    if (opts.query) args.query = opts.query;
    if (tool === 'wechat_contacts' && opts.label) args.label = opts.label;
    if (opts.refresh) args.refresh = true;
  }
  const conn = openConnection(root, target, host, backends[env]);
  try {
    // 联系人查询包括目标端盘点（宿主上限 210 秒）以及后续分页。
    const signal = AbortSignal.timeout(list ? 240000 : 60000);
    await checkReadTarget(conn, signal);
    if (!conn.client.has(tool))
      return {
        host,
        environment: env,
        tool,
        ok: false,
        code: 'TOOL_UNAVAILABLE',
        message: '当前受控 MCP 未公布该微信只读工具',
      };
    const reply = tool === 'wechat_contacts' || tool === 'wechat_chatrooms'
      ? await sharedInventory(root, host, env, conn.client, tool, args, signal, opts.all ? Infinity : opts.limit ?? 30)
      : await conn.client.call(tool, args, signal);
    if (!reply.ok) {
      return {
        host,
        environment: env,
        tool,
        ok: false,
        code: reply.code,
        rejectedBy: reply.rejectedBy,
        message: reply.message,
      };
    }
    return { host, environment: env, tool, ok: true, data: reply.data };
  } finally {
    await conn.close();
  }
}

export async function discoverSkills(
  root: string,
  target: 'local' | 'test-pc',
  env: 'dev' | 'test',
  filters: { query?: string; category?: string; source?: string } = {},
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = openConnection(root, target, host, backends[env]);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    const items = await searchSkills(conn.client, AbortSignal.timeout(60000), filters);
    return { host, environment: env, items };
  } finally {
    await conn.close();
  }
}

export async function runTaskCommand(
  root: string,
  target: 'local' | 'test-pc',
  env: 'dev' | 'test',
  action: TaskCommand,
  args: Record<string, unknown>,
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = openConnection(root, target, host, backends[env]);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    const reply = await taskCommand(conn.client, action, args, AbortSignal.timeout(60000));
    return { host, environment: env, action, ...reply };
  } finally {
    await conn.close();
  }
}

export type AutoDeps = {
  discoverSkills?: typeof discoverSkills;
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
): { keys?: string[]; platform?: string; reason?: string; dynamic?: Profile } {
  const raw = query.trim();
  if (!raw) return { reason: '请指定技能名称、简称、编号或平台名' };
  const lower = raw.toLowerCase();
  const normalized = normSkillToken(raw);
  const plat = PLATFORM_ALIASES[lower] ?? PLATFORM_ALIASES[normalized];
  if (plat) {
    const keys = Object.entries(registry)
      .filter(([, p]) => p.platform === plat)
      .sort(([, a], [, b]) => skillTier(a) - skillTier(b) || a.name.localeCompare(b.name, 'zh-CN'))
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

function extractEvidenceRows(report: Report | undefined): Record<string, any[]> | undefined {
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
    return blocked('用法：--auto <local|test-pc> <dev|test> <技能名|平台> [--plan|--check|--run] [--full] [--spec text:1,img2:1,video:1] [--shuffle] [--hide-tags a,b] [--remind-tags a,b] [--neg-case empty|img10|video2|mix|missing-file] [--browser 档案ID] [--targets a,b] [--account 账号1,账号2|auto] [--account-count N] [--count N] [--negative]');
  if (!environment || (environment !== 'dev' && environment !== 'test'))
    return blocked('环境仅支持 dev 或 test');
  if (!skillQuery?.trim() || skillQuery.startsWith('--'))
    return blocked('请指定技能名称、简称、编号或平台名');

  let mode: 'plan' | 'check' | 'run' = 'check';
  let modeSet = false;
  let full = false;
  let wait = false;
  let browserArg: string | undefined;
  let notifyEmail: string | undefined;
  let actionKey: string | undefined;
  let sourceUid: string | undefined;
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

  const hostFn = deps.targetHost ?? targetHost;
  const host = hostFn(root, device as 'local' | 'test-pc') ?? (device === 'local' ? hostname() : undefined);
  if (!host) return blocked('目标设备未绑定主机');

  // 优先动态发现客户端实时技能列表；发现失败或单测未注入时回退本地档案，未知技能 ID 亦可直接执行。
  let registry: Record<string, Profile> = runtimeProfiles();
  const shouldDiscover =
    deps.discoverSkills !== undefined ||
    (deps.forms === undefined && deps.dispatch === undefined);
  if (shouldDiscover) {
    try {
      const discoverFn = deps.discoverSkills ?? discoverSkills;
      const live = await discoverFn(root, device as 'local' | 'test-pc', environment);
      if (Array.isArray(live.items) && live.items.length) {
        registry = { ...registry, ...runtimeProfiles(live.items as LiveSkill[]) };
      }
    } catch {
      // 旧客户端未开放 skill_search 时平滑回退本地档案与直连 skillId
    }
  }

  const matched = matchAutoTargets(skillQuery, registry);
  if (!matched.keys?.length) return blocked(matched.reason ?? '未找到匹配的技能');
  const keys = matched.keys;
  if (Boolean(sourceUid) !== Boolean(actionKey)) return blocked('请同时指定 --source-task 和 --key，限定单个互动目标');
  if (sourceUid && !keys.some(k => profileFor(k, registry).skillId.endsWith('-action')))
    return blocked('当前技能不支持指定互动来源任务');
  const isBatch = Boolean(matched.platform) || full || mode === 'plan';
  // 全分支依赖基准结果，负向用例沿用原有停发规则。
  const enqueue = mode === 'run' && !!matched.platform && !wait && !full && !negative && !negativeCase;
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
  const browserId = resolveDefaultBrowserId(loadPoolFn, root, device, environment, browserArg);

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
  try {
    const autoEnsure = mode === 'run' && device === 'test-pc' && deps.forms === undefined;
    const res = await formsFn(root, fetchPlan, { host, environment, requests: {} }, autoEnsure);
    formItems = Array.isArray(res.items) ? res.items : [];
  } catch (e) {
    return blocked('读取技能表单失败：' + (e instanceof Error ? e.message : '未知原因'), {
      platform: matched.platform,
    });
  }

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
    liveItem: { version: string; form: Record<string, any>[] },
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
    liveItem: { version: string; form: Record<string, any>[] },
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
      { version: item.version, form: item.form },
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

    const derived = deriveFn({
      root,
      runId,
      skillId: profile.skillId,
      device: device as 'local' | 'test-pc',
      environment,
      rawForm: item.form,
      baseOverrides: sharedAutoOvr(profile),
    });
    const selectedCases = negative ? derived.filter(c => c.kind === 'negative') : full || mode === 'plan'
      ? derived
      : [derived.find((c) => c.kind === 'baseline') ?? derived[0]].filter(Boolean);

    if (mode === 'plan') {
      totals.cases += selectedCases.length;
      skillReports.push({
        skill: profile.name,
        skillId: profile.skillId,
        version: item.version,
        layer,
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
        { version: item.version, form: item.form },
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
  const targetLabel = matched.platform ?? profileFor(keys[0], registry).name;
  const summaryText = enqueue
    ? `${targetLabel}（${device}，${environment}）共 ${totals.skills} 个技能，已受理 ${totals.RECORDED}、受阻 ${totals.BLOCKED}、回执未核实 ${totals.UNVERIFIED}、失败 ${totals.FAIL}。未等待执行结果。`
    : mode === 'plan'
      ? `${targetLabel}（${device}，${environment}）已生成测试方案：${totals.skills} 个技能（跳过未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}），共派生 ${totals.cases} 组测试方法。`
      : mode === 'check'
        ? `${targetLabel}（${device}，${environment}）预检汇总：共 ${totals.skills} 个技能/${totals.cases} 组用例，正常 ${totals.RECORDED}、失败 ${totals.FAIL}、受阻 ${totals.BLOCKED}（未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}）。`
        : `${targetLabel}（${device}，${environment}）实跑汇总：共 ${totals.skills} 个技能/${totals.cases} 组用例，通过 ${totals.PASS}（含监控已启动 ${totals.monitorStarted}）、失败 ${totals.FAIL}、未核实 ${totals.UNVERIFIED}、受阻 ${totals.BLOCKED}（未购买 ${totals.NOT_PURCHASED}、未就绪 ${totals.SKILL_NOT_READY}）。`;

  const payload = {
    mode,
    status: overallStatus,
    ...(batchId ? { batch: batchId } : {}),
    platform: matched.platform,
    device,
    host,
    environment,
    browserId: browserId ?? 'auto',
    full,
    totals,
    summary: summaryText,
    report: reportFile,
    skills: skillReports,
  };
  writeFileSync(reportFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

export async function main(args: string[]) {
  const [phrase = '', ...flags] = args;
  if (phrase === '--setup') return setupHost(project());
  // 场景运行与已有快捷下发隔离，禁止吞掉其他限制参数。
  if (phrase === '--sph' && flags.length === 4 && flags[2] === 'all' && flags[3] === '--run')
    return main(['--auto', flags[0], flags[1], '视频号', '--run']);
  if (phrase === '--skills') {
    const [device, environment, ...rest] = flags;
    if (!device || !['local', 'test-pc'].includes(device) || !['dev', 'test'].includes(environment ?? '')) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--skills <local|test-pc> <dev|test> [--query 关键词] [--category 分类] [--source installed|purchased]' };
    }
    const filters: { query?: string; category?: string; source?: string } = {};
    const cur = [...rest];
    while (cur.length) {
      const f = cur.shift()!;
      if (f === '--query' || f === '--category' || f === '--source') {
        const v = cur.shift()?.trim();
        if (!v) throw Error(f + ' 缺少参数');
        filters[f.slice(2) as 'query' | 'category' | 'source'] = v;
      } else throw Error('不支持的选项：' + f);
    }
    return discoverSkills(project(), device as 'local' | 'test-pc', environment as 'dev' | 'test', filters);
  }
  if (phrase === '--task') {
    const [device, environment, sub, ...rest] = flags;
    const map: Record<string, TaskCommand> = {
      logs: 'task_logs',
      history: 'task_history',
      get: 'task_get',
      list: 'task_list',
      'list-by-skill': 'task_list_by_skill',
      control: 'task_control',
    };
    const action = sub ? map[sub] : undefined;
    if (!device || !['local', 'test-pc'].includes(device) || !['dev', 'test'].includes(environment ?? '') || !action) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--task <local|test-pc> <dev|test> <logs|history|get|list|list-by-skill|control> [参数]' };
    }
    const argsObj: Record<string, unknown> = {};
    const cur = [...rest];
    if (action === 'task_control') {
      if (cur.length < 2) throw Error('用法：--task <设备> <环境> control <taskUid> <pause|resume|stop|renew|top|high|normal|low>');
      argsObj.taskUid = cur.shift();
      argsObj.command = cur.shift();
    } else if (action === 'task_list_by_skill') {
      if (!cur.length) throw Error('请指定技能编号 skillId');
      argsObj.skillId = cur.shift();
    } else if (action !== 'task_list') {
      if (!cur.length) throw Error('请指定任务编号 taskUid');
      argsObj.taskUid = cur.shift();
    }
    while (cur.length) {
      const f = cur.shift()!;
      if (f === '--inputs') argsObj.inputs = true;
      else if (f === '--page' || f === '--limit' || f === '--version' || f === '--generation') {
        const v = Number(cur.shift());
        if (!Number.isSafeInteger(v) || v < 0) throw Error(f + ' 必须为非负整数');
        argsObj[f.slice(2)] = v;
      } else throw Error('不支持的选项：' + f);
    }
    const res = await runTaskCommand(project(), device as 'local' | 'test-pc', environment as 'dev' | 'test', action, argsObj);
    if (!res.ok) process.exitCode = 2;
    return res;
  }
  if (phrase === '--auto') {
    const result = await runAuto(project(), flags);
    process.exitCode =
      result.status === 'PASS' || result.status === 'RECORDED' ? 0
      : result.status === 'FAIL' ? 1
      : 2;
    return result;
  }
  if (phrase === '--resume') {
    const batchId = flags[0];
    const apply = flags.includes('--apply');
    if (!batchId || batchId.startsWith('--')) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--resume <批次号> [--apply]' };
    }
    const result = await resumeMomentsBatch(project(), batchId, { apply });
    process.exitCode =
      result.status === 'PASS' || result.status === 'RECORDED' ? 0 : 2;
    return result;
  }
  if (phrase === '--sph') {
    const {runSph}=await import('./sph.ts');
    const result=await runSph(project(),flags);
    process.exitCode=result.rows.some(x=>x.status==='FAIL')?1:
      result.rows.some(x=>['BLOCKED','UNVERIFIED'].includes(x.status))?2:0;
    return result;
  }
  if (phrase === '--wx-add') {
    const {runWechatAdd} = await import('./suite.ts');
    const result = await runWechatAdd(project(), flags);
    process.exitCode = result.status === 'PASS' || result.status === 'RECORDED' ? 0 : result.status === 'FAIL' ? 1 : 2;
    return result;
  }
  if(flags[0]==='--suite'){
    if(flags.length>2)throw Error('场景模式只接受一个私有配置文件');
    const {runSuite}=await import('./suite.ts');
    const result=await runSuite(project(),route(phrase),flags[1]?read(flags[1]):{});
    process.exitCode=result.rows.some(r=>r.status==='FAIL')?1:
      result.rows.some(r=>['BLOCKED','UNVERIFIED'].includes(r.status))?2:0;
    return result;
  }
  if (phrase === '--assets') {
    const root = project();
    if (flags.length) throw Error('请单独使用 --assets');
    return assets(root, true);
  }
  const opts: {
    id?: string;
    input?: Input;
    submitted?: boolean;
    // 仅向当前调用方传递已校验的明细，不写入汇总。
    onEvidence?: (report: Report) => void;
    resultFilter?: 'kept' | 'duplicates' | 'all';
  } = {
    submitted: /下发|提交|进度/.test(phrase),
  };
  let preview = false,
    readForms = false,
    ensure = false,
    wechat = false,
    envSet = false,
    env: 'dev' | 'test' = 'dev';
  const wechatOpts: WechatQueryOptions = {};
  while (flags.length) {
    const flag = flags.shift();
    if (flag === '--preview') preview = true;
    else if (flag === '--forms') readForms = true;
    else if (flag === '--ensure-ready') ensure = true;
    else if (flag === '--wechat') wechat = true;
    else if (flag === '--all') wechatOpts.all = true;
    else if (flag === '--limit') {
      const value = flags.shift();
      if (!value || !/^[1-9]\d*$/.test(value)) throw Error('请指定正整数 --limit');
      wechatOpts.limit = Number(value);
    }
    else if (flag === '--refresh') wechatOpts.refresh = true;
    else if (flag === '--desktop' && flags[0]) wechatOpts.desktop = flags.shift() as 'host' | 'shadow';
    else if (flag === '--status' || flag === '--contacts' || flag === '--chatrooms') {
      const value = flags.shift();
      if (!value?.trim() || value.startsWith('--')) throw Error('请指定微信账号');
      wechatOpts[flag === '--status' ? 'status' : flag === '--contacts' ? 'contacts' : 'chatrooms'] = value;
    }
    else if (flag === '--query' || flag === '--label') {
      const value = flags.shift();
      if (!value?.trim() || value.startsWith('--')) throw Error('请指定有效的检索词或标签');
      wechatOpts[flag === '--query' ? 'query' : 'label'] = value;
    }
    else if (flag === '--env') {
      if (envSet || !['dev', 'test'].includes(flags[0]))
        throw Error('请指定一个后端环境 --env dev 或 --env test');
      env = flags.shift() as 'dev' | 'test';
      envSet = true;
    }
    else if (flag === '--filter' && flags[0]) {
      const value = flags.shift()!;
      if (!['kept', 'duplicates', 'all'].includes(value))
        throw Error('结果过滤仅支持 kept、duplicates 或 all');
      opts.resultFilter = value as 'kept' | 'duplicates' | 'all';
    } else if (flag === '--batch' && flags[0]) opts.id = flags.shift();
    else if (flag === '--requests' && flags[0]) opts.input = read(flags.shift()!);
    else
      throw Error(
        '仅支持 --preview、--forms、--ensure-ready、--wechat、--filter、--batch 和 --requests，--assets 单独使用',
      );
  }
  if (wechat) {
    if (phrase.includes('内置样本')) throw Error('仅支持独立预检微信内置样本，不能混用微信查询');
    if (preview || readForms || ensure || opts.id || opts.input || opts.resultFilter)
      throw Error('--wechat 不能与预览、表单、准备、批次或请求文件混用');
    const { target } = selectTarget(phrase);
    const root = project();
    const res = await inspectWechat(root, target, env, wechatOpts);
    if (!res.ok) process.exitCode = 2;
    return res;
  }
  if (
    (envSet && (!readForms || preview || ensure)) ||
    wechatOpts.all ||
    wechatOpts.limit !== undefined ||
    wechatOpts.desktop ||
    wechatOpts.status !== undefined ||
    wechatOpts.contacts !== undefined ||
    wechatOpts.chatrooms !== undefined ||
    wechatOpts.query !== undefined ||
    wechatOpts.label !== undefined ||
    wechatOpts.refresh
  )
    throw Error('仅支持 --forms 或 --wechat 指定 --env，微信筛选选项仅用于 --wechat');
  const plan = route(phrase);
  if (ensure && (preview || readForms || opts.id)) throw Error('请指定独立的技能准备操作');
  if (preview || (!readForms && !ensure && plan.action === 'list'))
    return { ...plan, items: inventory().filter((i) => plan.skills.includes(i.key)) };
  const root = project();
  if (readForms || ensure) {
    if (opts.id) throw Error('仅支持按技能查询表单');
    if (envSet) {
      if (opts.input && opts.input.environment !== env)
        throw Error('请求目标环境与 --env 不一致，未查询');
      if (!opts.input) {
        const host = targetHost(root, plan.target);
        if (!host) throw Error('未找到测试机绑定，请核对目标机器');
        opts.input = { host, environment: env, requests: {} };
      }
    }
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
