import { rawReply } from './report.ts';
// 只处理受控 MCP 的 JSON-RPC 行协议。不签发票据，不读授权文件，不保存原始结果。
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
export interface Rpc {
  request(method: string, params: object, signal: AbortSignal): Promise<any>;
  close?(): void;
}
export function stdio(input: Readable, output: Writable): Rpc {
  const lines = createInterface({ input, crlfDelay: Infinity });
  let next = 0,
    closed = false;
  const pending = new Map<number, (result?: any) => void>();
  function close() {
    if (closed) return;
    closed = true;
    for (const reject of pending.values()) reject();
    lines.close();
    output.end();
  }
  input.on('error', close);
  output.on('error', close);
  lines.on('close', close);
  lines.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.jsonrpc !== '2.0') return close();
      // 通知可能遗漏中间状态，始终以显式查询取得的终态为准。
      if (msg.id !== undefined && msg.method === undefined)
        pending.get(msg.id)?.(msg.error ? undefined : msg.result);
    } catch {
      close();
    }
  });
  return {
    close,
    request(method, params, signal) {
      return new Promise((resolve, reject) => {
        if (closed || signal.aborted) return reject(Error('连接不可用'));
        const id = ++next;
        const cancel = () => done();
        function done(result?: unknown) {
          if (!pending.delete(id)) return;
          signal.removeEventListener('abort', cancel);
          if (result === undefined) reject(Error('MCP 调用中止'));
          else resolve(result);
        }
        pending.set(id, done);
        signal.addEventListener('abort', cancel, { once: true });
        try {
          output.write(
            JSON.stringify({
              jsonrpc: '2.0',
              ...(method.startsWith('notifications/') ? {} : { id }),
              method,
              params,
            }) + '\n',
          );
          if (method === 'notifications/initialized') done({});
        } catch {
          done();
        }
      });
    },
  };
}
// 只传递可报告的错误分类，不把客户端原始消息带出调用模块。
export class ReadRefusal extends Error {
  readonly raw: Record<string, unknown>;
  readonly code: string;
  readonly by?: 'mcp' | 'client';
  constructor(r: any) {
    super('受控读取未获有效结果');
    this.raw = rawReply(r);
    this.code =
      typeof r.code === 'string' && /^[A-Z][A-Z_0-9]{0,63}$/.test(r.code) ? r.code : 'UNKNOWN';
    this.by =
      r.rejectedBy === 'client'
        ? 'client'
        : r.rejectedBy === 'mcp' || this.code === 'FORBIDDEN'
          ? 'mcp'
          : undefined;
  }
}
export class Client {
  private tools = new Set<string>();
  // 优先匹配平台。占用、引擎、历史账号只影响排序，不决定能否执行。
  async browser(platform: string, engines: string[], signal: AbortSignal) {
    const normalize = (v: unknown) =>
      String(v ?? '')
        .toLowerCase()
        .replace(/[\s_-]/g, '');
    const aliases =
      platform === '抖音'
        ? ['抖音', 'dy', 'douyin', 'douyin.com', 'www.douyin.com']
        : platform === '小红书'
          ? ['小红书', 'xhs', 'xiaohongshu', 'xiaohongshu.com', 'www.xiaohongshu.com', 'rednote']
          : [normalize(platform)];
    const candidates: { id: string; score: number; matched: boolean }[] = [];
    for (let after = 0; ;) {
      const page = await this.read('browser_list', { after, limit: 100 }, signal);
      if (
        !Array.isArray(page.items) ||
        !Number.isSafeInteger(page.total) ||
        page.items.length > 100 ||
        after + page.items.length > page.total
      )
        throw Error('档案列表不完整');
      for (const b of page.items) {
        if (typeof b?.browserId !== 'string' || !b.browserId) continue;
        const d = this.has('browser_status')
          ? await this.read('browser_status', { browserId: b.browserId }, signal)
          : b;
        if (d.browserId !== b.browserId) throw Error('档案身份不符');
        const platformTags = [d.platform, b.platform].map(normalize).filter(Boolean);
        const matches = (v: string) => aliases.includes(v);
        if (platformTags.length && !platformTags.some(matches)) continue;
        const history = Array.isArray(d.authorizedAccounts)
          ? d.authorizedAccounts.map((r: any) => normalize(r?.platform)).filter(Boolean)
          : [];
        const matched = platformTags.some(matches) || history.some(matches);
        if (!matched && history.length) continue;
        const score =
          Number(engines.includes(d.engine ?? b.engine)) * 2 +
          Number(d.busy === false || d.status === 'idle');
        candidates.push({ id: b.browserId, score, matched });
      }
      after += page.items.length;
      if (after === page.total) break;
      if (!page.items.length || page.next !== after) throw Error('档案分页异常');
    }
    // 多个无平台依据的候选无法唯一确定目标，不能擅自改用其他账号。
    const ranked = candidates.filter((c) => c.matched).sort((a, b) => b.score - a.score);
    return ranked[0]?.id ?? (candidates.length === 1 ? candidates[0].id : undefined);
  }
  // 只保存脱敏账号提示的摘要，用于识别变化，不作为登录或账号一致的证明。
  accountContext?: string;
  // 仅复用同批已经收到的通信故障，登录或业务拒绝不在此处缓存。
  private connectionFailure?: ReadRefusal;
  async probe(signal: AbortSignal) {
    if (this.connectionFailure) throw this.connectionFailure;
    // 只取设备元数据，避免 client_info 带 skillId 触发重复读清单。
    const info = await this.read('client_info', {}, signal);
    const hint =
      typeof info.accountHint === 'string' && info.accountHint
        ? createHash('sha256')
            .update(this.host + '|' + info.accountHint)
            .digest('hex')
        : undefined;
    if (this.accountContext && hint !== this.accountContext)
      throw new ReadRefusal({ code: 'ACCOUNT_CHANGED' });
    this.accountContext = hint;
    return info;
  }
  constructor(privateRpc: Rpc, expectedHost: string) {
    this.rpc = privateRpc;
    this.host = expectedHost;
  }
  private rpc: Rpc;
  private host: string;
  async init(signal: AbortSignal) {
    if (this.tools.size) return;
    const info = await this.rpc.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'wanxiang-link-qa', version: '0.15.1' },
      },
      signal,
    );
    if (!info?.serverInfo?.version?.endsWith('+controlled')) throw Error('非受控服务');
    await this.rpc.request('notifications/initialized', {}, signal);
    const result = await this.rpc.request('tools/list', {}, signal);
    this.tools = new Set(result.tools.map((t: any) => t.name));
  }
  has(name: string) {
    return this.tools.has('worker3_' + name);
  }
  async call(name: string, args: object, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.has(name)) throw new ReadRefusal({ code: 'TOOL_UNAVAILABLE' });
    const raw = await this.rpc.request(
      'tools/call',
      { name: 'worker3_' + name, arguments: args },
      signal,
    );
    signal.throwIfAborted();
    const reply = JSON.parse(raw.content[0].text);
    if (reply?.target !== this.host || typeof reply.ok !== 'boolean' || (raw.isError && reply.ok))
      throw Error('回执目标异常');
    return reply;
  }
  // 一个 Client 只服务于一个批次。只缓存成功的元数据，绝不缓存执行状态和结果。
  private metadata = new Map<string, any>();
  // 更换正式包后清除当前技能的所有版本别名，强制从同一客户端重新取表单。
  invalidateSkill(skillId: string) {
    for (const key of this.metadata.keys()) {
      const [, name, args] = JSON.parse(key);
      if (name === 'skill_get' && args.skillId === skillId) this.metadata.delete(key);
    }
  }
  async read(name: string, args: object, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = ['skill_get', 'browser_list', 'browser_status'].includes(name)
      ? JSON.stringify([this.accountContext, name, args])
      : undefined;
    if (key && this.metadata.has(key)) return structuredClone(this.metadata.get(key));
    const r = await this.call(name, args, signal);
    if (!r.ok) {
      const error = new ReadRefusal(r);
      if (['CLIENT_NETWORK_ERROR', 'MAIN_UNAVAILABLE'].includes(error.code))
        this.connectionFailure = error;
      throw error;
    }
    if (!r.data || typeof r.data !== 'object') throw Error('读取失败');
    if (key) this.metadata.set(key, structuredClone(r.data));
    return r.data;
  }
}
