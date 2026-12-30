// 微信只读查询与共享盘点（从 dispatch.ts 拆出，专管只读账号/好友/群盘点）。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { selectTarget } from './route.ts';
import { checkReadTarget, readConnection, targetHost, type Connection } from './mcp.ts';
import { isValidEnvironment } from './controlled.ts';
import { timing } from './runtime.ts';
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
export function inventoryDir(root: string, host: string, env: string) {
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
  env: string = 'auto',
  opts: WechatQueryOptions = {},
  shared?: Connection,
) {
  if (!['local', 'test-pc'].includes(target) || !isValidEnvironment(env))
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
  const conn = readConnection(root, target, host, env, shared);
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
    if (!shared) await conn.close();
  }
}

