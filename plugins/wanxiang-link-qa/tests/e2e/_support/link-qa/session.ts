// 一个操作只下发一次，分任务收集事实。业务结论留给 Agent。
import { record, safeHost, safeId, validGeneration, type Profile, type Check } from './report.ts';
import { SchemaError, explicitRefusal, explain, preflightNote, validVersion } from './runtime.ts';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { ReadRefusal } from './rpc.ts';
export type Context = { host: string; skillId: string; version: string };
export type Request = {
  host: string;
  skillId: string;
  resource: Profile['resource'];
  params: unknown;
  operationId: string;
};
export type Preflight = Context & {
  code?: string;
  ready: boolean;
  tables?: string[];
  platformLogin?: import('./report.ts').Report['platformLogin'];
  reason?: string;
  raw?: Record<string, unknown>;
  fields?: import('./report.ts').Report['validation'];
};
export type Receipt = Context & {
  state: 'accepted' | 'rejected' | 'unknown';
  taskUid?: string;
  ids?: string[];
  by?: 'mcp' | 'client';
  code?: string;
  raw?: Record<string, unknown>;
};
export type Final = Context & {
  tables?: string[];
  tableStats?: Record<string, { count?: number; duplicates?: number; collected?: number }>;
  taskUid: string;
  generation?: number;
  rawStatus?: string;
  waitReason?: string;
  progress?: { finished: number; total: number };
  state: string;
  raw?: Record<string, unknown>;
};
export type Scope = Context & { taskUid: string; generation?: number };
export type Intent = 'preflight' | 'negative' | 'normal';
export interface Transport {
  readonly source?: 'live' | 'simulation';
  readonly intent?: Intent;
  readonly operationId?: string;
  preflight: (request: Request, signal: AbortSignal) => Promise<Preflight>;
  submit: (
    request: Context & { operationId: string; params: unknown },
    signal: AbortSignal,
  ) => Promise<Receipt>;
  wait: (request: Context & { taskUid: string }, signal: AbortSignal) => Promise<Final>;
  collect: (request: Scope, signal: AbortSignal) => Promise<unknown>;
}
export async function execute(
  profile: Profile,
  host: string,
  params: unknown,
  adapter?: Transport,
  timeoutMs = 120000,
  submitOnly = false,
) {
  const run = record(profile, adapter?.source ?? (adapter ? 'simulation' : 'live'));
  let stage = '执行前检查',
    attempted = false;
  const finish = (status: Check['status'], reason: string) => {
    run.step(stage, { status, reason });
    return run.result();
  };
  if (safeHost(host)) run.identity.host = host;
  if (!adapter) return finish('BLOCKED', '未提供新版受控连接和执行范围，未提交任务');
  if (!safeHost(host) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
    return finish('BLOCKED', '缺少有效目标或等待时限');
  const controller = new AbortController(),
    signal = controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Error());
    }, timeoutMs);
  });
  const limit = <T>(op: Promise<T>) => Promise.race([op, deadline]);
  const { skillId, resource } = profile;
  try {
    const intent = adapter.intent ?? 'normal';
    const operationId = adapter.operationId ?? randomUUID();
    run.identity.operationId = operationId;
    run.identity.intent = intent;
    const data = structuredClone(params);
    const pre = await limit(
      adapter.preflight(
        { host, skillId, resource, params: structuredClone(data), operationId },
        signal,
      ),
    );
    if (pre?.host !== host || pre.skillId !== skillId ||
        (pre.ready && (intent === 'negative' || pre.version !== '') && !validVersion(pre.version)))
      return finish('BLOCKED', '目标、业务或版本不匹配');
    const ctx = { host, skillId, version: pre.version };
    if (intent === 'preflight' && validVersion(pre.version)) run.identity.version = pre.version;
    if (pre.tables) run.identity.resultKinds = pre.tables;
    if (pre.platformLogin) run.identity.platformLogin = pre.platformLogin;
    if (pre.code && /^[A-Z][A-Z_0-9]{0,63}$/.test(pre.code)) run.identity.code = pre.code;
    if (pre.fields) run.identity.validation = pre.fields;
    if (intent === 'preflight') {
      stage = '只读预检';
      run.identity.raw = pre.raw;
      if (!pre.fields) return finish('BLOCKED', pre.reason ?? '预检不可用');
      run.identity.reviewNote = preflightNote(skillId, data, pre.fields.ignoredKeys);
      const note = pre.fields.valid === false ? '表单校验拒绝，请核对缺少或无效的字段'
        : pre.fields.valid === true ? '表单校验未拒绝，业务条件尚未验证'
        : '仍需客户端检查，请核对待验字段和实际资源';
      return finish('RECORDED', note + '，未提交');
    }
    if (!pre.ready || signal.aborted)
      return finish('BLOCKED', pre.reason ?? '本次请求未准备完成，未提交');
    run.step(stage, { status: 'RECORDED', reason: '本次请求已绑定目标与技能' });
    stage = '提交';
    attempted = true;
    const ack = await limit(adapter.submit({ ...ctx, operationId, params: data }, signal));
    if (ack?.host !== host || ack.skillId !== skillId ||
        (ctx.version && ack.version && ack.version !== ctx.version)) {
      run.identity.outcome = 'unknown';
      return finish('UNVERIFIED', '回执身份不符，禁止重发');
    }
    if (validVersion(ack.version)) ctx.version = run.identity.version = ack.version;
    const ids = [...new Set([...(ack.ids ?? []), ...(ack.taskUid ? [ack.taskUid] : [])])].filter(
      safeId,
    );
    Object.assign(run.identity, {
      raw: ack.raw,
      taskIds: ids,
      taskUid: ids.length === 1 && ack.state === 'accepted' ? ids[0] : undefined,
      rejectedBy: ack.by,
      outcome: ack.state,
      code: ack.code,
      expectedError:
        intent === 'negative' &&
        profile.negative &&
        isDeepStrictEqual(data, profile.negative.sample())
          ? profile.negative.expected
          : undefined,
    });
    if (ack.state === 'rejected')
      return finish(
        ack.code === 'LOCAL_CLAIM_FAILED' ? 'BLOCKED' : 'RECORDED',
        ack.code === 'LOCAL_CLAIM_FAILED' ? '未取得本地操作号，未提交' : '已记录拒绝回执',
      );
    if (ack.state !== 'accepted' || !ids.length)
      return finish('UNVERIFIED', '受理情况未核齐，保留已知编号，禁止重发');
    run.step(stage, { status: 'RECORDED', reason: '已受理，任务号见 taskIds' });
    if (submitOnly || intent === 'negative') return run.result();
    stage = '等待终态';
    run.identity.tasks = [];
    for (const taskUid of ids) {
      const sub = record(profile, run.result().mode);
      Object.assign(sub.identity, { ...ctx, taskUid, operationId });
      try {
        const final = await limit(adapter.wait({ ...ctx, taskUid }, signal));
        const r = await limit(assess(sub, profile, ctx, taskUid, final, adapter, signal, true));
        run.identity.tasks.push(taskEvidence(r, taskUid));
      } catch (error) {
        if (error instanceof ReadRefusal)
          sub.identity.raw = { ...sub.identity.raw, queryError: error.raw };
        sub.step(stage, { status: 'UNVERIFIED', reason: '查询异常或超时，未重发' });
        run.identity.tasks.push(taskEvidence(sub.result(), taskUid));
      }
    }
    return finish(
      run.identity.tasks.some((t) => t.status === 'UNVERIFIED') ? 'UNVERIFIED' : 'RECORDED',
      '已按任务号分别记录查询情况',
    );
  } catch (error) {
    if (!attempted && error instanceof SchemaError) return finish('BLOCKED', error.message);
    if (error instanceof ReadRefusal) {
      run.identity.raw = error.raw;
      run.identity.code = error.code;
      run.identity.rejectedBy = error.by;
      if (!attempted && error.code === 'TOOL_UNAVAILABLE')
        return finish('BLOCKED', '当前 MCP 未公布所需工具');
      if (
        !attempted &&
        (explicitRefusal(error.code) ||
          ['CLIENT_NETWORK_ERROR', 'MAIN_UNAVAILABLE'].includes(error.code))
      )
        return finish('BLOCKED', explain(error.code));
      return finish(
        attempted ? 'UNVERIFIED' : 'BLOCKED',
        error.by === 'client'
          ? '客户端明确拒绝本次请求'
          : error.by === 'mcp'
            ? 'MCP 未开放或拦截了本次请求'
            : '未取得有效读取结果',
      );
    }
    if (attempted && stage === '提交') run.identity.outcome = 'unknown';
    return attempted
      ? finish('UNVERIFIED', '调用异常或超时，执行情况未核齐，禁止重发')
      : finish('BLOCKED', '前置检查异常或超时，未提交');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// 只关联同一操作中的任务，原始状态、代次和错误独立记录。
export function taskEvidence(
  r: import('./report.ts').Report,
  taskUid: string,
  file?: string,
): import('./report.ts').TaskEvidence {
  const { generation, outcome, rawStatus, waitReason, raw, counts, evidence, elapsedMs, status } =
    r;
  return {
    taskUid,
    queryCode: r.code,
    generation,
    outcome,
    rawStatus,
    waitReason,
    raw,
    counts,
    evidence,
    elapsedMs,
    status,
    file,
  };
}
export function canCollect(final: Final, collectFailedFinal = false) {
  if (final.waitReason === 'needs_review') return false;
  if (final.state === 'completed') return !final.rawStatus || final.rawStatus === 'completed';
  return collectFailedFinal && validGeneration(final.generation) &&
    final.rawStatus === final.state && ['failed', 'stopped', 'cancelled'].includes(final.state);
}

export async function assess(
  run: ReturnType<typeof record>,
  profile: Profile,
  ctx: Context,
  taskUid: string,
  final: Final,
  adapter: Transport,
  signal: AbortSignal,
  collect: boolean,
  collectFailedFinal = false,
) {
  const done = (status: Check['status'], reason: string) => {
    run.step('收集证据', { status, reason });
    return run.result();
  };
  if (
    final.host !== ctx.host ||
    final.skillId !== ctx.skillId ||
    final.version !== ctx.version ||
    final.taskUid !== taskUid
  )
    return done('UNVERIFIED', '任务身份不符，未关联结果');
  const { generation, rawStatus, waitReason, raw } = final;
  if (final.tables) run.identity.resultKinds = final.tables;
  if (final.tableStats) {
    for (const [kind, stat] of Object.entries(final.tableStats)) {
      if (!safeId(kind) || !stat || typeof stat !== 'object') continue;
      if (validGeneration(stat.count)) run.counts['dedupKept.' + kind] = stat.count;
      if (validGeneration(stat.duplicates)) run.counts['dedupDuplicates.' + kind] = stat.duplicates;
      if (validGeneration(stat.collected)) run.counts['dedupCollected.' + kind] = stat.collected;
    }
  }
  Object.assign(run.identity, {
    outcome: final.state,
    rawStatus,
    waitReason,
    raw,
    generation: validGeneration(generation) ? generation : undefined,
  });
  if (validGeneration(final.progress?.finished) && validGeneration(final.progress?.total)) {
    run.counts.finished = final.progress.finished;
    run.counts.target = final.progress.total;
  }
  if (!collect || !canCollect(final, collectFailedFinal))
    return done(final.state === 'unknown' ? 'UNVERIFIED' : 'RECORDED', '已记录当前任务状态');
  const proof: any = await adapter.collect({ ...ctx, taskUid, generation }, signal);
  if (
    !proof ||
    proof.host !== ctx.host ||
    proof.skillId !== ctx.skillId ||
    proof.version !== ctx.version ||
    proof.taskUid !== taskUid ||
    proof.generation !== generation
  )
    return done('UNVERIFIED', '结果身份或代次不一致，未关联明细');
  for (const kind of run.identity.resultKinds ?? profile.tables) {
    for (const field of ['tableCounts', 'duplicateRows']) {
      const value = proof.observed?.[field]?.[kind];
      if (validGeneration(value)) run.counts[field + '.' + kind] = value;
    }
  }
  run.identity.evidence = { rows: proof.rows, generationKnown: validGeneration(generation) };
  return done(
    proof.incomplete || !validGeneration(generation) ? 'UNVERIFIED' : 'RECORDED',
    proof.incomplete
      ? '未返回完整结果'
      : validGeneration(generation)
        ? '已记录该轮次的结果'
        : '缺少执行代次，只记录可见结果',
  );
}
