import { explicitRefusal, validVersion, timing, schema, SchemaError } from './runtime.ts';
// 正式接口映射。授权、现场登录、执行代次和独立取证由可信宿主提供，不从样本读取。
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, ReadRefusal, type Rpc } from './rpc.ts';
import { canCollect } from './session.ts';
import { rawReply, safeHost, safeId, validGeneration, type Profile } from './report.ts';
import type {
  Context,
  Intent,
  Scope,
  Transport,
  Request,
  Receipt,
  Final,
  Preflight,
} from './session.ts';

type Params = Record<string, unknown>;

export type Args = {
  skillId: string;
  version?: string;
  params: Params;
  mode: 'normal' | 'negative';
  operationId: string;
  taskName: string;
  browserId?: string;
  browserIds?: string[];
};
export type Options = {
  device?: 'local' | 'test-pc';
  accountContext?: string;
  expectedGeneration?: number;
  collectFailedFinal?: boolean;
  // 名称仅用于客户端显示。
  scenarioName?: string;
  host: string;
  backend: string;
  version: string;
  intent: Intent;
  resourceId?: string;
  browserIds?: string[];
  resultFilter?: 'kept' | 'duplicates' | 'all';
  pollMs?: number;
  operationId?: string;
  source: 'live' | 'simulation';
  // 完整分页通过校验后，向同批场景传递原始明细。
  onRawRows?: (uid:string, rows:Record<string,unknown[]>)=>void;
  onSphRows?: (uid:string, rows:Record<string,unknown[]>)=>void;
  onSphDuplicateWorks?: (uid: string, rows: unknown[]) => void;
  recordAttempt?: (args: Args) => void;
  generation?: (
    request: Context & { taskUid: string },
    signal: AbortSignal,
  ) => Promise<number | undefined>;
};
export const isValidIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^com\.aicodespark\.worker3-app(?:\.[A-Za-z0-9_-]+)?$/.test(value);
export const backends: Record<string, string> = {
  dev: 'dev.worker3-admin-web.aicodespark.com',
  test: 'test.worker3-admin-web.wfdev.cn',
  prod: 'worker3-admin-web.aicodespark.com',
  auto: 'auto',
};
export const isValidEnvironment = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value);
export const resolveBackend = (env: string): string =>
  Object.hasOwn(backends, env) ? backends[env] : env;
export const isValidBackend = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value === 'auto' ||
    Object.values(backends).includes(value) ||
    /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (o: any): o is Params => !!o && typeof o === 'object' && !Array.isArray(o);
const ids = (v: unknown) => (Array.isArray(v) ? v.filter(safeId) : []);
// 没有显式提供异常参数时才使用业务样本。
export function negativeSample(profile: Profile) {
  if (profile.negative) return profile.negative.sample();
  throw Error('没有登记异常样本');
}
export function prepareCall(profile: Profile, opt: Options, params: unknown): Args {
  const operationId = opt.operationId ?? randomUUID();
  if (
    !uuid.test(operationId) ||
    ((opt.version !== '' || opt.intent === 'negative') && !validVersion(opt.version)) ||
    !object(params) ||
    !safeHost(opt.host) ||
    !isValidBackend(opt.backend) ||
    !['normal', 'negative', 'preflight'].includes(opt.intent)
  )
    throw Error('请求范围无效');
  // 显示名随 JSON 传给客户端，只检查非空与长度，不用作任务号、文件名或授权范围。
  if (
    opt.scenarioName !== undefined &&
    (typeof opt.scenarioName !== 'string' ||
      !opt.scenarioName.trim() ||
      opt.scenarioName.trim().length > 128)
  )
    throw new SchemaError('任务名称应为 1 至 128 个非空字符');
  if (
    opt.intent !== 'preflight' &&
    profile.resource === 'browser' &&
    !opt.resourceId?.trim() &&
    !opt.browserIds?.length
  )
    throw Error('需要指定一个资源');
  // 不扫描或改写业务字段。仅保护离线数据使用的虚拟路由。
  if (
    opt.intent !== 'preflight' &&
    [opt.resourceId, ...(opt.browserIds ?? [])].some((id) => id?.startsWith('QA_OFFLINE'))
  )
    throw Error('离线档案不可用于实际请求');
  // 业务字段保持原值，浏览器路由只在请求外层指定，不覆盖 params。
  const args: Args = {
    skillId: profile.skillId,
    ...(opt.version ? { version: opt.version } : {}),
    operationId,
    taskName: opt.scenarioName ?? 'QA-' + profile.slug + '-' + operationId,
    mode: opt.intent === 'negative' ? 'negative' : 'normal',
    params: structuredClone(params),
  };
  if (opt.browserIds !== undefined) {
    if (
      opt.resourceId !== undefined ||
      !Array.isArray(opt.browserIds) ||
      !opt.browserIds.length ||
      opt.browserIds.some((id) => typeof id !== 'string' || !id.trim())
    )
      throw Error('档案路由不明确');
    args.browserIds = [...opt.browserIds];
  }
  if (profile.resource === 'browser' && opt.resourceId) args.browserId = opt.resourceId;
  if (!equal(JSON.parse(JSON.stringify(args)), args)) throw Error('参数无法无损编码');
  return args;
}
export type Installation = {
  operationId: string;
  state: 'unknown' | 'refused' | 'unverified' | 'verified';
  version?: string;
  code?: string;
};
// 一次连接对应一次批次。安装失败或回执存疑时，同技能后续组不能重装或提交。
const attempts = new WeakMap<Client, Map<string, Installation>>();
export async function loadSkill(
  c: Client, profile: Profile, pin: string | undefined, signal: AbortSignal,
  prepare?: { host: string; backend: string; record: (i: Installation) => void },
) {
  const { skillId } = profile;
  const query = { skillId, ...(pin ? { version: pin } : {}) };
  const previous = attempts.get(c)?.get(skillId);
  if (prepare && previous && previous.state !== 'verified') {
    prepare.record(previous);
    throw new ReadRefusal({ code: previous.code ?? 'INSTALL_UNCONFIRMED' });
  }
  try {
    return schema(profile, await c.read('skill_get', query, signal), pin);
  } catch (error) {
    if (!prepare || !(error instanceof ReadRefusal) || error.by !== 'client' ||
        error.code !== 'SKILL_NOT_READY' || previous) throw error;
  }
  if (!c.has('skill_install')) throw new ReadRefusal({ code: 'TOOL_UNAVAILABLE' });
  const operationId = randomUUID();
  const fact: Installation = { operationId, state: 'unknown' };
  if (!attempts.has(c)) attempts.set(c, new Map());
  attempts.get(c)!.set(skillId, fact);
  prepare.record(fact);
  try {
    const reply = await c.call('skill_install', { ...query, operationId }, signal);
    if (reply.operationId !== undefined && reply.operationId !== operationId)
      throw new ReadRefusal({ code: 'INSTALL_UNCONFIRMED' });
    if (!reply.ok) {
      if (reply.code !== 'OUTCOME_UNKNOWN' && reply.rejectedBy) fact.state = 'refused';
      throw new ReadRefusal(reply);
    }
    const installed = reply.data;
    if (installed?.skillId !== skillId || !validVersion(installed.version) ||
        (pin && installed.version !== pin) || installed.success === false)
      throw new ReadRefusal({ code: 'INSTALL_UNCONFIRMED' });
    fact.version = installed.version;
    fact.state = 'unverified';
    c.invalidateSkill(skillId);
    const info = await c.probe(signal);
    if (info.target !== prepare.host || !isValidIdentifier(info.identifier) || (prepare.backend !== 'auto' && info.backend !== prepare.backend))
      throw new ReadRefusal({ code: 'TARGET_MISMATCH' });
    // 未固定版本时仍询问市场现行版本，防止安装期间发生二次切版。
    const current = await c.read('skill_get', query, signal);
    if (current.skillId !== skillId || current.version !== installed.version)
      throw new ReadRefusal({ code: 'VERSION_MISMATCH' });
    const ready = schema(profile, current, pin);
    fact.state = 'verified';
    return ready;
  } catch (error) {
    fact.code = error instanceof ReadRefusal ? error.code : 'INSTALL_UNCONFIRMED';
    throw error instanceof ReadRefusal ? error : new ReadRefusal({ code: fact.code });
  }
}

export class Controlled implements Transport {
  readonly operationId: string;
  readonly intent: Intent;
  readonly source: Options['source'];
  private opt: Options;
  private profile: Profile;
  private client: Client;
  private planned?: Args;
  private checked = false;
  private accepted = new Set<string>();
  private final?: Final;
  constructor(rpc: Rpc | Client, profile: Profile, options: Options) {
    this.opt = { ...options };
    this.profile = profile;
    this.client = rpc instanceof Client ? rpc : new Client(rpc, options.host);
    this.operationId = options.operationId ?? randomUUID();
    this.intent = options.intent;
    this.source = options.source;
  }
  // 普通提交只核对目标设备和档案。仅显式预检或缺版本的负向请求需要读取表单。
  async preflight(req: Request, signal: AbortSignal): Promise<Preflight> {
    const { host, backend } = this.opt;
    const { skillId, resource } = this.profile;
    const ctx = { host, skillId, version: '' };
    const block = (reason: string, code?: string) => ({ ...ctx, ready: false, reason, code });
    if (
      this.checked ||
      req.operationId !== this.operationId ||
      req.host !== host ||
      req.skillId !== skillId ||
      req.resource !== resource
    )
      return block('目标不符或已使用');
    this.checked = true;
    const c = this.client;
    await c.init(signal);
    const info = await c.probe(signal);
    if (info.target !== host || !isValidIdentifier(info.identifier) || (backend !== 'auto' && info.backend !== backend))
      return block('设备或环境不符', 'TARGET_MISMATCH');
    if(this.opt.accountContext && this.opt.accountContext!==c.accountContext)throw Error('提交账号已变化');
    const preview = this.intent === 'preflight';
    const meta = preview || (this.intent === 'negative' && !this.opt.version)
      ? await loadSkill(c, this.profile, this.opt.version || undefined, signal)
      : undefined;
    const version = meta?.version ?? this.opt.version;
    ctx.version = this.opt.version = version;
    if (
      !preview &&
      resource !== 'browser' &&
      (this.opt.resourceId !== undefined || this.opt.browserIds !== undefined)
    )
      return block('当前 MCP 无法绑定指定的非浏览器资源，未提交', 'RESOURCE_UNSUPPORTED');
    if (resource === 'browser' && !this.opt.browserIds && !this.opt.resourceId) {
      const flatten = (rows: any[]): any[] =>
        rows.flatMap((f) =>
          f ? [f, ...flatten(Array.isArray(f.children) ? f.children : [])] : [],
        );
      const picker = flatten(meta?.form ?? []).find((f) => f.type === 'browser-picker');
      const engines = Array.isArray(picker?.engines) ? picker.engines : [];
      const id = this.opt.resourceId ?? (await c.browser(this.profile.platform, engines, signal));
      if (!id) return block('无法确定唯一的目标浏览器档案，未提交', 'TARGET_UNRESOLVED');
      // 自动选择的档案用显式名单限定在一个目标，首次缺包交给 MCP 处理。
      if (this.intent === 'normal') this.opt.browserIds = [id];
      else this.opt.resourceId = id;
    }
    const args = prepareCall(
      this.profile,
      { ...this.opt, operationId: this.operationId },
      req.params,
    );
    const platformLogin = resource === 'browser' ? ('unverified' as const) : undefined;
    if (!preview) {
      if (!c.has('task_create')) return block('当前 MCP 未公布创建任务工具', 'TOOL_UNAVAILABLE');
      this.planned = args;
      return { ...ctx, ready: true, platformLogin };
    }
    const reply = await c.call(
      'skill_validate',
      {
        skillId,
        version,
        params: args.params,
        ...(args.browserId ? { browserId: args.browserId } : {}),
        ...(args.browserIds ? { browserIds: args.browserIds } : {}),
      },
      signal,
    );
    if (!reply.ok) throw new ReadRefusal(reply);
    const result = reply.data;
    if (result.skillId !== skillId || result.version !== version)
      return block('预检回执身份不一致');
    const keys = (name: string) => (Array.isArray(result[name]) ? result[name].filter(safeId) : []);
    const fields: NonNullable<Preflight['fields']> = {
      scope: result.scope === 'marketForm' ? 'marketForm' : undefined,
      status: ['valid', 'invalid', 'needs_client_check'].includes(result.status) ? result.status : undefined,
      valid: typeof result.valid === 'boolean' ? result.valid : null,
      missingKeys: keys('missingKeys'),
      invalidKeys: keys('invalidKeys'),
      ignoredKeys: keys('ignoredKeys'),
      uncheckedKeys: keys('uncheckedKeys'),
      uncertainIntegerKeys: keys('uncertainIntegerKeys'),
      truncatedKeys: keys('truncatedKeys'),
    };
    if (this.profile.platform === '微信' && meta?.form.length) {
      const declared = new Set<string>();
      function visit(nodes: any[]) {
        for (const f of nodes) {
          const key = f?.bindKey || f?.key;
          if (safeId(key)) declared.add(key);
          if (Array.isArray(f?.children)) visit(f.children);
        }
      }
      visit(meta.form);
      fields.declaredKeys = [...declared];
      fields.providedKeys = fields.declaredKeys.filter(k => Object.hasOwn(args.params, k));
    }
    return { ...ctx, ready: false, fields, tables: meta?.tables, platformLogin, raw: rawReply(reply) };
  }
  async submit(
    req: Context & { operationId: string; params: unknown },
    signal: AbortSignal,
  ): Promise<Receipt> {
    const args = this.planned;
    this.planned = undefined;
    const ctx = { host: this.opt.host, skillId: this.profile.skillId, version: this.opt.version };
    if (
      !args ||
      req.operationId !== args.operationId ||
      req.host !== ctx.host ||
      req.skillId !== ctx.skillId ||
      req.version !== ctx.version ||
      !equal(req.params, args.params)
    )
      throw Error('提交请求与本轮准备内容不符');
    signal.throwIfAborted();
    try {
      this.opt.recordAttempt?.(args);
    } catch {
      return { ...ctx, state: 'rejected', code: 'LOCAL_CLAIM_FAILED' };
    }
    const r = await this.client.call('task_create', args, signal);
    const d = r.data;
    // 保留原始顺序和所有编号，关联的是本次操作，不推测任务与档案一一对应。
    const known = [...new Set([...ids(d?.taskIds), ...ids(r.taskIds), ...ids([d?.taskUid])])];
    const base = { ...ctx, raw: rawReply(r), ids: known, code: r.code, by: r.rejectedBy };
    const unknown: Receipt = { ...base, state: 'unknown' };
    if (
      (r.operationId !== undefined && r.operationId !== this.operationId) ||
      r.outcome === 'unknown' ||
      ['INCOMPLETE_BATCH', 'OUTCOME_UNKNOWN', 'NO_SESSION_RECEIPT'].includes(r.code)
    )
      return unknown;
    if (!r.ok) {
      if (known.length) return unknown;
      return ['denied', 'invalid_input', 'not_submitted', 'cancelled'].includes(r.outcome) ||
        (['client', 'mcp'].includes(r.rejectedBy) && explicitRefusal(r.code)) ||
        r.code === 'FORBIDDEN'
        ? { ...base, state: 'rejected' }
        : unknown;
    }
    if (
      r.operationId !== this.operationId ||
      r.outcome !== 'accepted' ||
      d?.skillId !== ctx.skillId ||
      (ctx.version && validVersion(d.version) && d.version !== ctx.version) ||
      !known.length ||
      r.complete === false ||
      d.complete === false ||
      [r.expectedCount, d.expectedCount].some((n) => n != null && n !== known.length) ||
      [r.taskIds, d.taskIds].some(
        (list) =>
          list !== undefined &&
          (!Array.isArray(list) ||
            list.length !== known.length ||
            new Set(list).size !== list.length ||
            !list.every(safeId)),
      ) ||
      (d.taskUid !== undefined && !safeId(d.taskUid))
    )
      return unknown;
    this.accepted = new Set(known);
    if (validVersion(d.version)) this.opt.version = d.version;
    return { ...base, version: this.opt.version, state: 'accepted', taskUid: known.length === 1 ? known[0] : undefined };
  }
  // 跨会话只读查询。再次核对主机、环境及任务身份，不使用上一条任务作为默认值。
  async inspectTask(taskUid: string, signal: AbortSignal, poll = false) {
    if (!safeId(taskUid)) throw Error('无效任务编号');
    await this.client.init(signal);
    const info = await this.client.probe(signal);
    if (this.opt.accountContext && this.client.accountContext !== this.opt.accountContext)
      throw Error('查询目标账号与原任务不一致');
    if (
      info.target !== this.opt.host ||
      !isValidIdentifier(info.identifier) ||
      info.backend !== this.opt.backend
    )
      throw Error('查询环境不匹配');
    return this.readState(
      { host: this.opt.host, version: this.opt.version, skillId: this.profile.skillId, taskUid },
      signal,
      poll,
    );
  }
  async wait(req: Context & { taskUid: string }, signal: AbortSignal): Promise<Final> {
    if (
      !this.accepted.has(req.taskUid) ||
      req.host !== this.opt.host ||
      req.version !== this.opt.version ||
      req.skillId !== this.profile.skillId
    )
      throw Error();
    return this.readState(req, signal, true);
  }
  private async readState(
    req: Context & { taskUid: string },
    signal: AbortSignal,
    poll: boolean,
  ): Promise<Final> {
    const { taskUid } = req;
    let previous = this.opt.expectedGeneration;
    for (;;) {
      const r = await this.client.call(
        'task_get',
        { taskUid, expectedSkillId: req.skillId },
        signal,
      );
      if (!r.ok) throw new ReadRefusal(r);
      const d = r.data;
      // 数字 version 是任务控制版本，不可当成技能版本。身份核对不依赖可选字段。
      const skillVersion = d?.skillVersion ?? d?.version;
      if (
        d?.skillId !== req.skillId ||
        (req.version && validVersion(skillVersion) && skillVersion !== req.version) ||
        d.taskUid !== taskUid
      )
        return { ...req, state: 'unknown', raw: rawReply(r) };
      const generation = d.generation ?? (await this.opt.generation?.({ ...req }, signal));
      if (previous !== undefined && generation !== previous)
        return {
          ...req,
          state: 'unknown',
          raw: rawReply(r),
          waitReason: d.waitReason,
          rawStatus: d.status,
        };
      if (validGeneration(generation)) previous = generation;
      const finished = d.progress?.finished ?? d.finished,
        total = d.progress?.total ?? d.total;
      let tableStats:
        | Record<string, { count?: number; duplicates?: number; collected?: number }>
        | undefined;
      if (Array.isArray(d.tables)) {
        for (const t of d.tables) {
          if (!safeId(t?.kind)) continue;
          if (t?.duplicates === undefined && t?.collected === undefined) continue;
          const stat: { count?: number; duplicates?: number; collected?: number } = {};
          if (validGeneration(t.count)) stat.count = t.count;
          if (validGeneration(t.duplicates)) stat.duplicates = t.duplicates;
          if (validGeneration(t.collected)) stat.collected = t.collected;
          if (Object.keys(stat).length) (tableStats ??= Object.create(null))[t.kind] = stat;
        }
      }
      const detail = {
        ...req,
        tables: Array.isArray(d.tables)
          ? [...new Set<string>(d.tables.map((t: any) => t?.kind).filter(safeId))]
          : undefined,
        ...(tableStats ? { tableStats } : {}),
        state: r.outcome ?? 'unknown',
        rawStatus: d.status,
        waitReason: d.waitReason,
        raw: rawReply(r),
        ...(validGeneration(generation) ? { generation } : {}),
        ...(validGeneration(finished) && validGeneration(total)
          ? { progress: { finished, total } }
          : {}),
      };
      if (
        !poll ||
        d.waitReason === 'needs_review' ||
        r.outcome !== d.status ||
        !['queued', 'running', 'syncing'].includes(d.status)
      ) {
        this.final = detail;
        return detail;
      }
      await delay(timing(this.opt.pollMs, 5000), undefined, { signal });
    }
  }
  private async pages(final: Final, kind: string, signal: AbortSignal, filter = this.opt.resultFilter) {
    const { taskUid, generation } = final;
    const rows: unknown[] = [];
    let expectedTotal: number | undefined;
    for (let page = 1; ; page++) {
      const r = await this.client.call(
        'task_result',
        {
          taskUid,
          expectedSkillId: this.profile.skillId,
          // 所有结果表从第一页就绑定本次终态；0 也是有效代次。
          ...(generation === undefined ? {} : { expectedGeneration: generation }),
          kind,
          page,
          limit: 100,
          requireFinal: true,
          ...(filter && filter !== 'kept' ? { filter } : {}),
          ...(page > 1 ? { expectedTotal } : {}),
        },
        signal,
      );

      if (!r.ok) throw new ReadRefusal(r);
      const d = r.data,
        p = r.page;
      if (
        d?.generation !== generation ||
        (p?.generation !== undefined && p.generation !== generation) ||
        (d?.skillId != null && d.skillId !== this.profile.skillId) ||
        (d?.taskUid != null && d.taskUid !== taskUid)
      )
        throw Error('分页身份不一致');
      if (
        !r.ok ||
        r.outcome !== final.state ||
        d?.status !== final.state ||
        d?.waitReason === 'needs_review' ||
        p?.taskUid !== taskUid ||
        p.kind !== kind ||
        p.page !== page ||
        d.page !== page ||
        !validGeneration(d.total) ||
        p.total !== d.total ||
        !Array.isArray(d.rows) ||
        p.count !== d.rows.length ||
        d.rows.length !== Math.min(100, d.total - rows.length)
      )
        throw Error();
      if (expectedTotal !== undefined && d.total !== expectedTotal) return null;
      expectedTotal = d.total;
      rows.push(...d.rows);
      const more = rows.length < d.total;
      if (p.hasMore !== more || p.nextPage !== (more ? page + 1 : null)) throw Error();
      if (!more) return rows;
    }
  }
  async collect(req: Scope, signal: AbortSignal) {
    const end = this.final;
    if (
      !end || !canCollect(end, this.opt.collectFailedFinal) ||
      end.rawStatus !== end.state ||
      end.host !== req.host ||
      end.skillId !== req.skillId ||
      end.version !== req.version ||
      end.taskUid !== req.taskUid ||
      end.generation !== req.generation
    )
      throw Error('证据目标不符');
    const kinds = end.tables ?? this.profile.tables;
    if (!kinds.length) return { ...req, incomplete: true };
    // 发现分页变化停止关联，不拼接不同快照。
    {
      const rows: Record<string, unknown[]> = Object.create(null);
      for (const kind of kinds) {
        const part = await this.pages(end, kind, signal);
        if (!part) throw Error('分页已变化');
        rows[kind] = part;
      }

      // 旧作品可能有新评论。只为核对来源补读重复作品，保留行计数与回流素材不变。
      if (this.opt.onSphDuplicateWorks && validGeneration(end.generation) &&
          /^com\.wanfan\.sph-(keyword|author)$/.test(req.skillId) &&
          (this.opt.resultFilter ?? 'kept') === 'kept' && rows.video && rows.custom?.length) {
        const urls = new Set(rows.video.map((r: any) => r?.video_url));
        if (rows.custom.some((r: any) => r?.video_url && !urls.has(r.video_url))) {
          const duplicates = await this.pages(end, 'video', signal, 'duplicates');
          if (!duplicates) throw Error('重复作品分页已变化');
          this.opt.onSphDuplicateWorks(req.taskUid, duplicates);
        }
      }
      // 只统计完整行重复数，业务主键和是否合格由 Agent 结合预期判断。
      const observed = {
        tableCounts: Object.fromEntries(kinds.map((k) => [k, rows[k].length])),
        duplicateRows: Object.fromEntries(
          kinds.map((k) => [
            k,
            rows[k].length - new Set(rows[k].map((row) => JSON.stringify(row))).size,
          ]),
        ),
      };
      if (Number.isSafeInteger(end.generation)) {
        this.opt.onRawRows?.(req.taskUid, rows);
        if (req.skillId.startsWith('com.wanfan.sph-')) this.opt.onSphRows?.(req.taskUid, rows);
      }
      return { ...req, observed, rows };
    }
  }
}
