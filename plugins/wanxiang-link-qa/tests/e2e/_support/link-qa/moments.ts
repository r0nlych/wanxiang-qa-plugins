// 朋友圈发布专项核验、安全补漏与结果回流（仿 sph.ts 轻量独立模块，不写死剧本）
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordArtifact, stageFilesForDevice, type MomentItem } from './pool.ts';

export type MomentsPublicationRow = {
  account?: string;
  content_index?: number;
  status?: string;
  fail_reason?: string;
  publish_time?: string;
};

export type MomentsResumePlan = {
  safeToResume: boolean;
  frozenReasons: string[];
  pendingByAccount: Array<{
    account: string;
    items: Array<{ contentIndex: number; moment: MomentItem }>;
  }>;
  doneKeys: string[];
  failedKeys: string[];
  ambiguousKeys: string[];
};

const AMBIGUOUS_PUBLISH_RE = /发表结果不明|请在微信核对|结果未知|结果不明|unknown|ambiguous|needs_review|timeout|超时/i;

export function planMomentsResume(
  submitted: { accounts: string[]; moments: MomentItem[]; hide_tags?: string[]; remind_tags?: string[] },
  publicationRows: MomentsPublicationRow[] | undefined,
  opts?: { terminal?: string; disconnected?: boolean },
): MomentsResumePlan {
  const frozenReasons: string[] = [];
  const doneKeys: string[] = [];
  const failedKeys: string[] = [];
  const ambiguousKeys: string[] = [];
  const accounts = [...new Set((submitted.accounts ?? []).map((a) => String(a).trim()).filter(Boolean))];
  const moments = Array.isArray(submitted.moments) ? submitted.moments : [];

  if (!accounts.length || !moments.length) {
    return {
      safeToResume: false,
      frozenReasons: ['缺少原始提交的账号或朋友圈内容快照，无法计算续发清单'],
      pendingByAccount: [],
      doneKeys,
      failedKeys,
      ambiguousKeys,
    };
  }
  if (opts?.disconnected) {
    frozenReasons.push('任务查询断连或执行状态不明，已冻结自动补发，请先在微信相册核对');
  }
  const term = String(opts?.terminal ?? '').toLowerCase();
  if (!['completed', 'failed', 'stopped', 'cancelled'].includes(term)) {
    frozenReasons.push(`原任务当前状态为 ${term}，未进入明确终态，禁止自动补发`);
  }
  if (!Array.isArray(publicationRows)) {
    frozenReasons.push('缺少逐条 publication 明细，无法确认哪些条目已发表，禁止自动补发');
  }

  const byKey = new Map<string, MomentsPublicationRow>();
  for (const row of publicationRows ?? []) {
    const acct = String(row?.account ?? '').trim();
    const idx = Number(row?.content_index);
    if (!acct || !Number.isInteger(idx) || idx < 1 || idx > moments.length || !accounts.includes(acct)) {
      const badKey = `${acct || '?'}#${Number.isFinite(idx) ? idx : '?'}`;
      ambiguousKeys.push(badKey);
      frozenReasons.push(`存在越界或身份异常的发布明细（${badKey}），已冻结自动补发`);
      continue;
    }
    const key = `${acct}#${idx}`;
    if (byKey.has(key)) {
      ambiguousKeys.push(key);
      frozenReasons.push(`存在重复序号明细（${key}），已冻结自动补发`);
      continue;
    }
    byKey.set(key, row);
  }

  const pendingByAccount: MomentsResumePlan['pendingByAccount'] = [];
  for (const acct of accounts) {
    const pendingItems: Array<{ contentIndex: number; moment: MomentItem }> = [];
    for (let idx = 1; idx <= moments.length; idx++) {
      const key = `${acct}#${idx}`;
      const row = byKey.get(key);
      if (!row) {
        pendingItems.push({ contentIndex: idx, moment: moments[idx - 1] });
        continue;
      }
      const st = String(row.status ?? '').trim().toLowerCase();
      const reason = String(row.fail_reason ?? '').trim();
      if (st === 'done') {
        doneKeys.push(key);
      } else if (st === 'failed') {
        if (AMBIGUOUS_PUBLISH_RE.test(reason)) {
          ambiguousKeys.push(key);
          frozenReasons.push(`条目 ${key} 可能已点击发表（${reason}），已冻结自动补发，请先在微信核对`);
        } else {
          failedKeys.push(key);
          pendingItems.push({ contentIndex: idx, moment: moments[idx - 1] });
        }
      } else {
        ambiguousKeys.push(key);
        frozenReasons.push(`条目 ${key} 状态为 ${st || '空'}，无法确认是否已发表，已冻结自动补发`);
      }
    }
    if (pendingItems.length) {
      pendingByAccount.push({ account: acct, items: pendingItems });
    }
  }

  return {
    safeToResume: frozenReasons.length === 0,
    frozenReasons: [...new Set(frozenReasons)],
    pendingByAccount: frozenReasons.length === 0 ? pendingByAccount : [],
    doneKeys,
    failedKeys,
    ambiguousKeys: [...new Set(ambiguousKeys)],
  };
}

export function checkMomentsBatch(
  submitted: { accounts: string[]; moments: MomentItem[] },
  publicationRows: MomentsPublicationRow[] | undefined,
): {
  expectedTotal: number;
  doneCount: number;
  failedCount: number;
  ambiguousCount: number;
  missingCount: number;
  duplicateKeys: string[];
  outOfScopeAccounts: string[];
  failures: string[];
  ambiguous: string[];
} {
  const accounts = [...new Set((submitted.accounts ?? []).map((a) => String(a).trim()).filter(Boolean))];
  const moments = Array.isArray(submitted.moments) ? submitted.moments : [];
  const expectedTotal = accounts.length * moments.length;
  const failures: string[] = [];
  const ambiguous: string[] = [];
  const duplicateKeys: string[] = [];
  const outOfScopeAccounts: string[] = [];

  if (!Array.isArray(publicationRows)) {
    return {
      expectedTotal,
      doneCount: 0,
      failedCount: 0,
      ambiguousCount: 0,
      missingCount: expectedTotal,
      duplicateKeys,
      outOfScopeAccounts,
      failures: [],
      ambiguous: ['缺少逐条 publication 明细，不能仅凭进度条判成功'],
    };
  }

  const seen = new Set<string>();
  let doneCount = 0;
  let failedCount = 0;
  let ambiguousCount = 0;
  for (const row of publicationRows) {
    const acct = String(row?.account ?? '').trim();
    const idx = Number(row?.content_index);
    const key = `${acct || '?'}#${Number.isFinite(idx) ? idx : '?'}`;
    if (acct && accounts.length && !accounts.includes(acct)) {
      if (!outOfScopeAccounts.includes(acct)) outOfScopeAccounts.push(acct);
      failures.push(`出现超出提交范围的执行账号（${acct}）`);
    }
    if (!Number.isInteger(idx) || idx < 1 || idx > moments.length) {
      failures.push(`动态序号越界（${key}）`);
      continue;
    }
    if (seen.has(key)) {
      duplicateKeys.push(key);
      failures.push(`发现重复发布序号（${key}）`);
      continue;
    }
    seen.add(key);
    const st = String(row?.status ?? '').trim().toLowerCase();
    const reason = String(row?.fail_reason ?? '').trim();
    if (st === 'done') doneCount++;
    else if (st === 'failed') {
      if (AMBIGUOUS_PUBLISH_RE.test(reason)) {
        ambiguousCount++;
        ambiguous.push(`条目 ${key} 发表结果不明（${reason}），请在微信核对`);
      } else {
        failedCount++;
        failures.push(`条目 ${key} 发布失败${reason ? `（${reason}）` : ''}`);
      }
    } else {
      ambiguousCount++;
      ambiguous.push(`条目 ${key} 状态待核（${st || '空'}）`);
    }
  }
  const missingCount = Math.max(0, expectedTotal - seen.size);
  if (missingCount > 0) failures.push(`发布明细缺漏 ${missingCount} 条（预期 ${expectedTotal} 条，实得 ${seen.size} 条）`);

  return {
    expectedTotal,
    doneCount,
    failedCount,
    ambiguousCount,
    missingCount,
    duplicateKeys,
    outOfScopeAccounts,
    failures,
    ambiguous,
  };
}

export function recordPublishedMoments(
  root: string,
  info: {
    taskUid: string;
    batch: string;
    device: string;
    environment: string;
    accounts: string[];
    moments: MomentItem[];
    publishedAt?: string;
    skillId?: string;
  },
): string {
  const key = `wx_published_moments:${info.device}:${info.environment}`;
  recordArtifact(root, key, {
    artifactType: 'wx_published_moments',
    device: info.device,
    environment: info.environment,
    taskUid: info.taskUid,
    skillId: info.skillId ?? 'com.wanfan.wx-batch-timeline',
    updatedAt: info.publishedAt ?? new Date().toISOString(),
    items: info.moments.map((m, i) => ({
      batch: info.batch,
      taskUid: info.taskUid,
      accounts: info.accounts,
      contentIndex: i + 1,
      text: m.text,
      mediaCount: m.media.length,
      mediaKinds: m.media.map((x) => x.kind),
    })),
  });
  return key;
}

export async function resumeMomentsBatch(
  root: string,
  batchId: string,
  opts: {
    apply?: boolean;
    dispatchFn?: (root: string, plan: any, opts?: any, runtime?: any) => Promise<any>;
    stageFn?: typeof stageFilesForDevice;
    replacePaths?: (value: unknown, paths: Map<string, string>) => any;
  } = {},
) {
  const cleanId = String(batchId ?? '').trim();
  if (!cleanId || /[\\/]|\.\./.test(cleanId)) {
    return { status: 'BLOCKED' as const, mode: opts.apply ? 'apply' : 'dry-run', reason: '批次号无效' };
  }
  const snapFile = resolve(root, 'data/private/link-qa/auto-submissions', `${cleanId}.json`);
  if (!existsSync(snapFile)) {
    return {
      status: 'BLOCKED' as const,
      mode: opts.apply ? 'apply' : 'dry-run',
      batch: cleanId,
      reason: `未找到批次 ${cleanId} 的本地提交快照，无法计算续发清单`,
    };
  }
  const saved = JSON.parse(readFileSync(snapFile, 'utf8'));
  const entry = saved.submissions?.find((item: any) => item.skillId === 'com.wanfan.wx-batch-timeline');
  const snap = entry ? { ...saved, ...entry } : saved;
  if (entry && (!entry.taskUid || entry.status !== 'RECORDED'))
    return { status: 'BLOCKED' as const, batch: cleanId, reason: '朋友圈提交回执不明确，不能续发' };
  const submittedParams = snap?.submittedParams ?? {};
  const accounts = Array.isArray(submittedParams.accounts) ? submittedParams.accounts.map(String) : [];
  const moments = Array.isArray(submittedParams.moments) ? submittedParams.moments as MomentItem[] : [];
  if (!accounts.length || !moments.length) {
    return {
      status: 'BLOCKED' as const,
      mode: opts.apply ? 'apply' : 'dry-run',
      batch: cleanId,
      reason: '该批次快照不包含 accounts/moments 列表，不适用朋友圈续发',
    };
  }

  const dispatchFn = opts.dispatchFn ?? (await import('./dispatch.ts')).dispatch;
  let collected: any;
  let disconnected = false;
  let terminal = '';
  let rawPubRows: MomentsPublicationRow[] | undefined;
  let publicationRows: MomentsPublicationRow[] | undefined;
  try {
    const rep = await dispatchFn(
      root,
      {
        action: 'report',
        target: snap.device === 'local' ? 'local' : 'test-pc',
        explicitTarget: true,
        scenario: 'normal',
        skills: ['wx-batch-timeline-qa'],
        latest: true,
        failedOnly: false,
      },
      { id: cleanId, querySkill: 'wx-batch-timeline-qa', resultFilter: 'kept', onEvidence: (r: any) => { collected = r; } },
      {
        hooks: {
          collectFailedFinal: true,
          onRawRows: (uid: string, rows: Record<string, unknown[]>) => {
            if (snap.taskUid && snap.taskUid !== uid) { disconnected = true; return; }
            if (Array.isArray(rows?.publication)) rawPubRows = rows.publication as MomentsPublicationRow[];
          },
        },
      },
    );
    const row = Array.isArray(rep) ? undefined : entry
      ? rep?.rows?.find((r: any) => r.skillId === entry.skillId) : rep?.rows?.[0];
    if (row?.tasks?.length > 1 || (snap.taskUid && row?.tasks?.[0]?.taskUid &&
        row.tasks[0].taskUid !== snap.taskUid)) disconnected = true;
    terminal = String(row?.rawStatus ?? row?.state ?? row?.tasks?.[0]?.outcome ?? '');
    const pub = rawPubRows ?? collected?.evidence?.rows?.publication;
    if (Array.isArray(pub)) publicationRows = pub;
  } catch {
    disconnected = true;
  }

  const plan = planMomentsResume(
    {
      accounts,
      moments,
      hide_tags: Array.isArray(submittedParams.hide_tags) ? submittedParams.hide_tags : undefined,
      remind_tags: Array.isArray(submittedParams.remind_tags) ? submittedParams.remind_tags : undefined,
    },
    publicationRows,
    { terminal, disconnected },
  );

  if (!opts.apply) {
    return {
      status: plan.safeToResume ? 'RECORDED' as const : 'BLOCKED' as const,
      mode: 'dry-run' as const,
      batch: cleanId,
      terminal: terminal || undefined,
      plan,
    };
  }

  if (!plan.safeToResume) {
    return {
      status: 'BLOCKED' as const,
      mode: 'apply' as const,
      batch: cleanId,
      reason: '存在结果不明或非终态记录，已冻结自动补发，请先在微信核对',
      plan,
    };
  }
  if (!plan.pendingByAccount.length) {
    return {
      status: 'PASS' as const,
      mode: 'apply' as const,
      batch: cleanId,
      reason: '全部条目均已完成，无需补发',
      submittedBatches: [],
      plan,
    };
  }

  const stageFn = opts.stageFn ?? stageFilesForDevice;
  const replaceFn = opts.replacePaths ?? (await import('./dispatch.ts')).replacePathsDeep;
  const submittedBatches: Array<{ account: string; count: number; contentIndices: number[]; batch?: string; status: string }> = [];

  for (const grp of plan.pendingByAccount) {
    const localMedia = grp.items
      .flatMap((x) => x.moment.media.map((m) => m.path))
      .filter((p) => existsSync(p));
    let nextMoments = grp.items.map((x) => x.moment);
    if (snap.device === 'test-pc' && localMedia.length) {
      const pathMap = stageFn('test-pc', localMedia, `resume-${cleanId}`);
      nextMoments = replaceFn(nextMoments, pathMap);
    }
    const nextParams: Record<string, any> = {
      ...submittedParams,
      accounts: [grp.account],
      moments: nextMoments,
    };
    const res = await dispatchFn(
      root,
      {
        action: 'wait',
        target: snap.device === 'local' ? 'local' : 'test-pc',
        explicitTarget: true,
        scenario: 'normal',
        skills: ['wx-batch-timeline-qa'],
        latest: false,
        failedOnly: false,
      },
      {
        input: {
          host: snap.host,
          environment: snap.environment,
          requests: {
            [snap.skillId || 'com.wanfan.wx-batch-timeline']: {
              version: snap.version,
              params: nextParams,
              scenario: 'normal',
            },
          },
        },
      },
    );
    const outBatch = Array.isArray(res) ? undefined : res?.batch;
    const outRow = Array.isArray(res) ? undefined : res?.rows?.[0];
    submittedBatches.push({
      account: grp.account,
      count: grp.items.length,
      contentIndices: grp.items.map((x) => x.contentIndex),
      batch: outBatch,
      status: String(outRow?.rawStatus ?? outRow?.state ?? outRow?.status ?? 'RECORDED'),
    });
  }

  return {
    status: 'RECORDED' as const,
    mode: 'apply' as const,
    batch: cleanId,
    submittedBatches,
    plan,
  };
}
