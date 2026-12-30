export { readWechatPages, sharedInventory, inspectWechat, type WechatQueryOptions } from './wechat-inspect.ts';
import { inspectWechat, inventoryDir } from './wechat-inspect.ts';
export { replacePathsDeep, resumeAutoBatch, runAuto, type AutoDeps } from './auto.ts';
import { extractEvidenceRows, resumeAutoBatch, runAuto } from './auto.ts';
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
// 禁用技能清单：已按当前测试要求全部开放（保留空表与拦截入口，后续如需临时封禁再填入）。
export const DISABLED_SKILLS: Readonly<Record<string, string>> = {};
export function disabledSkillReason(skillId: string): string | undefined {
  return Object.hasOwn(DISABLED_SKILLS, skillId) ? DISABLED_SKILLS[skillId] : undefined;
}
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
  inspectBrowsers,
  pickBestBrowser,
  setupHost,
  targetHost,
  openConnection,
  readConnection,
  runHosted,
  queryHosted,
  searchSkills,
  getSkill,
  taskCommand,
  type Connection,
  type LiveSkill,
  type TaskCommand,
} from './mcp.ts';
import { backends, isValidEnvironment, resolveBackend, loadSkill, negativeSample, type Installation, type Options } from './controlled.ts';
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
    (!isValidEnvironment(input.environment) ||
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
    (connection ??= openConnection(root, b.target, b.host, resolveBackend(b.environment)));
  const data: Record<string, unknown> = {};
  function setReport(item: Item, r: Report, stage: 'initial', existing?: string) {
    item[stage] = r;

    item.file = persist(root, r, profileFor(item.key, reg), existing);
    checkpoint(dir, b);
  }
  async function submit(item: Item, p: Profile, given?: Spec): Promise<Report> {
    const disabledReason = disabledSkillReason(p.skillId);
    if (disabledReason) return result(p, 'BLOCKED', disabledReason);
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
      backend: resolveBackend(b.environment),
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
      const review = p.platform === '小红书' && plan.latest && mode === 'results' &&
        (opts.resultFilter ?? 'kept') === 'kept' && b.scenario === 'normal';
      let rawTables: Record<string, unknown[]> | undefined;
      // 旧批次未记录筛选方式，或上次只查看了重复行，生成默认报告时重新读取本轮结果。
      if (plan.action === 'report' && (!review || old?.socialReview) && !opts.resultFilter && !runtime.hooks?.onRawRows && old?.resultFilter === 'kept' &&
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
                  onRawRows: (uid, rows) => {
                    if (review && uid === taskUid) rawTables = rows;
                    runtime.hooks?.onRawRows?.(uid, rows);
                  },
                  device: b.target,
                  accountContext: first.accountContext,
                  host: b.host,
                  version: first.version ?? '',
                  resultFilter: opts.resultFilter,
                  backend: resolveBackend(b.environment),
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
      // 异步下发后按原批次验收。只输出结论，保留客户端执行状态和私有参数边界。
      if (runtime.simulate) rawTables = extractEvidenceRows(r);
      if (review && rawTables && r.status === 'RECORDED' && r.outcome === 'completed' && r.generation === 0) {
        try {
          const snap = read(resolve(root, 'data/private/link-qa/auto-submissions', b.id + '.json'));
          const spec = (snap.submissions ?? [snap]).find((s: any) => s.taskUid === taskUid && s.skillId === p.skillId);
          if (snap.batch !== b.id || snap.host !== b.host || snap.environment !== b.environment ||
              !spec?.submittedParams || createHash('sha256').update(JSON.stringify(spec.submittedParams)).digest('hex') !== item.paramsSha256)
            throw Error('提交快照不匹配');
          const tables = rawTables;
          next.socialReview = checkSocialOutcome({ skillId: p.skillId, params: spec.submittedParams, tables });
          if (!runtime.simulate && !next.socialReview.failures.length && !old?.socialReview?.cached?.length) {
            const links = extractSocialArtifacts(tables, 'xhs', p.skillId);
            for (const artifactType of ['xhs_note_url', 'xhs_author_url'] as const) {
              const items = links[artifactType];
              if (!items?.length || ARTIFACT_PRODUCERS[artifactType]?.skillId !== p.skillId) continue;
              const key = [artifactType, b.target, b.environment, p.skillId].join(':');
              if (loadPool(root).privatePool.runtimeCache[key]?.updatedAt >= b.created) continue;
              recordArtifact(root, key, {
                artifactType, device: b.target, environment: b.environment, taskUid, skillId: p.skillId,
                updatedAt: b.created, items,
              });
              (next.socialReview.cached ??= []).push(artifactType + '(' + items.length + ')');
            }
          } else if (!next.socialReview.failures.length) next.socialReview.cached = old?.socialReview?.cached;
        } catch {
          if (next.socialReview) next.socialReview.missing = '素材回流未完成';
          else next.socialReview = { failures: [], missing: '缺少可核对的原始参数或明细' };
        }
      }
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
        next.socialReview = old.socialReview;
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
export async function forms(root: string, plan: Plan, input?: Input, ensure = false, shared?: Connection) {
  if (ensure && (!plan.explicitTarget || plan.action !== 'list'))
    throw Error('请指定目标机器并使用列出技能的范围单独准备');
  const host = targetHost(root, plan.target);
  const env = input?.environment ?? 'dev';
  if (!host && plan.target === 'test-pc')
    throw Error('未找到测试机绑定，请检查数据目录的 config/local/test-pc.local.json 和 SSH 别名 test-pc');
  if (!host || (input && input.host !== host) || !isValidEnvironment(env) ||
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
  const conn = readConnection(root, plan.target, host, env, shared);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    // 准备模式可能触发安装，沿用原 Client 和串行顺序。同一技能的版本也依次处理。
    const width = ensure ? 1 : 4;
    const batchLimit = AbortSignal.timeout(240000);
    async function readTarget({ key, profile, skillId, versions }: typeof targets[number]) {
      const items = [];
      for (const version of versions) {
        let installation: Installation | undefined;
        const before = conn.client.readRetries;
        // Client 在补读时递增共享计数，只把本次调用产生的增量计入当前表单。
        let localRetries = 0;
        const client = ensure ? conn.client : new Proxy(conn.client, {
          set(target, field, value) {
            if (field === 'readRetries') localRetries += value - target.readRetries;
            return Reflect.set(target, field, value);
          },
        });
        const retries = () => (ensure ? client.readRetries - before : localRetries) || undefined;
        try {
          const current = ensure
            ? await loadSkill(client, profile, version, AbortSignal.timeout(200000),
                { host, backend: conn.backend, record: i => { installation = i; } })
            : await getSkill(client, skillId, AbortSignal.any([batchLimit, AbortSignal.timeout(60000)]), version);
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
          if (['CLIENT_NETWORK_ERROR', 'LOGIN_REQUIRED', 'ACCOUNT_CHANGED', 'TARGET_MISMATCH'].includes(error.code))
            return { items, incomplete: true };
          if (['INSTALL_UNCONFIRMED', 'OUTCOME_UNKNOWN', 'SKILL_NOT_READY', 'NOT_PURCHASED', 'FORBIDDEN'].includes(error.code))
            break;
        }
      }
      return { items, incomplete: false };
    }
    const items = [];
    for (let i = 0; i < targets.length; i += width) {
      // 等本组在途读取收尾，再按输入顺序处理错误和提前结束的位置。
      const group = await Promise.allSettled(targets.slice(i, i + width).map(readTarget));
      for (const result of group) {
        if (result.status === 'rejected') throw result.reason;
        items.push(...result.value.items);
        if (result.value.incomplete) return { host, environment: env, items, incomplete: true };
      }
    }
    return { host, environment: env, items, accountContext: plan.skills.every(k=>k.startsWith("sph-")) ? conn.client.accountContext : undefined };
  } finally {
    if (!shared) await conn.close();
  }
}
export async function discoverSkills(
  root: string,
  target: 'local' | 'test-pc',
  env: string,
  filters: { query?: string; category?: string; source?: string } = {},
  shared?: Connection,
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = readConnection(root, target, host, env, shared);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    const items = await searchSkills(conn.client, AbortSignal.timeout(60000), filters);
    return { host, environment: env, items };
  } finally {
    if (!shared) await conn.close();
  }
}

export async function runTaskCommand(
  root: string,
  target: 'local' | 'test-pc',
  env: string,
  action: TaskCommand,
  args: Record<string, unknown>,
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = openConnection(root, target, host, resolveBackend(env));
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    const reply = await taskCommand(conn.client, action, args, AbortSignal.timeout(60000));
    return { host, environment: env, action, ...reply };
  } finally {
    await conn.close();
  }
}

export async function runScheduleCommand(
  root: string,
  target: 'local' | 'test-pc',
  env: string,
  args: {
    skillId: string;
    version?: string;
    taskName?: string;
    browserId?: string;
    params: Record<string, unknown>;
    plan: { at?: number; intervalSec?: number };
    operationId?: string;
  },
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  const disabledReason = disabledSkillReason(args.skillId);
  if (disabledReason) throw Error(disabledReason);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = openConnection(root, target, host, resolveBackend(env));
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    let params = { ...args.params };
    if (args.browserId) {
      let pickerKey = 'browser';
      try {
        const meta = await getSkill(conn.client, args.skillId, AbortSignal.timeout(30000), args.version);
        const found = parseLiveForm(meta.form).find((f) => f.type.toLowerCase() === 'browser-picker');
        if (found?.key) pickerKey = found.key;
      } catch {
        // 无法预读清单时回退默认字段名，交由客户端最终校验
      }
      if (params[pickerKey] === undefined) {
        params = { ...params, [pickerKey]: { browserIds: [args.browserId] } };
      }
    }
    const callArgs: Record<string, unknown> = {
      skillId: args.skillId,
      operationId: args.operationId ?? randomUUID(),
      params,
      plan: args.plan,
      ...(args.version ? { version: args.version } : {}),
      ...(args.taskName ? { taskName: args.taskName } : {}),
      ...(args.browserId ? { browserIds: [args.browserId] } : {}),
    };
    const reply = await taskCommand(conn.client, 'schedule_create', callArgs, AbortSignal.timeout(60000));
    return { host, environment: env, action: 'schedule_create' as const, ...reply };
  } finally {
    await conn.close();
  }
}

export async function main(args: string[]) {
  const [phrase = '', ...flags] = args;
  if (phrase === '--setup') return setupHost(project());
  // 场景运行与已有快捷下发隔离，禁止吞掉其他限制参数。
  if (phrase === '--sph' && flags.length === 4 && flags[2] === 'all' && flags[3] === '--run')
    return main(['--auto', flags[0], flags[1], '视频号', '--run']);
  if (phrase === '--skills') {
    const [device, environment, ...rest] = flags;
    if (!device || !['local', 'test-pc'].includes(device) || !isValidEnvironment(environment)) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--skills <local|test-pc> <auto|dev|test|prod|自定义> [--query 关键词] [--category 分类] [--source installed|purchased]' };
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
    return discoverSkills(project(), device as 'local' | 'test-pc', environment, filters);
  }
  if (phrase === '--browsers') {
    const [device, environment, ...rest] = flags;
    if (
      rest.length ||
      !device ||
      !['local', 'test-pc'].includes(device) ||
      !isValidEnvironment(environment)
    ) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--browsers <local|test-pc> <auto|dev|test|prod|自定义>' };
    }
    return inspectBrowsers(project(), device as 'local' | 'test-pc', environment);
  }
  if (phrase === '--schedule') {
    const [device, environment, skillId, ...rest] = flags;
    if (
      !device ||
      !['local', 'test-pc'].includes(device) ||
      !isValidEnvironment(environment) ||
      !skillId?.trim() ||
      skillId.startsWith('--')
    ) {
      process.exitCode = 2;
      return {
        status: 'BLOCKED',
        reason:
          '用法：--schedule <local|test-pc> <auto|dev|test|prod|自定义> <skillId> (--at <unixMs> | --interval <sec>) [--name <名>] [--version <版>] [--browser <id>] [--params <json> | --requests <file>]',
      };
    }
    const disabledReason = disabledSkillReason(skillId.trim());
    if (disabledReason) {
      process.exitCode = 2;
      return { status: 'BLOCKED', skillId: skillId.trim(), reason: disabledReason };
    }
    let at: number | undefined;
    let intervalSec: number | undefined;
    let taskName: string | undefined;
    let version: string | undefined;
    let browserId: string | undefined;
    let params: Record<string, unknown> = {};
    let paramsSet = false;
    const cur = [...rest];
    while (cur.length) {
      const f = cur.shift()!;
      if (f === '--at') {
        const v = Number(cur.shift());
        if (!Number.isSafeInteger(v) || v <= 0) throw Error('--at 必须为正整数 Unix 毫秒时间戳');
        at = v;
      } else if (f === '--interval') {
        const v = Number(cur.shift());
        if (!Number.isSafeInteger(v) || v < 60) throw Error('--interval 必须为不小于 60 的整数秒数');
        intervalSec = v;
      } else if (f === '--name') {
        taskName = cur.shift()?.trim();
        if (!taskName) throw Error('--name 不能为空');
      } else if (f === '--version') {
        version = cur.shift()?.trim();
        if (!version) throw Error('--version 不能为空');
      } else if (f === '--browser') {
        browserId = cur.shift()?.trim();
        if (!browserId) throw Error('--browser 不能为空');
      } else if (f === '--params') {
        if (paramsSet) throw Error('--params 和 --requests 只能选一个');
        const raw = cur.shift();
        if (!raw) throw Error('--params 缺少 JSON');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
          throw Error('--params 必须是 JSON 对象');
        params = parsed;
        paramsSet = true;
      } else if (f === '--requests') {
        if (paramsSet) throw Error('--params 和 --requests 只能选一个');
        const file = cur.shift();
        if (!file) throw Error('--requests 缺少文件路径');
        const parsed = read(file);
        const extracted = parsed?.requests?.[skillId]?.params ?? parsed?.params ?? parsed;
        if (!extracted || typeof extracted !== 'object' || Array.isArray(extracted))
          throw Error('--requests 中未找到有效 params 对象');
        params = extracted;
        paramsSet = true;
      } else {
        throw Error('不支持的选项：' + f);
      }
    }
    if ((at === undefined) === (intervalSec === undefined)) {
      throw Error('请指定 --at 或 --interval 其中之一');
    }
    const plan = at !== undefined ? { at } : { intervalSec };
    const res = await runScheduleCommand(
      project(),
      device as 'local' | 'test-pc',
      environment as 'dev' | 'test',
      { skillId, version, taskName, browserId, params, plan },
    );
    if (!res.ok) process.exitCode = 2;
    return res;
  }
  if (phrase === '--task') {
    const [device, environment, sub, ...rest] = flags;
    const map: Record<string, TaskCommand> = {
      logs: 'task_logs',
      history: 'task_history',
      get: 'task_get',
      result: 'task_result',
      list: 'task_list',
      'list-by-skill': 'task_list_by_skill',
      control: 'task_control',
      lookup: 'task_lookup',
      'retry-info': 'task_retry_info',
      retry: 'task_retry',
      sources: 'task_sources',
      targets: 'task_source_targets',
    };
    const action = sub ? map[sub] : undefined;
    if (!device || !['local', 'test-pc'].includes(device) || !isValidEnvironment(environment) || !action) {
      process.exitCode = 2;
      return { status: 'BLOCKED', reason: '用法：--task <local|test-pc> <auto|dev|test|prod|自定义> <logs|history|get|result|list|list-by-skill|control|lookup|retry-info|retry|sources|targets> [参数]' };
    }
    const argsObj: Record<string, unknown> = {};
    let localListLimit: number | undefined;
    const cur = [...rest];
    if (action === 'task_control') {
      if (cur.length < 2) throw Error('用法：--task <设备> <环境> control <taskUid> <pause|resume|stop|renew|top|high|normal|low>');
      argsObj.taskUid = cur.shift();
      argsObj.command = cur.shift();
    } else if (action === 'task_list_by_skill') {
      if (!cur.length) throw Error('请指定技能编号 skillId');
      argsObj.skillId = cur.shift();
    } else if (action === 'task_lookup') {
      if (!cur.length) throw Error('请指定操作号 operationId');
      argsObj.operationId = cur.shift();
    } else if (action === 'task_sources') {
      if (!cur.length) throw Error('请指定逗号分隔的技能编号 skillIds');
      const ids = cur.shift()!.split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
      if (!ids.length) throw Error('skillIds 不能为空');
      argsObj.skillIds = ids;
    } else if (action === 'task_source_targets') {
      if (cur.length < 2) throw Error('用法：--task <设备> <环境> targets <taskUid> <skillIdsCsv>');
      argsObj.taskUid = cur.shift();
      const ids = cur.shift()!.split(/[,，]+/).map((s) => s.trim()).filter(Boolean);
      if (!ids.length) throw Error('skillIds 不能为空');
      argsObj.skillIds = ids;
    } else if (action === 'task_result') {
      if (!cur.length) throw Error('用法：--task <设备> <环境> result <taskUid> [kind] [--generation N] [--page N] [--filter kept|duplicates|all]');
      argsObj.taskUid = cur.shift();
      if (cur.length && !cur[0].startsWith('--')) argsObj.kind = cur.shift();
    } else if (action !== 'task_list') {
      if (!cur.length) throw Error('请指定任务编号 taskUid');
      argsObj.taskUid = cur.shift();
    }
    while (cur.length) {
      const f = cur.shift()!;
      if (f === '--inputs') argsObj.inputs = true;
      else if (f === '--restore') argsObj.restore = true;
      else if (f === '--filter') {
        const v = cur.shift()?.trim();
        if (!v || !['kept', 'duplicates', 'all'].includes(v)) throw Error('--filter 仅支持 kept|duplicates|all');
        argsObj.filter = v;
      } else if (f === '--skill') {
        const v = cur.shift()?.trim();
        if (!v) throw Error('--skill 缺少参数');
        argsObj.skillId = v;
      } else if (f === '--query') {
        const v = cur.shift()?.trim();
        if (!v) throw Error('--query 缺少参数');
        argsObj.query = v;
      } else if (f === '--page' || f === '--limit' || f === '--offset' || f === '--version' || f === '--generation') {
        const v = Number(cur.shift());
        if (!Number.isSafeInteger(v) || v < 0) throw Error(f + ' 必须为非负整数');
        if (action === 'task_list' && f === '--limit') localListLimit = v;
        else argsObj[f.slice(2)] = v;
      } else throw Error('不支持的选项：' + f);
    }
    if (action === 'task_result' && !argsObj.kind) {
      const root = project();
      const hist = await runTaskCommand(root, device as 'local' | 'test-pc', environment as 'dev' | 'test', 'task_history', { taskUid: argsObj.taskUid, inputs: false });
      if (!hist.ok) { process.exitCode = 2; return hist; }
      const d = (hist.data ?? {}) as Record<string, any>;
      const gen = typeof argsObj.generation === 'number' ? argsObj.generation : (typeof d.task?.generation === 'number' ? d.task.generation : 0);
      const groups = Array.isArray(d.groups) ? d.groups : [];
      const tables: Record<string, unknown> = {};
      for (const g of groups) {
        if (!g?.kind) continue;
        const r = await runTaskCommand(root, device as 'local' | 'test-pc', environment as 'dev' | 'test', 'task_result', {
          taskUid: argsObj.taskUid,
          kind: g.kind,
          expectedGeneration: gen,
          page: typeof argsObj.page === 'number' && argsObj.page > 0 ? argsObj.page : 1,
          ...(argsObj.filter ? { filter: argsObj.filter } : {}),
        });
        tables[g.kind] = r.ok ? (r.data?.rows ?? r.data) : { ok: false, code: r.code, message: r.message };
      }
      return { host: hist.host, environment, action: 'task_result', ok: true, taskUid: argsObj.taskUid, generation: gen, groups, tables };
    }
    if (action === 'task_result') {
      const gen = argsObj.generation;
      delete argsObj.generation;
      if (gen !== undefined) argsObj.expectedGeneration = gen;
      else argsObj.expectedGeneration = 0;
      if (argsObj.page === undefined) argsObj.page = 1;
    }
    const res = await runTaskCommand(project(), device as 'local' | 'test-pc', environment as 'dev' | 'test', action, argsObj);
    if (action === 'task_list' && res.ok && localListLimit !== undefined && res.data && typeof res.data === 'object') {
      const d = res.data as Record<string, unknown>;
      if (Array.isArray(d.items)) res.data = { ...d, items: d.items.slice(0, localListLimit) };
      else if (Array.isArray(d.tasks)) res.data = { ...d, tasks: d.tasks.slice(0, localListLimit) };
    }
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
    const result = await resumeAutoBatch(project(), batchId, { apply });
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
  if (phrase === '--wx-chain') {
    const { runWxChain } = await import('./wx-chain.ts');
    const result = await runWxChain(project(), flags);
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
      if (envSet || !isValidEnvironment(flags[0]))
        throw Error('请指定一个有效的后端环境（示例：--env auto / dev / test / prod）');
      env = flags.shift()!;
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
