// 单步用例执行器（Activity 层）：从 auto.ts 拆出，专管单技能前置补采、上传、预检、提交、核验与产物回流。
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ARTIFACT_PRODUCERS,
  extractSocialArtifacts,
  recordArtifact,
  stageFileForDevice,
  stageFilesForDevice,
} from './pool.ts';
import { checkMomentsBatch, recordPublishedMoments } from './moments.ts';
import {
  checkSocialOutcome,
  detectActionKind,
  fillParamsFromPool,
  genericVerify,
  parseLiveForm,
  type AutoFillOverrides,
  type SocialActionKind,
} from './live-engine.ts';
import type { Profile, Report } from './report.ts';
import { profileFor, type Plan } from './route.ts';
import type { inspectWechat } from './wechat-inspect.ts';
import type { dispatch, forms } from './dispatch.ts';

export type CaseRunnerSpec = {
  version: string;
  params: Record<string, any>;
  scenario: 'normal' | 'negative';
  browserIds?: string[];
};

export type CaseRunnerContext = {
  root: string;
  runId: string;
  device: 'local' | 'test-pc';
  host: string;
  environment: string;
  mode: 'plan' | 'check' | 'run';
  isBatch: boolean;
  enqueue: boolean;
  fetchPlan: Plan;
  registry: Record<string, Profile>;
  browserId?: string;
  browserName?: string;
  defaultWechatQueryAcct?: string;
  sourceUid?: string;
  actionKey?: string;
  actionsArg?: SocialActionKind[];
  currentLinks: Map<string, { uid: string; urls: string[] }>;
  pending: Map<string, { spec: CaseRunnerSpec; result: any }>;
  sharedAutoOvr: (profile: Profile) => AutoFillOverrides;
  buildSpec: (
    skillKey: string,
    liveItem: { version: string; form: Record<string, any>[]; input_schema?: Record<string, any>[] },
    baseOvr: AutoFillOverrides,
    allowAutoFill?: boolean,
  ) => { ovr: AutoFillOverrides; filled: ReturnType<typeof fillParamsFromPool>; allowAutoFill: boolean };
  extractEvidenceRows: (report: Report | undefined) => Record<string, any[]> | undefined;
  replacePathsDeep: (value: unknown, paths: Map<string, string>) => any;
  isMonitorSkill: (p: Profile) => boolean;
  platformKeyOf: (platform: string) => 'douyin' | 'xhs' | 'sph' | undefined;
  formsFn: typeof forms;
  wechatFn: typeof inspectWechat;
  dispatchFn: typeof dispatch;
  fillFn: typeof fillParamsFromPool;
  verifyFn: typeof genericVerify;
  recordArtifactFn: typeof recordArtifact;
  stageSingle?: typeof stageFileForDevice;
  now?: () => Date;
};

export type AutoSubmissionSnapshot = {
  batch: string;
  taskUid?: string;
  skillId: string;
  skill: string;
  device: 'local' | 'test-pc';
  host: string;
  environment: string;
  version: string;
  createdAt: string;
  submittedParams: Record<string, any>;
};

export function saveAutoSubmissionSnapshot(root: string, snapshot: AutoSubmissionSnapshot): void {
  try {
    const snapDir = resolve(root, 'data/private/link-qa/auto-submissions');
    mkdirSync(snapDir, { recursive: true });
    writeFileSync(
      resolve(snapDir, `${snapshot.batch}.json`),
      JSON.stringify(snapshot, null, 2) + '\n',
      'utf8',
    );
  } catch {
    // 私有快照写入失败不影响主流程回报
  }
}

export function cacheOutputs(
  ctx: Pick<
    CaseRunnerContext,
    'root' | 'device' | 'environment' | 'currentLinks' | 'extractEvidenceRows' | 'platformKeyOf' | 'recordArtifactFn' | 'now'
  >,
  profile: Profile,
  taskUid: string | undefined,
  evidence: Report | undefined,
  detail?: Record<string, unknown[]>,
  baseline = false,
): string[] {
  const stored: string[] = [];
  const now = (ctx.now ? ctx.now() : new Date()).toISOString();
  const rows = detail ?? ctx.extractEvidenceRows(evidence);
  const platKey = ctx.platformKeyOf(profile.platform);
  if (rows && platKey) {
    const extracted = extractSocialArtifacts(rows, platKey, profile.skillId);
    for (const [art, urls] of Object.entries(extracted)) {
      if (!Array.isArray(urls) || !urls.length) continue;
      if (baseline && taskUid && ARTIFACT_PRODUCERS[art as keyof typeof ARTIFACT_PRODUCERS]?.skillId === profile.skillId) {
        ctx.currentLinks.set(art, { uid: taskUid, urls });
      }
      ctx.recordArtifactFn(ctx.root, `${art}:${ctx.device}:${ctx.environment}:${profile.skillId}`, {
        artifactType: art as any,
        device: ctx.device,
        environment: ctx.environment,
        taskUid,
        skillId: profile.skillId,
        updatedAt: now,
        items: urls,
      });
      stored.push(`${art}(${urls.length})`);
    }
  }
  if (taskUid) {
    ctx.recordArtifactFn(ctx.root, `task_result:${ctx.device}:${ctx.environment}:${profile.skillId}`, {
      artifactType: 'task_result',
      device: ctx.device,
      environment: ctx.environment,
      taskUid,
      skillId: profile.skillId,
      taskName: profile.name,
      updatedAt: now,
      items: [{ taskUid, skillId: profile.skillId, taskName: profile.name }],
    });
    stored.push('task_result');
  }
  return stored;
}

export async function executeOneCase(
  ctx: CaseRunnerContext,
  skillKey: string,
  liveItem: { version: string; form: Record<string, any>[]; input_schema?: Record<string, any>[] },
  caseMeta: { id: string; label: string; kind: 'baseline' | 'branch' | 'negative' },
  overrides: AutoFillOverrides,
  preFilled?: ReturnType<typeof fillParamsFromPool>,
  observe?: (uid: string, rows: Record<string, unknown[]>, params: Record<string, any>) => void,
) {
  const {
    root,
    runId,
    device,
    host,
    environment,
    mode,
    isBatch,
    enqueue,
    fetchPlan,
    registry,
    browserId,
    browserName,
    defaultWechatQueryAcct,
    sourceUid,
    actionKey,
    actionsArg,
    pending,
    sharedAutoOvr,
    buildSpec,
    extractEvidenceRows,
    replacePathsDeep,
    isMonitorSkill,
    formsFn,
    wechatFn,
    dispatchFn,
    fillFn,
    verifyFn,
    recordArtifactFn,
    stageSingle,
  } = ctx;

  const profile = profileFor(skillKey, registry);
  const isNeg = caseMeta.kind === 'negative';
  const isMonitor = isMonitorSkill(profile) && !isNeg;
  const stop = (summary: string) => ({
    mode,
    status: 'BLOCKED' as const,
    caseId: caseMeta.id,
    caseLabel: caseMeta.label,
    caseKind: caseMeta.kind,
    skill: profile.name,
    skillId: profile.skillId,
    version: liveItem.version,
    device,
    environment,
    summary,
    issues: [summary],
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
      device,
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
            device,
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
              accountId: defaultWechatQueryAcct,
              updatedAt: (ctx.now ? ctx.now() : new Date()).toISOString(),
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
            device,
            environment,
            rawForm: upItem.form,
            overrides: { mode: 'normal', ...(upProfile.resource === 'browser' && browserId ? { browserId } : {}) },
          });
          if (upFilled.missingArtifacts.length) {
            upstreamHints.push(`上游技能「${upProfile.name}」也缺少前置数据，未继续递归`);
            continue;
          }
          let upEvidence: Report | undefined;
          const upstreamRows = new Map<string, Record<string, unknown[]>>();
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
              onEvidence: (r) => {
                upEvidence = r;
              },
            },
            {
              hooks: {
                onRawRows: (uid, rows) => {
                  upstreamRows.set(uid, rows);
                },
                onSphRows: (uid, rows) => {
                  upstreamRows.set(uid, rows);
                },
              },
            },
          );
          if (Array.isArray(upBatch)) continue;
          const upRow = upBatch.rows[0];
          const upTaskUid = upRow?.knownIds?.[0] ?? upRow?.taskUid ?? upRow?.tasks?.[0]?.taskUid;
          const upState = upRow?.rawStatus ?? upRow?.state ?? upRow?.tasks?.[0]?.outcome;
          const saved =
            pid.startsWith('com.wanfan.sph-') && (!upTaskUid || upState !== 'completed')
              ? []
              : cacheOutputs(ctx, upProfile, upTaskUid, upEvidence, upTaskUid ? upstreamRows.get(upTaskUid) : undefined);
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

  const missing = filled.missingArtifacts.find(
    (m) =>
      ['wechat_account', 'moments', 'notify_email'].includes(m.type) ||
      (profile.skillId.endsWith('-action') && ['task_result', 'xhs_author_url', 'douyin_author_url'].includes(m.type)),
  );
  if (missing) {
    return stop(
      missing.producer?.label && missing.producer.label !== '已登录微信账号'
        ? missing.producer.label
        : missing.type === 'wechat_account'
          ? '未检测到已登录微信账号'
          : '缺少必要数据：' + missing.type,
    );
  }

  const fields = parseLiveForm(liveItem.form);
  const picker = fields.find((f) => f.type === 'task-source-picker');
  if (profile.skillId.endsWith('-action') && (sourceUid || profile.platform === '视频号')) {
    const source = picker && filled.params[picker.key];
    const modeField = fields.find((f) => /^source_?mode$/i.test(f.key));
    if (
      !sourceUid ||
      !actionKey ||
      source?.taskUid !== sourceUid ||
      (modeField && filled.params[modeField.key] !== 'task')
    ) {
      return stop('互动需指定匹配的来源任务及单个目标，请用 --source-task 和 --key');
    }
    source.selection = { mode: 'include', keys: [actionKey] };
  }
  if (profile.skillId === 'com.wanfan.sph-action') {
    const requested = actionsArg ?? ['like'];
    const switches = fields.filter((f) => ['switch', 'checkbox'].includes(f.type) && detectActionKind(f));
    for (const field of switches) {
      const action = detectActionKind(field)!;
      filled.params[field.key] = requested.includes(action);
    }
    if (!switches.some((f) => filled.params[f.key])) return stop('视频号没有匹配的互动动作');
  }
  if (profile.platform === '视频号' && !isNeg && filled.missingArtifacts.length) {
    return stop('缺少上游数据：' + filled.missingArtifacts.map((m) => m.producer?.label ?? m.type).join('、'));
  }

  if (mode !== 'plan' && device === 'test-pc' && filled.generatedFiles.length) {
    let paths: Map<string, string>;
    try {
      paths = stageFilesForDevice(
        'test-pc',
        filled.generatedFiles,
        runId,
        stageSingle ? { stageSingle } : undefined,
      );
    } catch (err) {
      const summary = profile.name + '：临时文件上传失败';
      return {
        mode,
        status: 'BLOCKED' as const,
        caseId: caseMeta.id,
        caseLabel: caseMeta.label,
        caseKind: caseMeta.kind,
        skill: profile.name,
        skillId: profile.skillId,
        version: liveItem.version,
        device,
        environment,
        summary,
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

  const reqSpec: CaseRunnerSpec = {
    version: liveItem.version,
    params: filled.params,
    scenario: isNeg ? 'negative' : 'normal',
    ...(profile.resource === 'browser' && browserId ? { browserIds: [browserId] } : {}),
  };
  const reqInput = {
    host,
    environment,
    requests: { [profile.skillId]: reqSpec },
  };

  if (mode === 'check') {
    const pre = await dispatchFn(root, { ...runPlan, action: 'preflight' }, { input: reqInput });
    if (Array.isArray(pre)) throw Error('预检返回格式异常');
    const row = pre.rows[0] as any;
    const valid = row?.validation?.valid ?? null;
    const blockedRow = row?.status === 'BLOCKED';
    const failedRow = row?.status === 'FAIL' || valid === false;
    const status = blockedRow ? 'BLOCKED' : failedRow ? 'FAIL' : 'RECORDED';
    const issues: string[] = [];
    if (row?.reason && (blockedRow || failedRow)) issues.push(row.reason);
    const diags = Array.isArray(row?.validation?.diagnostics) ? row.validation.diagnostics : [];
    for (const d of diags) {
      if (d && typeof d.path === 'string' && typeof d.reason === 'string') {
        issues.push(`${d.path}：${d.reason}`);
      }
    }
    if (row?.validation?.missingKeys?.length) {
      issues.push('缺少必填项：' + row.validation.missingKeys.join('、'));
    }
    if (row?.validation?.invalidKeys?.length) {
      issues.push('参数格式有误：' + row.validation.invalidKeys.join('、'));
    }
    if (row?.validation?.ignoredKeys?.length) {
      issues.push('以下参数可能不会生效：' + row.validation.ignoredKeys.join('、'));
    }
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
  const details = new Map<string, Record<string, unknown[]>>();
  const duplicateWorks = new Map<string, unknown[]>();
  const batch = await dispatchFn(
    root,
    { ...runPlan, action: submitAction },
    {
      input: reqInput,
      onEvidence: (r) => {
        collected = r;
      },
    },
    {
      hooks: {
        onRawRows: (uid, rows) => {
          details.set(uid, rows);
        },
        onSphRows: (uid, rows) => {
          details.set(uid, rows);
        },
        onSphDuplicateWorks: (uid, rows) => {
          duplicateWorks.set(uid, rows);
        },
      },
    },
  );
  if (Array.isArray(batch)) throw Error('执行返回格式异常');
  let row = batch.rows[0] as any;
  let task = row?.tasks?.[0];
  const taskUid = row?.knownIds?.[0] ?? row?.taskUid ?? task?.taskUid;
  let terminal = row?.rawStatus ?? row?.state ?? task?.outcome;
  let monitorRunning = false;
  if (
    isNeg &&
    (row?.status === 'BLOCKED' ||
      [row?.code, row?.queryCode].some(
        (code) =>
          code &&
          [
            'LOGIN_REQUIRED',
            'NOT_PURCHASED',
            'SKILL_NOT_READY',
            'PROFILE_REQUIRED',
            'MAIN_UNAVAILABLE',
            'CLIENT_READ_FAILED',
            'CLIENT_NETWORK_ERROR',
            'ACCOUNT_CHANGED',
          ].includes(code),
      ))
  ) {
    return {
      ...stop(row.reason || '前置条件不满足，无法验证负向用例'),
      code: row.code ?? row.queryCode,
      batch: batch.batch,
      taskUid,
    };
  }

  if (isMonitor && row?.submission === 'accepted' && taskUid) {
    terminal = 'accepted';
    try {
      const prog = await dispatchFn(root, { ...runPlan, action: 'progress', latest: true }, { id: batch.batch });
      if (!Array.isArray(prog) && prog.rows[0]) {
        row = prog.rows[0];
        task = row.tasks?.[0];
        terminal = row?.rawStatus ?? row?.state ?? task?.outcome ?? 'accepted';
        monitorRunning =
          terminal === 'running' &&
          !row.queryCode &&
          row.status === 'RECORDED' &&
          (task?.taskUid ?? row.taskUid ?? row.knownIds?.[0]) === taskUid;
      }
    } catch {
      terminal = 'accepted';
    }
  }

  if (!isNeg && batch.batch) {
    saveAutoSubmissionSnapshot(root, {
      batch: batch.batch,
      taskUid,
      skillId: profile.skillId,
      skill: profile.name,
      device,
      host,
      environment,
      version: liveItem.version,
      createdAt: (ctx.now ? ctx.now() : new Date()).toISOString(),
      submittedParams: filled.params,
    });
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
    const { checkSph } = await import('./sph.ts');
    const slug = profile.skillId.split('.').pop()!;
    const rows = (detail?.custom ?? []) as Record<string, any>[];
    const sources =
      detail && duplicateWorks.has(taskUid)
        ? { ...detail, video: [...(detail.video ?? []), ...duplicateWorks.get(taskUid)!] }
        : detail;
    const checked = sources && checkSph(slug, filled.params, sources);
    const problems = checked?.failures ?? [];
    let missingMsg = !rows.length ? '缺少本轮有效结果明细' : '';
    if (slug === 'sph-author' && (!sources?.video?.length || sources.video.some((v) => !(v as any)?.author_url))) {
      missingMsg = '缺少作品发布者归属证据';
    }
    if (slug === 'sph-action') {
      const check = checkSocialOutcome({ skillId: profile.skillId, params: filled.params, tables: detail ?? {}, actionKey });
      problems.push(...check.failures);
      if (checked && 'missingReceipts' in checked && checked.missingReceipts?.length) {
        missingMsg = checked.missingReceipts.join('、');
      }
      if (rows.some((r) => !(r.user_id || r.unique_id || r.user_key || r.author_url || r.target_url || r.uid))) {
        missingMsg = '缺少互动对象身份';
      }
    }
    if (slug === 'sph-user' && rows.some((r) => !(r.user_id || r.unique_id || r.user_key || r.author_url))) {
      missingMsg = '缺少用户身份';
    }
    if (slug === 'sph-keyword' && !sources?.video?.length) missingMsg = '缺少本轮作品来源';
    if (problems.length) {
      verification.issues.push(...problems);
      verification.verdict = 'FAIL';
      verification.summary = problems.join('、');
    } else if (missingMsg) {
      verification.missingEvidence.push(missingMsg);
      verification.verdict = 'UNVERIFIED';
      verification.summary = missingMsg;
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
  const cachedArtifacts =
    completed && verification.verdict !== 'FAIL' && !caseMeta.id.startsWith('compare-')
      ? cacheOutputs(ctx, profile, taskUid, collected, detail, caseMeta.kind === 'baseline' && verification.verdict === 'PASS')
      : !isNeg && isMonitor && taskUid
        ? cacheOutputs(ctx, profile, taskUid, undefined)
        : [];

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
}
