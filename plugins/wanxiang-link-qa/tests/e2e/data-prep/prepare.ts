// 统一程序调用入口：输入测试场景数据契约、目标设备与运行环境，输出结构化测试数据、文件引用、数据来源、原始快照与缺失原因。
import { createMcpWechatSource, createProvidedWechatSource, newWechatState, prepareWechat, resolveGenericBinding, resolveRunId, type WechatRuntimeState } from './wechat.ts';
import { prepareSocial } from './social.ts';
import { createMaterialContext, resolveAssetRef, defaultWorkspaceRoot, type MaterialContext } from './materials.ts';
import { isInside } from './files.ts';
import { getRecipe, listRecipes, requireRecipe, validateCatalog, EXPECTED_TOTAL_SKILLS, WORKBOOK_TEMPLATES } from './catalog.ts';
import { TaskResultPool } from './task-results.ts';
import type {
  DataPrepContract,
  DataPrepRequest,
  DataPrepResult,
  FileRef,
  MissingReason,
  Platform,
  DataSourceRef,
  SnapshotRef,
} from './types.ts';

function dedupFiles(files: FileRef[]): FileRef[] {
  const map = new Map<string, FileRef>();
  for (const f of files) {
    const key = f.scope + '|' + f.path; if (map.get(key)?.kind === 'template' && f.kind !== 'template') continue;
    if (!map.has(key)) map.set(key, f);
  }
  return [...map.values()];
}

function dedupSources(sources: DataSourceRef[]): DataSourceRef[] {
  const map = new Map<string, DataSourceRef>();
  for (const s of sources) {
    const key = [s.type, s.id, s.path, s.tag, s.caseKey, s.taskUid, s.accountId, s.detail].join('|');
    if (!map.has(key)) map.set(key, s);
  }
  return [...map.values()];
}

function dedupSnapshots(snaps: SnapshotRef[]): SnapshotRef[] {
  const map = new Map<string, SnapshotRef>();
  for (const s of snaps) {
    const key = s.kind + '|' + s.path;
    if (!map.has(key)) map.set(key, s);
  }
  return [...map.values()];
}

function dedupMissing(list: MissingReason[]): MissingReason[] {
  const map = new Map<string, MissingReason>();
  for (const m of list) {
    const key = m.code + '|' + (m.slot || '') + '|' + m.message;
    const prev = map.get(key);
    if (!prev || (m.blocking && !prev.blocking)) map.set(key, m);
  }
  return [...map.values()];
}

function emptyResult(contract: Partial<DataPrepContract>, mode: 'offline' | 'live', missing: MissingReason[]): DataPrepResult {
  const now = new Date().toISOString();
  return {
    contractType: 'data-prep-result',
    schemaVersion: '1.0',
    scenarioId: contract.scenarioId || 'unknown-scenario',
    skillId: contract.skillId || 'unknown-skill',
    slug: contract.slug || 'unknown',
    skillName: contract.skillName || '未知技能',
    platform: (contract.platform as Platform) || 'wechat',
    driver: (contract.driver as DataPrepResult['driver']) || 'browser',
    kind: (contract.kind as DataPrepResult['kind']) || 'normal',
    offlineOnly: contract.offlineOnly !== false,
    status: 'BLOCKED',
    mode,
    verification: {
      scope: mode === 'offline' ? 'offline-verification' : 'real-environment-preparation',
      realEnvironment: mode === 'live',
      businessExecutionVerified: false,
      note: mode === 'offline' ? '离线验证未通过：缺少必要输入或素材' : '真实环境备数未完成：缺少必要数据或环境能力',
    },
    runId: 'invalid',
    generatedAt: now,
    data: {},
    bindings: {},
    files: [],
    sources: [],
    snapshots: [],
    missing,
    warnings: [],
    coverage: { acquisition: [], noPrep: false },
  };
}

export async function prepareData(request: DataPrepRequest): Promise<DataPrepResult> {
  const contract = request?.contract;
  if (!contract || typeof contract !== 'object' || contract.contractType !== 'data-prep') {
    return emptyResult(contract || {}, 'offline', [{ code: 'INVALID_REQUEST', message: '请求缺少合法的 data-prep 数据契约（contractType 必须为 data-prep）', required: true, blocking: true }]);
  }
  if (!request.target || typeof request.target.device !== 'string' || !request.target.environment) {
    return emptyResult(contract, request.options?.mode || (contract.offlineOnly ? 'offline' : 'live'), [{ code: 'INVALID_TARGET', message: '请求缺少目标设备或运行环境（target.device / target.environment）', required: true, blocking: true }]);
  }
  if (!request.runtime || typeof request.runtime.privateRoot !== 'string' || !request.runtime.privateRoot.trim()) {
    return emptyResult(contract, request.options?.mode || (contract.offlineOnly ? 'offline' : 'live'), [{ code: 'INVALID_RUNTIME', message: '请求缺少运行时私有目录 privateRoot，禁止写入共享素材目录', required: true, blocking: true }]);
  }
  const recipe = getRecipe(contract.slug);
  if (!recipe) {
    return emptyResult(contract, request.options?.mode || (contract.offlineOnly ? 'offline' : 'live'), [{ code: 'SKILL_NOT_REGISTERED', message: '未在 42 技能备数目录中登记该技能: ' + String(contract.slug), required: true, blocking: true }]);
  }
  const mode: 'offline' | 'live' = request.options?.mode || (contract.offlineOnly ? 'offline' : 'live');
  const catalogWarnings: string[] = [];
  if (recipe.skillId !== contract.skillId) catalogWarnings.push('场景技能标识 ' + contract.skillId + ' 与备数目录登记 ' + recipe.skillId + ' 不一致，已按 slug=' + contract.slug + ' 备数');
  const runtime = {
    ...request.runtime,
    dryRun: request.runtime.dryRun === true || request.options?.dryRun === true,
    workspaceRoot: request.runtime.workspaceRoot ? request.runtime.workspaceRoot : defaultWorkspaceRoot(),
  };
  const provided = request.provided || {};
  const runId = resolveRunId({ ...request, runtime });
  const state: WechatRuntimeState = newWechatState();
  state.missing = [];
  const warnings: string[] = [...catalogWarnings];
  const extraFiles: FileRef[] = [];
  const extraSources: DataSourceRef[] = [];

  // 1) 素材上下文与共享根
  const mc = createMaterialContext(runtime, { mode, provided });
  const ctx: MaterialContext = mc.ctx;
  if (isInside(ctx.roots.assetsRoot, runtime.privateRoot) || isInside(ctx.roots.sharedMediaRoot, runtime.privateRoot)) {
    return emptyResult(contract, mode, [{ code: 'PRIVATE_ROOT_INSIDE_SHARED', message: '运行时私有目录不能位于共享测试素材目录内，禁止写入共享素材仓', required: true, blocking: true }]);
  }
  state.missing.push(...mc.missing);
  warnings.push(...mc.warnings);
  if (!recipe.noPrep && mc.missing.some((m) => m.code === 'ASSETS_ROOT_NOT_FOUND')) {
    // 共享素材缺失对需要素材的技能是阻塞项，保持原样
  } else if (recipe.noPrep) {
    state.missing = state.missing.filter((m) => m.code !== 'ASSETS_ROOT_NOT_FOUND');
  }

  // 2) 契约声明的素材引用统一校验
  for (const ref of contract.assetRefs || []) {
    const resolved = resolveAssetRef(ref, ctx);
    if (!resolved.ok) {
      state.missing.push(resolved.missing);
      continue;
    }
    extraFiles.push(resolved.asset.file);
    extraSources.push(resolved.asset.file.source);
    if (resolved.asset.offlineOnly && mode === 'live' && request.options?.forbidOfflineAssetsInLive !== false) {
      warnings.push('场景声明了离线合成素材 ' + ref.path + (ref.tag ? '#' + ref.tag : '') + '；真实环境不会将其作为真实目标，仅作为格式/对照参考');
    }
  }

  // 3) 按平台执行备数
  let moduleState: WechatRuntimeState;
  if (contract.platform === 'wechat') {
    let provider = request.providers?.wechat;
    if (!provider && provided.wechat) provider = createProvidedWechatSource(provided, runtime.now);
    if (!provider && mode === 'live') {
      const pluginRoot = process.env.WANXIANG_QA_ROOT || runtime.workspaceRoot || defaultWorkspaceRoot();
      provider = createMcpWechatSource({ root: pluginRoot, target: request.target, environment: request.target.environment });
    }
    const r = await prepareWechat({ ...request, runtime }, ctx, provider, { mode, runId });
    moduleState = r.state;
  } else {
    const pool = await TaskResultPool.build(ctx, provided, request.providers?.taskResults, { mode, platform: contract.platform, runtimeNow: runtime.now });
    warnings.push(...pool.warnings);
    const r = await prepareSocial({ ...request, runtime }, ctx, pool, { mode, runId });
    moduleState = r.state;
    if (moduleState.data.sourceTask || (moduleState.data.targets as { origin?: string } | undefined)?.origin === 'task-results') {
      moduleState.sources.push(...pool.sources);
    }
    if (pool.records.length && (moduleState.data.sourceTask || (moduleState.data.targets as { origin?: string } | undefined)?.origin === 'task-results')) {
      moduleState.data.taskResultsUsed = pool.records.filter((x) => x.completed).map((x) => ({ taskUid: x.taskUid, skillSlug: x.skillSlug, platform: x.platform, observedAt: x.observedAt }));
    }
  }

  state.missing.push(...moduleState.missing);
  state.warnings.push(...moduleState.warnings);
  state.files.push(...extraFiles, ...moduleState.files);
  state.sources.push(...extraSources, ...moduleState.sources);
  state.snapshots.push(...moduleState.snapshots);
  state.bindings = { ...moduleState.bindings };
  state.data = { ...moduleState.data };
  warnings.push(...moduleState.warnings);

  // 4) 清理重复项与通用绑定补全
  state.missing = dedupMissing(state.missing);
  const resolvedSlots = new Set(Object.keys(state.bindings));
  for (const b of contract.dynamicBindings || []) {
    if (resolvedSlots.has(b.slot)) continue;
    if (state.bindings[b.slot]) continue;
    const resolved = resolveGenericBinding(b, { ...request, runtime }, state, mode, ctx);
    if (resolved) {
      state.bindings[b.slot] = resolved;
    } else if (b.required) {
      state.bindings[b.slot] = {
        slot: b.slot,
        kind: b.kind,
        required: true,
        value: null,
        status: 'missing',
        source: { type: 'provided-input', detail: '槽位未解析' },
      };
      state.missing.push({
        code: 'BINDING_UNRESOLVED',
        message: '无法为槽位 ' + b.slot + '（' + b.kind + '）解析数据；选择规则: ' + (b.selectionRule || '未提供'),
        required: true,
        blocking: true,
        slot: b.slot,
        detail: { kind: b.kind },
      });
    }
  }
  // 授权范围仅做提醒，不实现执行调度
  if (mode === 'live') {
    for (const b of contract.dynamicBindings || []) {
      if (b.authScope && !(contract.authScopes || []).includes(b.authScope)) {
        warnings.push('槽位 ' + b.slot + ' 需要授权范围 ' + b.authScope + '，场景 authScopes 未声明（备数不拦截执行授权，由调度/执行模块核验）');
      }
    }
  }
  // dryRun 不写入文件：移除本次运行的生成文件引用？保留计划引用但标记 verified=false？这里保留引用并标注 warning。
  if (runtime.dryRun) {
    warnings.push('dryRun 模式：未写入快照/生成文件，文件路径仅为计划路径');
  }

  state.files = dedupFiles(state.files);
  state.sources = dedupSources(state.sources);
  state.snapshots = dedupSnapshots(state.snapshots);
  state.missing = dedupMissing(state.missing);
  const uniqueWarnings = [...new Set(warnings.filter(Boolean))];
  const blocking = state.missing.some((m) => m.blocking);
  const generatedAt = runtime.now || new Date().toISOString();
  const result: DataPrepResult = {
    contractType: 'data-prep-result',
    schemaVersion: '1.0',
    scenarioId: contract.scenarioId,
    skillId: contract.skillId,
    slug: contract.slug,
    skillName: contract.skillName,
    platform: contract.platform,
    driver: contract.driver,
    kind: contract.kind,
    offlineOnly: contract.offlineOnly,
    status: blocking ? 'BLOCKED' : 'READY',
    mode,
    verification: {
      scope: mode === 'offline' ? 'offline-verification' : 'real-environment-preparation',
      realEnvironment: mode === 'live',
      businessExecutionVerified: false,
      note:
        mode === 'offline'
          ? '离线验证：基于共享合成素材与提供的合成快照完成备数校验，不代表真实客户端/业务通过'
          : '真实环境准备：数据来自受控 MCP/私有快照/任务结果，备数完成不代表业务执行或验收通过',
    },
    runId,
    generatedAt,
    data: state.data,
    bindings: state.bindings,
    files: state.files,
    sources: state.sources,
    snapshots: state.snapshots,
    missing: state.missing,
    warnings: uniqueWarnings,
    coverage: {
      acquisition: recipe.acquisition,
      noPrep: recipe.noPrep,
      ...(recipe.noPrepReason ? { noPrepReason: recipe.noPrepReason } : {}),
    },
  };
  return result;
}

export type SkillCoverageItem = {
  slug: string;
  skillId: string;
  qaSkillName: string;
  name: string;
  platform: Platform;
  driver: string;
  noPrep: boolean;
  noPrepReason?: string;
  acquisition: string[];
  exportable: boolean;
  interfaceNeeds: string[];
};

export function computeCoverage(slug?: string): { total: number; counts: Record<Platform, number>; items: SkillCoverageItem[]; valid: boolean; errors: string[] } {
  const checked = validateCatalog();
  const items = (slug ? [requireRecipe(slug)] : listRecipes()).map((r) => ({
    slug: r.slug,
    skillId: r.skillId,
    qaSkillName: r.qaSkillName,
    name: r.name,
    platform: r.platform,
    driver: r.driver,
    noPrep: r.noPrep,
    noPrepReason: r.noPrepReason,
    acquisition: r.acquisition,
    exportable: true,
    interfaceNeeds: r.interfaceNeeds || [],
  }));
  return { total: EXPECTED_TOTAL_SKILLS, counts: checked.counts, items, valid: checked.ok, errors: checked.errors };
}

export { listRecipes, validateCatalog, WORKBOOK_TEMPLATES, EXPECTED_TOTAL_SKILLS };
export { EXPECTED_PLATFORM_COUNTS } from './catalog.ts';
