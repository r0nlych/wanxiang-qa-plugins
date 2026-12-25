import { randomInt } from 'node:crypto';
import type { DynamicBindingSlot } from './types.ts';
import { pickWechatTargets } from '../_support/link-qa/pool.ts';
// 微信现场自动备数：当前登录账号、好友/群聊快照、条件筛选、多账号对照、组合状态、私有快照与工作簿生成。
import { readdirSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getRecipe, WORKBOOK_TEMPLATES, type SkillRecipe } from './catalog.ts';
import { assertPrivateOutput, safeBasename, sha256Buffer, sha256File, validateFile } from './files.ts';
import {
  matchMedia,
  resolveAssetRef,
  resolveCopyKey,
  resolveCopyText,
  resolveTemplateRef,
  type MaterialContext,
} from './materials.ts';
import { readWorkbook, resolvePython, writeWorkbook, type PythonInfo } from './workbooks.ts';
import type {
  BindingValue,
  ContactSelector,
  ContactState,
  DataPrepContract,
  DataPrepRequest,
  DataPrepResult,
  DataSourceRef,
  FileRef,
  MissingReason,
  ProvidedInput,
  SnapshotRef,
  WechatAccount,
  WechatChatroom,
  WechatContact,
  WechatDataSource,
  WechatDataPage,
  WechatReplyBase,
} from './types.ts';

export type WechatRuntimeState = {
  missing: MissingReason[];
  warnings: string[];
  files: FileRef[];
  sources: DataSourceRef[];
  snapshots: SnapshotRef[];
  bindings: Record<string, BindingValue>;
  data: Record<string, unknown>;
};

export function newWechatState(): WechatRuntimeState {
  return { missing: [], warnings: [], files: [], sources: [], snapshots: [], bindings: {}, data: {} };
}

function addMissing(state: { missing: MissingReason[] }, code: string, message: string, opts: { required?: boolean; blocking?: boolean; slot?: string; detail?: Record<string, unknown> } = {}): void {
  state.missing.push({
    code,
    message,
    required: opts.required !== false,
    blocking: opts.blocking ?? opts.required !== false,
    slot: opts.slot,
    detail: opts.detail,
  });
}

function accountKey(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

export function normalizeWechatAccount(raw: Record<string, unknown>): WechatAccount | null {
  const wxid = String(raw.wxid ?? '').trim();
  const wechatId = String(raw.wechatId ?? raw.wechat_id ?? '').trim();
  const accountId = String(raw.accountId ?? (wechatId || wxid)).trim();
  if (!accountId) return null;
  return {
    accountId,
    wechatId,
    wxid,
    nickname: String(raw.nickname ?? raw.nickName ?? '').trim(),
    loggedIn: raw.loggedIn !== false,
    ...(raw.desktop === 'host' || raw.desktop === 'shadow' ? { desktop: String(raw.desktop) } : {}),
    ...(typeof raw.sessionId === 'number' || raw.sessionId === null ? { sessionId: raw.sessionId as number | null } : {}),
  };
}

function replyError(reply: WechatReplyBase | undefined, fallback: string): { code: string; message: string } {
  return {
    code: reply?.code && typeof reply.code === 'string' ? reply.code : 'WECHAT_QUERY_FAILED',
    message: typeof reply?.message === 'string' && reply.message ? reply.message : fallback,
  };
}

export function parseAccountsReply(reply: WechatReplyBase): { ok: true; accounts: WechatAccount[] } | { ok: false; code: string; message: string } {
  if (!reply || reply.ok !== true) return { ok: false, ...replyError(reply, '微信账号列表查询失败') };
  const items = (reply.data as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '微信账号列表缺少 items' };
  const accounts: WechatAccount[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const a = normalizeWechatAccount(item as Record<string, unknown>);
    if (!a || a.loggedIn === false) continue;
    const key = accountKey(a.accountId);
    if (seen.has(key)) continue;
    seen.add(key);
    accounts.push(a);
  }
  return { ok: true, accounts };
}

export type ContactsSnapshotData = {
  owner: { host: string; environment: string; accountId: string; wxid: string; taskUid?: string; inventoryScope?: string; observedAt: string };
  account: WechatAccount;
  contacts: WechatContact[];
  total: number;
  raw: WechatReplyBase;
  cached?: boolean;
  filtered?: boolean;
};

export function parseContactsReply(reply: WechatReplyBase, requestedAccountId?: string, expectFiltered = false): { ok: true; snapshot: ContactsSnapshotData } | { ok: false; code: string; message: string } {
  if (!reply || reply.ok !== true) return { ok: false, ...replyError(reply, '好友盘点查询失败') };
  if (reply.tool && reply.tool !== 'wechat_contacts') return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '返回工具类型不是 wechat_contacts: ' + reply.tool };
  const data = reply.data as WechatDataPage & { cached?: boolean; filtered?: boolean };
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '好友返回缺少 data.items' };
  if (data.complete !== true || data.total !== data.items.length || (data.next !== null && data.next !== undefined)) {
    return { ok: false, code: 'WECHAT_CONTACTS_INCOMPLETE', message: '好友快照不完整（complete/total/next 不一致），拒绝用于备数' };
  }
  const account = data.account as WechatDataPage['account'] | undefined;
  if (!account || !account.accountId || typeof account.accountId !== 'string') return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '好友快照缺少归属账号' };
  if (requestedAccountId && accountKey(account.accountId) !== accountKey(requestedAccountId)) {
    return { ok: false, code: 'WECHAT_ACCOUNT_MISMATCH', message: '好友快照账号与请求不符' };
  }
  if (typeof data.observedAt !== 'string' || !data.observedAt.trim()) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '好友快照缺少观察时间 observedAt' };
  if (expectFiltered === false && data.filtered === true) return { ok: false, code: 'WECHAT_CONTACTS_FILTERED', message: '需要完整好友集合，但返回的是筛选后的结果' };
  const host = typeof reply.host === 'string' ? reply.host : '';
  const environment = typeof reply.environment === 'string' ? reply.environment : '';
  if (!host || !environment) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '好友快照缺少主机或环境归属' };
  const contacts: WechatContact[] = data.items.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      inventoryRef: typeof r.inventoryRef === 'string' ? r.inventoryRef : undefined,
      wechatId: typeof r.wechatId === 'string' ? r.wechatId.trim() : '',
      wxid: typeof r.wxid === 'string' ? r.wxid.trim() : '',
      nickname: typeof r.nickname === 'string' ? r.nickname : '',
      remark: typeof r.remark === 'string' ? r.remark : '',
      labels: Array.isArray(r.labels) ? r.labels.filter((x): x is string => typeof x === 'string') : [],
      type: typeof r.type === 'string' && r.type ? r.type : '好友',
      raw: r,
    };
  });
  return {
    ok: true,
    snapshot: {
      owner: { host, environment, accountId: account.accountId, wxid: account.wxid || '', taskUid: data.taskUid, inventoryScope: data.inventoryScope, observedAt: data.observedAt },
      account: normalizeWechatAccount({ ...account, loggedIn: true }) || { accountId: account.accountId },
      contacts,
      total: data.total,
      raw: reply,
      cached: data.cached,
      filtered: data.filtered,
    },
  };
}

export type ChatroomsSnapshotData = {
  owner: { host: string; environment: string; accountId: string; wxid: string; taskUid?: string; inventoryScope?: string; observedAt: string };
  account: WechatAccount;
  chatrooms: WechatChatroom[];
  total: number;
  raw: WechatReplyBase;
};

export function parseChatroomsReply(reply: WechatReplyBase, requestedAccountId?: string): { ok: true; snapshot: ChatroomsSnapshotData } | { ok: false; code: string; message: string } {
  if (!reply || reply.ok !== true) return { ok: false, ...replyError(reply, '群聊盘点查询失败') };
  if (reply.tool && reply.tool !== 'wechat_chatrooms') return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '返回工具类型不是 wechat_chatrooms: ' + reply.tool };
  const data = reply.data as WechatDataPage;
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '群聊返回缺少 data.items' };
  if (data.complete !== true || data.total !== data.items.length || (data.next !== null && data.next !== undefined)) {
    return { ok: false, code: 'WECHAT_CHATROOMS_INCOMPLETE', message: '群聊快照不完整（complete/total/next 不一致）' };
  }
  const account = data.account;
  if (!account || !account.accountId) return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '群聊快照缺少归属账号' };
  if (requestedAccountId && accountKey(account.accountId) !== accountKey(requestedAccountId)) {
    return { ok: false, code: 'WECHAT_ACCOUNT_MISMATCH', message: '群聊快照账号与请求不符' };
  }
  const host = typeof reply.host === 'string' ? reply.host : '';
  const environment = typeof reply.environment === 'string' ? reply.environment : '';
  if (!host || !environment || typeof data.observedAt !== 'string') {
    return { ok: false, code: 'WECHAT_REPLY_INVALID', message: '群聊快照缺少主机、环境或观察时间' };
  }
  const chatrooms: WechatChatroom[] = data.items.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      inventoryRef: typeof r.inventoryRef === 'string' ? r.inventoryRef : undefined,
      chatroomId: String(r.chatroomId ?? r.wxid ?? r.id ?? '').trim(),
      name: String(r.name ?? r.nickname ?? r.nick_name ?? '').trim(),
      remark: String(r.remark ?? '').trim(),
      memberCount: typeof r.memberCount === 'number' ? r.memberCount : null,
      raw: r,
    };
  });
  return {
    ok: true,
    snapshot: {
      owner: { host, environment, accountId: account.accountId, wxid: account.wxid || '', taskUid: data.taskUid, inventoryScope: data.inventoryScope, observedAt: data.observedAt },
      account: normalizeWechatAccount({ ...account, loggedIn: true }) || { accountId: account.accountId },
      chatrooms,
      total: data.total,
      raw: reply,
    },
  };
}

// ============ 选择规则解析 ============

const STATE_PATTERNS: Array<{ state: ContactState; patterns: RegExp[] }> = [
  { state: 'hasRemark', patterns: [/有备注/, /备注非空/, /备注不为空/, /hasRemark\s*=\s*(?:true|1|yes|是)/i, /remarkNotEmpty/i, /remark\s*>=\s*1/] },
  { state: 'emptyRemark', patterns: [/无备注/, /没有备注/, /备注为空/, /空备注/, /hasRemark\s*=\s*(?:false|0|no|否)/i, /emptyRemark/i, /remarkEmpty/i, /remark\s*=\s*["']?["']?/] },
  { state: 'hasLabels', patterns: [/有标签/, /标签非空/, /标签不为空/, /hasLabels?\s*=\s*(?:true|1|yes|是)/i, /hasLabels/i, /labelCount\s*>=\s*[1-9]/] },
  { state: 'emptyLabels', patterns: [/无标签/, /没有标签/, /标签为空/, /空标签/, /hasLabels?\s*=\s*(?:false|0|no|否)/i, /emptyLabels/i, /noLabels/i, /labelCount\s*=\s*0/] },
];

export function parseSelectionRule(ruleInput: string | undefined): ContactSelector {
  const raw = String(ruleInput ?? '').trim();
  const normalized = raw.replace(/[\u3000]/g, ' ');
  const states: ContactState[] = [];
  for (const { state, patterns } of STATE_PATTERNS) {
    if (patterns.some((p) => p.test(normalized))) states.push(state);
  }
  // “有标签”包含“有备注”？不会；但 hasLabels 正则可能命中 labelCount>=1，单独去重即可。
  const uniqueStates = [...new Set(states)];
  const predicates: ContactSelector['predicates'] = [];
  let requiresApproval = false;
  let allowAny = /任意|任一|不限|allowAny|首个|first/i.test(normalized);
  let minCount: number | undefined;
  let maxCount: number | undefined;
  let groupName: string | undefined;
  let explicitRefs: string[] | undefined;

  // 通用 key=value / key>=value 形式
  const tokenRe = /([a-zA-Z][a-zA-Z0-9_]*)\s*(>=|<=|!=|=|>|<)\s*("[^"]*"|'[^']*'|[^;；,，\s]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(normalized))) {
    const key = m[1];
    const op = m[2];
    const value = m[3].replace(/^["']|["']$/g, '');
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'requiresapproval') {
      continue;
    }
    if (lowerKey === 'allowany') {
      allowAny = !/^(false|0|no)$/i.test(value);
      continue;
    }
    if (lowerKey === 'count' || lowerKey === 'contactcount' || lowerKey === 'mincount') {
      const n = Number(value);
      if (Number.isSafeInteger(n) && n >= 0) {
        if (op === '=' || op === '>=') minCount = n;
        if (op === '<=') maxCount = n;
      }
      continue;
    }
    if (lowerKey === 'maxcount') {
      const n = Number(value);
      if (Number.isSafeInteger(n) && n >= 0) maxCount = n;
      continue;
    }
    if (lowerKey === 'group' || lowerKey === 'groupname' || lowerKey === '群名') {
      groupName = value;
      continue;
    }
    if (lowerKey === 'inventoryref' || lowerKey === 'refs' || lowerKey === 'explicitrefs') {
      explicitRefs = value.split(/[|,]/).map((s) => s.trim()).filter(Boolean);
      continue;
    }
    if (['hasremark', 'emptremark', 'emptymark', 'emptyremark', 'haslabels', 'haslabel'].includes(lowerKey)) continue;
    if (['labelcount', 'label', 'labelcontains', 'labelnotcontains', 'remarkcontains', 'remarknotcontains', 'nickname', 'wechatid', 'type', 'duplicatenickname', 'sharedfriends', 'intersection'].includes(lowerKey)) {
      predicates.push({ key: lowerKey, op, value });
    }
  }
  // 中文谓词
  const labelMatch = normalized.match(/标签(?:包含|含|为|=|：|:)?\s*[「“"']([^」”"']+)[」”"']/);
  if (labelMatch) predicates.push({ key: 'labelcontains', op: '=', value: labelMatch[1].trim() });
  const labelNot = normalized.match(/标签(?:不含|不包含|不为)\s*[「“"']([^」”"']+)[」”"']/);
  if (labelNot) predicates.push({ key: 'labelnotcontains', op: '!=', value: labelNot[1].trim() });
  const remarkContains = normalized.match(/备注(?:包含|含)\s*[「“"']([^」”"']+)[」”"']/);
  if (remarkContains) predicates.push({ key: 'remarkcontains', op: '=', value: remarkContains[1].trim() });
  if (/同名|重名|duplicateNickname/i.test(normalized)) predicates.push({ key: 'duplicatenickname', op: '=', value: 'true' });
  if (/type\s*=\s*好友/.test(normalized) || /个人好友|普通好友/.test(normalized)) predicates.push({ key: 'type', op: '=', value: '好友' });
  const groupQuote = normalized.match(/(?:目标群|群名|群)\s*[「“"]([^」”"]+)[」”"]/);
  if (groupQuote) groupName = groupQuote[1].trim();
  const groupToken = normalized.match(/群名\s*[=:：]\s*([^;；,，\s]+)/);
  if (groupToken) groupName = groupToken[1].replace(/^[「“"']|[」”"']$/g, '').trim();

  const chineseCount = normalized.match(/(?:至少|取|需要)\s*(\d+)\s*(?:个|条|位|名)/);
  if (chineseCount) minCount = Math.max(minCount ?? 0, Number(chineseCount[1]));
  // 完全没有可识别规则时，视为未识别；但空规则与“好友/联系人/目标好友/对照”常规描述可用默认筛选。
  const generic = /好友|联系人|目标|对照|正常|边界|异常|账号|群/.test(normalized);
  const recognized =
    Boolean(raw) === false ||
    uniqueStates.length > 0 ||
    predicates.length > 0 ||
    allowAny ||
    Boolean(groupName) ||
    Boolean(explicitRefs) ||
    generic;

  return {
    raw,
    predicates,
    states: uniqueStates,
    requiresApproval,
    allowAny,
    recognized,
    minCount,
    maxCount,
    groupName,
    explicitRefs,
  };
}

// ============ 微信数据源 ============

export function createProvidedWechatSource(provided?: ProvidedInput, now?: string): WechatDataSource | undefined {
  const w = provided?.wechat;
  if (!w) return undefined;
  const meta = w.meta || {};
  const findKey = (map: Record<string, unknown> | undefined, accountId: string): string | undefined => {
    if (!map) return undefined;
    if (Object.hasOwn(map, accountId)) return accountId;
    return Object.keys(map).find((k) => accountKey(k) === accountKey(accountId));
  };
  const asReply = (value: unknown, tool: string, accountId: string, kind: 'contacts' | 'chatrooms'): WechatReplyBase => {
    if (value && typeof value === 'object' && !Array.isArray(value) && 'ok' in (value as Record<string, unknown>)) {
      return value as WechatReplyBase;
    }
    const items = Array.isArray(value) ? value : [];
    const accountObj = { accountId, wxid: '', wechatId: accountId, ...(meta.host ? {} : {}) };
    return {
      ok: true,
      tool,
      host: meta.host || 'provided-host',
      environment: meta.environment || 'test',
      data: {
        complete: true,
        filtered: false,
        account: accountObj,
        observedAt: meta.observedAt || now || '2026-01-01T00:00:00Z',
        inventoryScope: meta.inventoryScope || 'provided',
        taskUid: meta.taskUid,
        cached: false,
        total: items.length,
        items,
        next: null,
      },
    };
  };
  return {
    kind: 'provided',
    async listAccounts() {
      if (!Array.isArray(w.accounts)) return { ok: false, code: 'WECHAT_PROVIDER_UNAVAILABLE', message: '未提供微信账号列表' };
      return { ok: true, tool: 'wechat_accounts', host: meta.host || 'provided-host', environment: meta.environment || 'test', data: { items: w.accounts } };
    },
    async contacts(accountId) {
      const key = findKey(w.contacts as Record<string, unknown> | undefined, accountId);
      if (!key) return { ok: false, code: 'WECHAT_SNAPSHOT_MISSING', message: '未提供账号的好友快照: ' + accountId };
      return asReply((w.contacts as Record<string, unknown>)[key], 'wechat_contacts', accountId, 'contacts');
    },
    async chatrooms(accountId) {
      const key = findKey(w.chatrooms as Record<string, unknown> | undefined, accountId);
      if (!key) return { ok: false, code: 'WECHAT_SNAPSHOT_MISSING', message: '未提供账号的群聊快照: ' + accountId };
      return asReply((w.chatrooms as Record<string, unknown>)[key], 'wechat_chatrooms', accountId, 'chatrooms');
    },
  };
}

/** 真实环境数据源：复用插件现有受控 MCP 只读工具（wechat_accounts / wechat_contacts / wechat_chatrooms）。 */
export function createMcpWechatSource(opts: { root: string; target: DataPrepRequest['target']; environment: string }): WechatDataSource {
  const device = opts.target.device;
  const target = device === 'local' ? 'local' : device === 'test-pc' ? 'test-pc' : undefined;
  const env = opts.environment === 'dev' ? 'dev' : opts.environment === 'test' ? 'test' : undefined;
  const unavailable = (tool: string): WechatReplyBase => ({
    ok: false,
    tool,
    code: 'WECHAT_TARGET_UNAVAILABLE',
    message: target && env
      ? '无法连接受控 MCP 或目标环境不匹配'
      : '目标设备或环境无效，仅支持 local/test-pc 与 dev/test',
  });
  const invoke = async (tool: string, opts2: Record<string, unknown>): Promise<WechatReplyBase> => {
    if (!target || !env) return unavailable(tool);
    try {
      const mod = await import('../_support/link-qa/dispatch.ts');
      const res = await mod.inspectWechat(opts.root, target, env, opts2);
      return res as WechatReplyBase;
    } catch (err) {
      return { ok: false, tool, code: 'WECHAT_PROVIDER_UNAVAILABLE', message: err instanceof Error ? err.message : String(err) };
    }
  };
  return {
    kind: 'mcp',
    listAccounts: (o) => invoke('wechat_accounts', o?.desktop ? { desktop: o.desktop } : {}),
    contacts: (accountId, o) => invoke('wechat_contacts', { contacts: accountId, all: true, ...(o?.refresh ? { refresh: true } : {}) }),
    chatrooms: (accountId, o) => invoke('wechat_chatrooms', { chatrooms: accountId, all: true, ...(o?.refresh ? { refresh: true } : {}) }),
  };
}

// ============ 私有快照与输出路径 ============

function sanitizeId(v: string): string {
  return String(v || '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'item';
}

export function resolveRunId(request: DataPrepRequest): string {
  if (request.options?.runId) return sanitizeId(request.options.runId);
  const now = request.runtime.now || new Date().toISOString();
  const compact = now.replace(/[-:.TZ]/g, '').slice(0, 14);
  const digest = sha256Buffer(request.contract.scenarioId + '|' + request.contract.skillId).slice(0, 6);
  return sanitizeId(compact + '-' + digest);
}

export function privateRunDir(request: DataPrepRequest, runId: string): string {
  const dir = request.runtime.outputDir
    ? resolve(request.runtime.outputDir)
    : resolve(request.runtime.privateRoot, 'runs', runId, request.contract.slug);
  return assertPrivateOutput(request.runtime.privateRoot, dir);
}

function writePrivateSnapshot(
  request: DataPrepRequest,
  state: WechatRuntimeState,
  opts: { kind: SnapshotRef['kind']; id: string; payload: unknown; observedAt: string; owner: SnapshotRef['owner']; itemCount?: number },
): SnapshotRef | undefined {
  const now = request.runtime.now || new Date().toISOString();
  const dir = assertPrivateOutput(request.runtime.privateRoot, resolve(request.runtime.privateRoot, 'snapshots', sanitizeId(request.contract.slug), resolveRunId(request)));
  const filename = sanitizeId(opts.kind) + '-' + sanitizeId(opts.id) + '.json';
  const outPath = resolve(dir, filename);
  assertPrivateOutput(request.runtime.privateRoot, outPath);
  const text = JSON.stringify(opts.payload, null, 2) + '\n';
  const sha = sha256Buffer(text);
  const ref: SnapshotRef = {
    id: opts.id,
    kind: opts.kind,
    path: outPath,
    sha256: sha,
    bytes: Buffer.byteLength(text, 'utf8'),
    observedAt: opts.observedAt,
    scope: 'runtime-private',
    itemCount: opts.itemCount,
    owner: opts.owner,
  };
  if (request.runtime.dryRun || request.options?.dryRun) {
    state.snapshots.push(ref);
    return ref;
  }
  if (existsSync(outPath)) {
    const existing = readFileSync(outPath, 'utf8');
    if (sha256Buffer(existing) !== sha) {
      addMissing(state, 'SNAPSHOT_CONFLICT', '同一运行标识下已有不同的原始快照，拒绝覆盖: ' + outPath, { detail: { path: outPath } });
      return undefined;
    }
  } else {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(outPath, text, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      addMissing(state, 'SNAPSHOT_WRITE_FAILED', '保存原始快照失败: ' + (err instanceof Error ? err.message : String(err)));
      return undefined;
    }
  }
  state.snapshots.push(ref);
  state.sources.push({
    type: 'runtime-snapshot',
    id: opts.id,
    path: outPath,
    sha256: sha,
    observedAt: opts.observedAt,
    accountId: opts.owner?.accountId,
    detail: opts.kind,
  });
  return ref;
}

function binding(
  state: WechatRuntimeState,
  slot: string,
  kind: string,
  required: boolean,
  value: unknown,
  source: DataSourceRef,
  extra: Partial<BindingValue> = {},
): void {
  state.bindings[slot] = {
    slot,
    kind,
    required,
    value,
    status: extra.status || 'resolved',
    source,
    ...extra,
  };
}

// ============ 账号与快照准备 ============

export type PreparedAccount = {
  account: WechatAccount;
  contacts?: WechatContact[];
  chatrooms?: WechatChatroom[];
  contactsSnapshot?: ContactsSnapshotData;
  chatroomsSnapshot?: ChatroomsSnapshotData;
  contactsSnapshotRef?: SnapshotRef;
  chatroomsSnapshotRef?: SnapshotRef;
};

export async function prepareWechatAccounts(
  request: DataPrepRequest,
  state: WechatRuntimeState,
  provider: WechatDataSource,
  recipe: SkillRecipe,
  opts: { mode: 'offline' | 'live' },
): Promise<PreparedAccount[]> {
  const contract = request.contract;
  const wr = recipe.wechat!;
  const declaredContact = request.contract.dynamicBindings.find((b) => b.kind === 'wechat-contact');
  const declaredGroup = request.contract.dynamicBindings.find((b) => b.kind === 'wechat-group');
  const contactsRequired = wr.contactsRequired === true || Boolean(declaredContact?.required);
  const chatroomsRequired = Boolean(declaredGroup?.required) || wr.needsChatrooms === true;
  const provided = request.provided || {};
  const fields = (provided.fields || {}) as Record<string, unknown>;
  const accountsReply = await provider.listAccounts();
  if (!accountsReply || accountsReply.ok !== true) {
    const err = replyError(accountsReply, '微信账号列表查询失败');
    addMissing(state, err.code === 'TOOL_UNAVAILABLE' ? 'WECHAT_TOOL_UNAVAILABLE' : 'WECHAT_ACCOUNTS_UNAVAILABLE', '获取当前登录微信账号失败: ' + err.message, { detail: { upstreamCode: err.code } });
    return [];
  }
  const parsed = parseAccountsReply(accountsReply);
  if (!parsed.ok) {
    addMissing(state, parsed.code, parsed.message);
    return [];
  }
  const observedAt = typeof accountsReply.data === 'object' && accountsReply.data && Array.isArray((accountsReply.data as { items?: unknown[] }).items)
    ? (request.runtime.now || new Date().toISOString())
    : (request.runtime.now || new Date().toISOString());
  writePrivateSnapshot(request, state, {
    kind: 'wechat-accounts',
    id: 'accounts',
    payload: accountsReply,
    observedAt,
    owner: { host: accountsReply.host, environment: accountsReply.environment },
    itemCount: parsed.accounts.length,
  });
  state.sources.push({
    type: provider.kind === 'mcp' ? 'mcp' : 'provided-input',
    id: 'wechat_accounts',
    observedAt,
    detail: '当前登录微信账号列表，共 ' + parsed.accounts.length + ' 个',
  });

  const loggedIn = parsed.accounts;
  if (wr.accountMode === 'none') return [];

  const explicitIdsRaw = fields.wechatAccountIds ?? fields.accountIds ?? fields.wechatAccounts;
  const explicitList = Array.isArray(explicitIdsRaw)
    ? explicitIdsRaw.map((x) => String(x).trim()).filter(Boolean)
    : typeof fields.wechatAccountId === 'string' && fields.wechatAccountId.trim()
      ? [fields.wechatAccountId.trim()]
      : [];
  const findAccount = (id: string): WechatAccount | undefined => {
    const k = accountKey(id);
    return loggedIn.find((a) => accountKey(a.accountId) === k || accountKey(a.wechatId) === k || accountKey(a.wxid) === k);
  };

  let chosen: WechatAccount[] = [];
  if (explicitList.length) {
    const seen = new Set<string>();
    for (const id of explicitList) {
      const hit = findAccount(id);
      if (!hit) {
        addMissing(state, 'WECHAT_ACCOUNT_NOT_LOGGED_IN', '指定微信账号当前未登录或不存在: ' + id, { detail: { accountId: id } });
        continue;
      }
      const key = accountKey(hit.accountId);
      if (seen.has(key)) {
        addMissing(state, 'WECHAT_ACCOUNT_DUPLICATE', '指定账号列表包含重复账号: ' + hit.accountId, { detail: { accountId: hit.accountId } });
        continue;
      }
      seen.add(key);
      chosen.push(hit);
    }
  }
  if (wr.accountMode === 'multi') {
    const minA = wr.minAccounts ?? 2;
    const maxA = Math.min(wr.maxAccounts ?? 20, 20);
    const declaredActual = request.contract.dynamicBindings.filter((b) => b.kind === 'wechat-account' && classifyAccountBindingRule(b.selectionRule) === 'account').length;
    const cap = declaredActual > 1 ? Math.min(maxA, declaredActual) : maxA;
    if (chosen.length > cap) chosen = chosen.slice(0, cap);
    if (chosen.length < minA) {
      addMissing(state, 'WECHAT_ACCOUNT_INSUFFICIENT', '已登录/指定微信账号不足：需要至少 ' + minA + ' 个，实际 ' + chosen.length + ' 个', { detail: { required: minA, available: chosen.length } });
    }
  }
  if (explicitList.length) {
    // 显式账号已校验完成
  } else if (wr.accountMode === 'single') {
    const ruleText = contract.dynamicBindings.filter((b) => b.kind === 'wechat-account').map((b) => b.selectionRule).join(' ');
    const selector = parseSelectionRule(ruleText);
    if (loggedIn.length === 0) {
      addMissing(state, 'WECHAT_NOT_LOGGED_IN', '当前没有已登录的微信账号，无法自动获取操作账号');
    } else if (loggedIn.length === 1) {
      chosen = [loggedIn[0]];
    } else if (/任意|任一|allowAny|首个|first/i.test(ruleText) || selector.allowAny) {
      chosen = [[...loggedIn].sort((a, b) => accountKey(a.accountId).localeCompare(accountKey(b.accountId)))[0]];
      state.warnings.push('检测到多个已登录微信账号，按规则确定性选择排序后的首个账号: ' + chosen[0].accountId);
    } else {
      addMissing(state, 'WECHAT_ACCOUNT_AMBIGUOUS', '检测到多个已登录微信账号，需显式指定当前账号（wechatAccountId / wechatAccountIds）', {
        detail: { candidates: loggedIn.map((a) => a.accountId).sort() },
      });
    }
  } else if (wr.accountMode === 'multi') {
    const minAccounts = wr.minAccounts ?? 2;
    const maxAccounts = Math.min(wr.maxAccounts ?? 20, 20);
    const sorted = [...loggedIn].sort((a, b) => accountKey(a.accountId).localeCompare(accountKey(b.accountId)));
    chosen = sorted.slice(0, maxAccounts);
    if (chosen.length < minAccounts) {
      addMissing(state, 'WECHAT_ACCOUNT_INSUFFICIENT', '已登录微信账号不足：需要至少 ' + minAccounts + ' 个，实际 ' + chosen.length + ' 个', {
        detail: { required: minAccounts, available: chosen.length },
      });
    }
    if (explicitList.length && chosen.length > explicitList.length) {
      chosen = chosen.filter((a) => explicitList.some((id) => accountKey(id) === accountKey(a.accountId) || accountKey(id) === accountKey(a.wechatId) || accountKey(id) === accountKey(a.wxid)));
    }
  }

  const prepared: PreparedAccount[] = [];
  for (const account of chosen) {
    const item: PreparedAccount = { account };
    if (request.contract.slug !== 'wxauto-add' && (wr.needsContacts || wr.contactsRequired || declaredContact)) {
      const reply = await provider.contacts(account.accountId, { refresh: request.options?.refresh === true });
      if (!reply || reply.ok !== true) {
        const err = replyError(reply, '好友盘点查询失败');
        const code = err.code === 'TOOL_UNAVAILABLE' ? 'WECHAT_TOOL_UNAVAILABLE' : err.code === 'WECHAT_SNAPSHOT_MISSING' ? 'WECHAT_SNAPSHOT_MISSING' : 'WECHAT_CONTACTS_UNAVAILABLE';
        const missingReason: MissingReason = {
          code,
          message: '获取好友快照失败(' + account.accountId + '): ' + err.message,
          required: contactsRequired,
          blocking: contactsRequired,
          detail: { accountId: account.accountId, upstreamCode: err.code },
        };
        state.missing.push(missingReason);
        if (!contactsRequired) state.warnings.push(missingReason.message);
      } else {
        const parsedContacts = parseContactsReply(reply, account.accountId, false);
        if (!parsedContacts.ok) {
          state.missing.push({
            code: parsedContacts.code,
            message: parsedContacts.message,
            required: contactsRequired,
            blocking: contactsRequired,
            detail: { accountId: account.accountId },
          });
        } else {
          item.contacts = parsedContacts.snapshot.contacts;
          item.contactsSnapshot = parsedContacts.snapshot;
          const ref = writePrivateSnapshot(request, state, {
            kind: 'wechat-contacts',
            id: 'contacts-' + account.accountId,
            payload: reply,
            observedAt: parsedContacts.snapshot.owner.observedAt,
            owner: {
              host: parsedContacts.snapshot.owner.host,
              environment: parsedContacts.snapshot.owner.environment,
              accountId: parsedContacts.snapshot.owner.accountId,
              wxid: parsedContacts.snapshot.owner.wxid,
              taskUid: parsedContacts.snapshot.owner.taskUid,
              inventoryScope: parsedContacts.snapshot.owner.inventoryScope,
            },
            itemCount: parsedContacts.snapshot.contacts.length,
          });
          item.contactsSnapshotRef = ref;
          state.sources.push({
            type: provider.kind === 'mcp' ? 'mcp' : 'provided-input',
            id: 'wechat_contacts',
            accountId: account.accountId,
            observedAt: parsedContacts.snapshot.owner.observedAt,
            taskUid: parsedContacts.snapshot.owner.taskUid,
            detail: '完整好友快照，共 ' + parsedContacts.snapshot.contacts.length + ' 条',
          });
        }
      }
    }
    if (wr.needsChatrooms || declaredGroup) {
      const reply = await provider.chatrooms(account.accountId, { refresh: request.options?.refresh === true });
      if (!reply || reply.ok !== true) {
        const err = replyError(reply, '群聊盘点查询失败');
        const code = err.code === 'TOOL_UNAVAILABLE' ? 'WECHAT_TOOL_UNAVAILABLE' : err.code === 'WECHAT_SNAPSHOT_MISSING' ? 'WECHAT_SNAPSHOT_MISSING' : 'WECHAT_CHATROOMS_UNAVAILABLE';
        state.missing.push({
          code,
          message: '获取群聊快照失败(' + account.accountId + '): ' + err.message,
          required: true,
          blocking: true,
          detail: { accountId: account.accountId, upstreamCode: err.code },
        });
      } else {
        const parsedRooms = parseChatroomsReply(reply, account.accountId);
        if (!parsedRooms.ok) {
          state.missing.push({ code: parsedRooms.code, message: parsedRooms.message, required: true, blocking: true, detail: { accountId: account.accountId } });
        } else {
          item.chatrooms = parsedRooms.snapshot.chatrooms;
          item.chatroomsSnapshot = parsedRooms.snapshot;
          const ref = writePrivateSnapshot(request, state, {
            kind: 'wechat-chatrooms',
            id: 'chatrooms-' + account.accountId,
            payload: reply,
            observedAt: parsedRooms.snapshot.owner.observedAt,
            owner: {
              host: parsedRooms.snapshot.owner.host,
              environment: parsedRooms.snapshot.owner.environment,
              accountId: parsedRooms.snapshot.owner.accountId,
              wxid: parsedRooms.snapshot.owner.wxid,
              taskUid: parsedRooms.snapshot.owner.taskUid,
              inventoryScope: parsedRooms.snapshot.owner.inventoryScope,
            },
            itemCount: parsedRooms.snapshot.chatrooms.length,
          });
          item.chatroomsSnapshotRef = ref;
          state.sources.push({
            type: provider.kind === 'mcp' ? 'mcp' : 'provided-input',
            id: 'wechat_chatrooms',
            accountId: account.accountId,
            observedAt: parsedRooms.snapshot.owner.observedAt,
            taskUid: parsedRooms.snapshot.owner.taskUid,
            detail: '完整群聊快照，共 ' + parsedRooms.snapshot.chatrooms.length + ' 个',
          });
        }
      }
    }
    prepared.push(item);
  }
  return prepared;
}

// ============ 好友筛选 ============

export type ContactSelectionResult = {
  selected: WechatContact[];
  groups: Record<string, WechatContact[]>;
  missing: MissingReason[];
  meta: { rule: string; matched: number; candidates: number; selectedBy: string; groups?: Record<string, number> };
};

function contactSortKey(c: WechatContact): string {
  return String(c.inventoryRef || c.wechatId || c.wxid || c.nickname || '');
}

function matchState(c: WechatContact, state: ContactState): boolean {
  const remark = String(c.remark ?? '').trim();
  const labels = Array.isArray(c.labels) ? c.labels : [];
  switch (state) {
    case 'hasRemark':
      return remark.length > 0;
    case 'emptyRemark':
      return remark.length === 0;
    case 'hasLabels':
      return labels.length > 0;
    case 'emptyLabels':
      return labels.length === 0;
  }
}

function matchPredicate(c: WechatContact, p: { key: string; op: string; value?: unknown }, all: WechatContact[]): boolean {
  const value = String(p.value ?? '');
  const lower = value.toLowerCase();
  const remark = String(c.remark ?? '');
  const labels = (Array.isArray(c.labels) ? c.labels : []).map((x) => String(x));
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const compareNum = (left: number, right: number) => {
    switch (p.op) {
      case '>': return left > right;
      case '>=': return left >= right;
      case '<': return left < right;
      case '<=': return left <= right;
      case '!=': return left !== right;
      default: return left === right;
    }
  };
  const strOp = (left: string, right: string) => {
    switch (p.op) {
      case '!=': return !eq(left, right);
      case '>=': return left >= right;
      case '<=': return left <= right;
      case '>': return left > right;
      case '<': return left < right;
      default: return eq(left, right);
    }
  };
  switch (p.key) {
    case 'hasremark':
      return (remark.trim().length > 0) === !/^(false|0|no)$/i.test(value);
    case 'emptyremark':
    case 'emptymark':
      return remark.trim().length === 0;
    case 'haslabels':
    case 'haslabel':
      return (labels.length > 0) === !/^(false|0|no)$/i.test(value);
    case 'labelcount':
      return compareNum(labels.length, Number(value));
    case 'label':
    case 'labelcontains':
      return labels.some((l) => eq(l, value) || l.toLowerCase().includes(lower));
    case 'labelnotcontains':
      return !labels.some((l) => eq(l, value) || l.toLowerCase().includes(lower));
    case 'remarkcontains':
      return remark.toLowerCase().includes(lower);
    case 'remarknotcontains':
      return !remark.toLowerCase().includes(lower);
    case 'nickname':
      return eq(String(c.nickname ?? ''), value);
    case 'wechatid':
      return eq(String(c.wechatId ?? ''), value);
    case 'inventoryref':
      return eq(String(c.inventoryRef ?? ''), value);
    case 'type':
      return eq(String(c.type ?? ''), value);
    case 'duplicatenickname': {
      const nick = String(c.nickname ?? '').trim();
      if (!nick) return false;
      return all.filter((x) => String(x.nickname ?? '').trim() === nick).length > 1;
    }
    case 'sharedfriends':
    case 'intersection':
      return true;
    default:
      return true;
  }
}

export function applyContactSelector(
  contacts: WechatContact[],
  selector: ContactSelector,
  opts: {
    approvedRefs?: string[];
    accountId?: string;
    defaultCount?: number;
    slot?: string;
    groupName?: string;
  } = {},
): ContactSelectionResult {
  const missing: MissingReason[] = [];
  if (!selector.recognized) {
    missing.push({
      code: 'UNSUPPORTED_SELECTION_RULE',
      message: '无法解析好友选择规则: ' + selector.raw,
      required: true,
      blocking: true,
      slot: opts.slot,
      detail: { rule: selector.raw },
    });
    return { selected: [], groups: {}, missing, meta: { rule: selector.raw, matched: 0, candidates: contacts.length, selectedBy: 'unrecognized' } };
  }
  const friends = contacts.filter((c) => !c.type || c.type === '好友');
  let pool = friends;
  let selectedBy = 'predicate-filter';
  const approvedSet = new Set<string>();
  const approvedList = [...(selector.explicitRefs || []), ...(opts.approvedRefs || [])].map((x) => String(x).trim()).filter(Boolean);
  if (approvedList.length) {
    const seenApproved = new Set<string>();
    for (const ref of approvedList) {
      const key = ref.toLowerCase();
      if (seenApproved.has(key)) {
        missing.push({ code: 'APPROVED_DUPLICATE', message: '指定标识重复: ' + ref, required: true, blocking: true, slot: opts.slot, detail: { ref } });
        continue;
      }
      seenApproved.add(key);
      approvedSet.add(key);
      const hit = friends.some((c) => String(c.inventoryRef ?? '').toLowerCase() === key);
      if (!hit) {
        missing.push({
          code: 'APPROVED_OBJECT_NOT_FOUND',
          message: '指定对象在当前好友快照中不存在: ' + ref,
          required: true,
          blocking: true,
          slot: opts.slot,
          detail: { ref, accountId: opts.accountId },
        });
      }
    }
    pool = friends.filter((c) => approvedSet.has(String(c.inventoryRef ?? '').toLowerCase()));
    selectedBy = 'approved-refs';
  }
  // 非状态谓词按 AND 应用
  for (const p of selector.predicates) {
    if (['sharedfriends', 'intersection'].includes(p.key)) continue;
    pool = pool.filter((c) => matchPredicate(c, p, friends));
  }
  const states = selector.states.filter((s) => s !== 'hasLabels' || true);
  if (states.length) {
    const groups: Record<string, WechatContact[]> = {};
    const selected: WechatContact[] = [];
    const perState = Math.max(1, selector.minCount ?? 1);
    for (const st of states) {
      const hits = pool.filter((c) => matchState(c, st)).sort((a, b) => contactSortKey(a).localeCompare(contactSortKey(b)));
      groups[st] = hits;
      if (hits.length === 0) {
        missing.push({
          code: 'CONTACT_STATE_UNAVAILABLE',
          message: '没有满足状态「' + st + '」的可用好友（账号 ' + (opts.accountId || '') + '）',
          required: true,
          blocking: true,
          slot: opts.slot,
          detail: { state: st, pool: pool.length, accountId: opts.accountId },
        });
        continue;
      }
      if (hits.length < perState) {
        missing.push({
          code: 'CONTACT_INSUFFICIENT',
          message: '状态「' + st + '」好友数量不足：需要 ' + perState + '，实际 ' + hits.length,
          required: true,
          blocking: true,
          slot: opts.slot,
          detail: { state: st, required: perState, available: hits.length },
        });
      }
      const same = (a: WechatContact, b: WechatContact) => (a.inventoryRef || a.wechatId || a.nickname) === (b.inventoryRef || b.wechatId || b.nickname);
      const fresh = hits.filter((c) => !selected.some((x) => same(x, c)));
      const picks = (fresh.length >= perState ? fresh : hits).slice(0, perState);
      for (const c of picks) {
        if (!selected.some((x) => same(x, c))) selected.push(c);
      }
    }
    return {
      selected,
      groups,
      missing,
      meta: {
        rule: selector.raw,
        matched: selected.length,
        candidates: contacts.length,
        selectedBy: selectedBy + (states.length ? '+state-groups' : ''),
        groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
      },
    };
  }
  const sorted = [...pool].sort((a, b) => contactSortKey(a).localeCompare(contactSortKey(b)));
  const count = selector.minCount ?? opts.defaultCount ?? 1;
  if (sorted.length < count) {
    missing.push({
      code: sorted.length === 0 ? 'NO_ELIGIBLE_CONTACT' : 'CONTACT_INSUFFICIENT',
      message: '符合条件的好友不足：需要 ' + count + ' 个，实际 ' + sorted.length + ' 个',
      required: true,
      blocking: true,
      slot: opts.slot,
      detail: { required: count, available: sorted.length, rule: selector.raw, accountId: opts.accountId },
    });
  }
  const selected = sorted.slice(0, count);
  if (selected.length) selectedBy += '+first-matching';
  return {
    selected,
    groups: {},
    missing,
    meta: { rule: selector.raw, matched: selected.length, candidates: contacts.length, selectedBy },
  };
}

/** 工作簿写入前的身份唯一性校验（与 wechat_data.py 规则一致）。 */
export function checkWechatIdentity(contacts: WechatContact[], selected: WechatContact[]): MissingReason[] {
  const missing: MissingReason[] = [];
  const counts = new Map<string, number>();
  for (const c of contacts) {
    const key = String(c.wechatId ?? '').trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const seenSelected = new Set<string>();
  for (const c of selected) {
    const rawId = String(c.wechatId ?? '');
    const id = rawId.trim();
    if (!id) {
      missing.push({
        code: 'CONTACT_MISSING_WECHAT_ID',
        message: '选中好友缺少微信号，无法写入导入表: ' + (c.inventoryRef || c.nickname || '未知'),
        required: true,
        blocking: true,
        detail: { inventoryRef: c.inventoryRef, nickname: c.nickname },
      });
      continue;
    }
    if (rawId !== rawId.trim()) {
      missing.push({ code: 'CONTACT_WECHAT_ID_WHITESPACE', message: '选中好友微信号包含首尾空白，拒绝写入', required: true, blocking: true, detail: { inventoryRef: c.inventoryRef } });
    }
    const key = id.toLowerCase();
    if ((counts.get(key) || 0) !== 1) {
      missing.push({
        code: 'CONTACT_WECHAT_ID_AMBIGUOUS',
        message: '微信号在账号好友中不唯一，拒绝写入导入表: ' + id,
        required: true,
        blocking: true,
        detail: { inventoryRef: c.inventoryRef },
      });
    }
    if (seenSelected.has(key)) {
      missing.push({ code: 'DUPLICATE_TARGET', message: '选中目标重复: ' + id, required: true, blocking: true, detail: { wechatId: id } });
    }
    seenSelected.add(key);
  }
  return missing;
}

// ============ 工作簿生成辅助 ============

type OutputContext = {
  request: DataPrepRequest;
  state: WechatRuntimeState;
  ctx: MaterialContext;
  python?: PythonInfo;
  runId: string;
  outDir: string;
};

async function ensurePython(out: OutputContext): Promise<PythonInfo | undefined> {
  if (out.python) return out.python;
  const r = await resolvePython(out.request.runtime.pythonBin);
  if (!r.ok) {
    out.state.missing.push(r.missing);
    return undefined;
  }
  out.python = r.python;
  return r.python;
}

async function generateWorkbook(
  out: OutputContext,
  opts: { templateId: string; filename: string; rows: Array<Array<string | number | null>>; textColumns?: string[] },
): Promise<FileRef | undefined> {
  const tplDef = WORKBOOK_TEMPLATES[opts.templateId];
  if (!tplDef) {
    addMissing(out.state, 'TEMPLATE_UNKNOWN', '未知业务模板: ' + opts.templateId);
    return undefined;
  }
  const python = await ensurePython(out);
  if (!python) return undefined;
  // 实际业务模板优先：调用方显式指定且可读；否则使用共享模板。
  let templatePath: string | undefined;
  let templateSource: DataSourceRef;
  if (out.request.options?.templatePath) {
    templatePath = resolve(out.request.options.templatePath);
    templateSource = { type: 'provided-input', path: templatePath, detail: '调用方提供实际业务模板' };
    if (!existsSync(templatePath)) {
      addMissing(out.state, 'TEMPLATE_NOT_FOUND', '指定的业务模板不存在: ' + templatePath);
      return undefined;
    }
  } else {
    const tplRef = resolveTemplateRef(out.ctx, opts.templateId);
    if (!tplRef.ok) {
      out.state.missing.push(tplRef.missing);
      return undefined;
    }
    templatePath = tplRef.file.path;
    templateSource = tplRef.file.source;
    out.state.sources.push(tplRef.file.source);
    out.state.files.push(tplRef.file);
  }
  const outPath = assertPrivateOutput(out.request.runtime.privateRoot, resolve(out.outDir, safeBasename(opts.filename)));
  if (out.request.runtime.dryRun) {
    const readTpl = await readWorkbook(python, templatePath);
    const header = (readTpl.ok ? readTpl.sheets[0]?.rows[0] || [] : []).map((v) => String(v ?? '').trim()).filter(Boolean);
    const planned: FileRef = { id: 'planned:' + opts.filename, kind: 'workbook', path: outPath, relativePath: opts.filename, scope: 'runtime-private', format: 'xlsx', rows: opts.rows.length, columns: header, template: opts.templateId, usage: 'generated-workbook', source: { type: 'generated', id: opts.templateId, path: outPath, detail: 'dryRun 计划路径，未写入' }, verified: false };
    out.state.files.push(planned);
    return planned;
  }
  const res = await writeWorkbook(python, {
    outPath,
    templatePath,
    templateId: opts.templateId,
    expectedHeaders: tplDef.headers,
    rows: opts.rows,
    textColumns: opts.textColumns || tplDef.textColumns,
    sheetName: undefined,
  });
  if (!res.ok) {
    if (res.missing) out.state.missing.push(res.missing);
    return undefined;
  }
  const file: FileRef = {
    id: 'generated:' + opts.filename,
    kind: 'workbook',
    path: outPath,
    relativePath: opts.filename,
    scope: 'runtime-private',
    format: 'xlsx',
    size: res.size,
    sha256: res.sha256,
    rows: res.rows,
    columns: res.columns,
    template: opts.templateId,
    usage: 'generated-workbook',
    source: { type: 'generated', id: opts.templateId, path: outPath, sha256: res.sha256, detail: '按业务模板生成并回读校验' },
    verified: true,
  };
  out.state.files.push(file);
  return file;
}

function addCopyToState(out: OutputContext, key: string, opts: { required?: boolean; storeAs?: string } = {}): { ok: boolean; texts: string[] } {
  const r = resolveCopyText(out.ctx, key, { required: opts.required });
  if (!r.ok) {
    if (r.missing) out.state.missing.push(r.missing);
    return { ok: false, texts: [] };
  }
  if (r.source) out.state.sources.push(r.source);
  out.state.data[opts.storeAs || ('copy.' + key)] = r.texts;
  return { ok: true, texts: r.texts };
}

// ============ 主流程 ============

// 只索引现有数据，不复制号码到公共仓或索引文件。
export function addPaths(root:string) {
  const dir = resolve(root,'wxauto-add');
  return {dir, pool:resolve(dir,'targets.xlsx'), used:resolve(dir,'used')};
}

// 统一登记各槽位默认使用的离线样本编号。
const addSamples: Record<string,string> = {
  '{$contact.candidateP02}':'05', '{$file.addPrefix}':'40', '{$file.addDuplicate}':'07',
};

export async function addCatalog(workspace:string, privateRoot:string) {
  const {dataset} = await import('../wechat-auto-add/local.ts');
  const batch = dataset(workspace);
  if (!batch) throw Error('专项离线清单缺失或校验失败，请检查 datasets.py 和样本哈希');
  const folder = resolve(workspace,'data/private/wechat-auto-add-offline',batch.dataset);
  const manifest = JSON.parse(readFileSync(resolve(folder,'cases.json'),'utf8'));
  const paths = addPaths(privateRoot);
  const cases = manifest.cases.map((x:{file:string;sha256:string})=>({
    number:x.file.slice(0,2), file:x.file, path:resolve(folder,x.file), sha256:x.sha256, offlineOnly:true
  })) as {number:string; file:string; path:string; sha256:string; offlineOnly:boolean}[];
  return { ...paths, offlineDefaults:addSamples, poolExists:existsSync(paths.pool),
    usedCount:existsSync(paths.used)?readdirSync(paths.used).filter(x=>x.endsWith('.json')).length:0,
    batch, cases };
}

// 历史使用统计仅用于展示，不参与本次备数。
export async function prepareWechat(
  request: DataPrepRequest,
  ctx: MaterialContext,
  provider: WechatDataSource | undefined,
  opts: { mode: 'offline' | 'live'; runId: string },
): Promise<{ state: WechatRuntimeState }> {
  const state = newWechatState();
  const contract = request.contract;
  const recipe = getRecipe(contract.slug);
  if (!recipe || !recipe.wechat) {
    addMissing(state, 'SKILL_RECIPE_MISSING', '未登记该微信技能的备数配方: ' + contract.slug);
    return { state };
  }
  const wr = recipe.wechat;
  const provided = request.provided || {};
  const fields = (provided.fields || {}) as Record<string, unknown>;
  const outDir = privateRunDir(request, opts.runId);
  const out: OutputContext = { request, state, ctx, runId: opts.runId, outDir };
  const emptyData = (extra: Record<string, unknown> = {}) => {
    state.data = { ...state.data, ...extra };
    return { state };
  };

  // 无联系人/设备的纯参数技能
  if (wr.kind === 'device') {
    const installDir = request.target.wechatInstallDir || (typeof fields.wechatInstallDir === 'string' ? fields.wechatInstallDir : '');
    const installBinding = contract.dynamicBindings.find((b) => b.kind === 'wechat-install-dir');
    if (installDir) {
      const slot = installBinding?.slot || '{$device.wechatInstallDir}';
      binding(state, slot, 'wechat-install-dir', installBinding?.required ?? false, installDir, {
        type: 'device-config',
        detail: '目标设备微信安装目录',
      });
      state.data.wechatInstallDir = installDir;
    } else if (installBinding?.required) {
      addMissing(state, 'DEVICE_BINDING_MISSING', '缺少目标设备微信安装目录（wechatInstallDir）', { slot: installBinding.slot });
    }
    state.data.count = fields.count ?? null;
    state.data.noPrep = true;
    state.data.noPrepReason = recipe.noPrepReason;
    state.data.interfaceNeeds = recipe.interfaceNeeds || [];
    return { state };
  }

  if (!provider) {
    addMissing(state, opts.mode === 'offline' ? 'WECHAT_PROVIDER_UNAVAILABLE' : 'WECHAT_PROVIDER_UNAVAILABLE', '缺少微信只读数据源（离线请提供 provided.wechat 合成快照；真实环境请提供受控 MCP 数据源）');
    return { state };
  }

  // 账号与快照
  const prepared = await prepareWechatAccounts(request, state, provider, recipe, { mode: opts.mode });
  if (!prepared.length) return { state };
  const accountSlots = contract.dynamicBindings.filter((b) => b.kind === 'wechat-account');
  const accounts = prepared.map((p) => p.account);
  const accountValues = (fields.wechatAccountValues && typeof fields.wechatAccountValues === 'object') ? (fields.wechatAccountValues as Record<string, unknown>) : {};
  const realAccountSlots = accountSlots.filter((slotDef) => {
    const kind = classifyAccountBindingRule(slotDef.selectionRule);
    if (kind === 'account') return true;
    let value: string | undefined;
    const override = accountValues[slotDef.slot];
    if (typeof override === 'string' && override.trim()) value = override.trim();
    else if (kind === 'sales') value = String(fields.salesName ?? fields.sales_name ?? (opts.mode === 'offline' ? '离线销售甲' : '')).trim() || undefined;
    else if (kind === 'account-text') { const acc = accounts[0]; value = acc ? (acc.wechatId || acc.accountId) : undefined; }
    if (value) binding(state, slotDef.slot, 'wechat-account', slotDef.required, value, { type: 'provided-input', detail: kind === 'sales' ? '测试销售姓名（合成/提供）' : '当前登录微信账号标识' });
    else if (slotDef.required) {
      binding(state, slotDef.slot, 'wechat-account', true, null, { type: 'provided-input', detail: '缺少标量账号槽位值' }, { status: 'missing' });
      addMissing(state, 'ACCOUNT_VALUE_REQUIRED', '缺少槽位 ' + slotDef.slot + ' 的值: ' + slotDef.selectionRule, { slot: slotDef.slot });
    }
    return false;
  });
  if (realAccountSlots.length) {
    if (wr.accountMode === 'multi') {
      if (realAccountSlots.length === 1) {
        binding(state, realAccountSlots[0].slot, 'wechat-account', realAccountSlots[0].required, accounts, {
          type: provider.kind === 'mcp' ? 'mcp' : 'provided-input',
          accountId: accounts.map((a) => a.accountId).join(','),
          detail: '当前登录微信账号列表（多账号）',
        });
      } else {
        realAccountSlots.forEach((slotDef, idx) => {
          if (accounts[idx]) binding(state, slotDef.slot, 'wechat-account', slotDef.required, accounts[idx], { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: accounts[idx].accountId, detail: '当前登录微信账号' });
          else if (slotDef.required) {
            binding(state, slotDef.slot, 'wechat-account', true, null, { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', detail: '账号槽位未分配' }, { status: 'missing' });
            addMissing(state, 'WECHAT_ACCOUNT_INSUFFICIENT', '声明了 ' + realAccountSlots.length + ' 个需要账号的槽位，仅取得 ' + accounts.length + ' 个账号', { slot: slotDef.slot });
          }
        });
      }
    } else {
      realAccountSlots.forEach((slotDef, idx) => {
        const acc = accounts[Math.min(idx, accounts.length - 1)];
        binding(state, slotDef.slot, 'wechat-account', slotDef.required, acc, { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: acc.accountId, detail: '当前登录微信账号（自动获取）' });
      });
      state.data.accounts = accounts;
    }
  }
  state.data.account = accounts[0];
  if (wr.accountMode === 'multi') state.data.accounts = accounts;

  // 多账号重合检测（独立于联系人选择）
  const primary = prepared[0];
  if (contract.slug === 'wx-overlap-detect' || wr.kind === 'accounts') {
    return { state: finalizeOverlap(out, prepared, provider, fields) };
  }

  // 通用角色：仅将语义为真实好友的 wechat-contact 槽位作为目标联系人；标签/备注词等作为标量值在下方单独解析。
  const primaryContacts = primary.contacts || [];
  const targetContactSlots = contract.dynamicBindings.filter((b) => b.kind === 'wechat-contact' && classifyContactBindingRule(b.selectionRule) === 'contact');
  const contactSlot = targetContactSlots[0];
  const approvedRefs = provided.approvedRefs;
  const contactSlotRule = contactSlot?.selectionRule || (typeof fields.selectionRule === 'string' ? fields.selectionRule : '');
  const selector = parseSelectionRule(contactSlotRule || wr.defaultSelector || '');
  const requireContacts = wr.contactsRequired === true || Boolean(contactSlot?.required);
  let selectedContacts: WechatContact[] = [];
  let selectionMeta: ContactSelectionResult['meta'] | undefined;
  const needContactSelection = contract.slug !== 'wxauto-add' && Boolean(contactSlot) && contract.slug !== 'wxsubmit' && contract.slug !== 'wx-invite-to-group';
  if (needContactSelection) {
    if (primary.contacts) {
      const defaultCount = typeof fields.contactCount === 'number' && Number.isInteger(fields.contactCount) && fields.contactCount > 0 ? fields.contactCount : 1;
      const fRefs = extractFRuleRefs(contactSlotRule);
      const fMatched = fRefs.length ? primaryContacts.filter((c) => fRefs.some((tok) => contactMatchesFRef(c, tok))) : [];
      if (fMatched.length) {
        const take = selector.minCount ?? fMatched.length;
        selectedContacts = fMatched.slice(0, take);
        selectionMeta = { rule: contactSlotRule, matched: selectedContacts.length, candidates: primaryContacts.length, selectedBy: 'rule-explicit-ref' };
      } else {
        const res = applyContactSelector(primaryContacts, selector, { approvedRefs, accountId: primary.account.accountId, defaultCount, slot: contactSlot!.slot });
        selectedContacts = res.selected;
        selectionMeta = res.meta;
        state.missing.push(...res.missing);
      }
      const identityMissing = checkWechatIdentity(primaryContacts, selectedContacts);
      if (wr.kind === 'workbook' || wr.kind === 'copy' || wr.kind === 'media-fields' || contract.slug === 'wx-kefu') state.missing.push(...identityMissing);
      const groupStats: Record<string, number> = {};
      for (const c of primaryContacts) {
        if (matchState(c, 'hasRemark')) groupStats.hasRemark = (groupStats.hasRemark || 0) + 1;
        if (matchState(c, 'emptyRemark')) groupStats.emptyRemark = (groupStats.emptyRemark || 0) + 1;
        if (matchState(c, 'hasLabels')) groupStats.hasLabels = (groupStats.hasLabels || 0) + 1;
        if (matchState(c, 'emptyLabels')) groupStats.emptyLabels = (groupStats.emptyLabels || 0) + 1;
      }
      state.data.contactStates = groupStats;
      state.data.selectedContacts = selectedContacts.map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, nickname: c.nickname, remark: c.remark, labels: c.labels }));
      binding(state, contactSlot!.slot, 'wechat-contact', contactSlot!.required, selectedContacts.length ? contactBindingValue(selectedContacts) : null, {
        type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: primary.account.accountId, detail: '按规则筛选的测试好友',
      }, {
        status: selectedContacts.length ? 'resolved' : 'missing', selection: selectionMeta,
        baseline: selectedContacts.map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, wxid: c.wxid, nickname: c.nickname, remark: c.remark, labels: c.labels })),
      });
    } else if (requireContacts) {
      binding(state, contactSlot!.slot, 'wechat-contact', contactSlot!.required, null, { type: 'mcp', detail: '好友快照不可用' }, { status: 'missing' });
    }
  }

  // 按技能生成专属数据
  switch (contract.slug) {
    case 'wechat-multi-launch':
      return emptyData();
    case 'wx-overlap-detect':
      break;
    case 'wxauto-add': {
      const hello = addCopyToState(out, 'add_hello', { required: true });
      state.data.messages = { addHello: hello.texts };
      // 目标名单：fields.addTargets 或 provided.files.addList（离线使用共享合成名单）。
      let targetRows: Array<{ id: string; remark: string; prefix: string }> = [];
      const live = opts.mode === 'live';
      const pool = addPaths(request.runtime.privateRoot).pool;
      const slot = contract.dynamicBindings.find(b=>b.kind==='workbook-file');
      const single = contract.dynamicBindings.find(b=>b.slot==='{$contact.candidateP02}');
      const preferred = addSamples[slot?.slot ?? single?.slot ?? ''];
      // 原始表直接交给参数生成，保留空行、冲突、重复和损坏文件等测试特征。
      if (!request.runtime.dryRun && !provided.files?.addList && !fields.addTargets && (fields.addCase != null || (!live && preferred))) {
        const number = String(fields.addCase ?? preferred).padStart(2,'0');
        try {
          const catalog = await addCatalog(request.runtime.workspaceRoot!,request.runtime.privateRoot);
          const item = catalog.cases.find(c=>c.number===number);
          if (!item || sha256File(item.path)!==item.sha256) throw Error();
          const source:DataSourceRef = {type:'generated',path:item.path,caseKey:number,sha256:item.sha256,offlineOnly:true};
          state.sources.push(source);
          state.data.addCase = item;
          if (slot) {
            binding(state,slot.slot,slot.kind,slot.required,item.path,source);
            state.data.workbook = {file:item.path};
          } else if (single) {
            const python = await ensurePython(out);
            if (!python) return {state};
            const read = await readWorkbook(python,item.path);
            const rows = read.ok ? read.sheets[0]?.rows : undefined;
            if (!rows || rows.length!==2 || !rows[1]?.[0]) throw Error();
            const id = String(rows[1][0]);
            binding(state,single.slot,single.kind,single.required,id,source);
            state.data.targets = [{id}];
          }
          break;
        } catch {
          addMissing(state,'ADD_CASE_INVALID','无法加载专项样本 '+number+' 或与场景不符');
          return {state};
        }
      }
      const list = provided.files?.addList ?? (live && !fields.addTargets && existsSync(pool) ? pool : undefined);
      if (list && fields.addTargets) {
        addMissing(state,'ADD_SOURCE_CONFLICT','名单文件和手填目标只能选一个');
        return {state};
      }
      let rawTargets = fields.addTargets;
      if (list) {
        const python = await ensurePython(out);
        if (!python) return {state};
        if (typeof list !== 'string' || !/\.xlsx$/i.test(list) || !existsSync(list)) {
          addMissing(state,'INVALID_ADD_LIST','请核对 Excel 名单路径');
          return {state};
        }
        const book = await readWorkbook(python, list);
        const sheet = book.ok ? book.sheets[0] : undefined;
        if (!sheet || sheet.formulaCells || !/微信|手机|电话/.test(String(sheet.rows[0]?.[0]))) {
          addMissing(state,'INVALID_ADD_LIST','请核对首列标题及公式');
          return {state};
        }
        rawTargets = sheet.rows.slice(1).map(([id,remark,prefix])=>({id,remark,prefix}));
        state.sources.push({type:'provided-input',path:list,sha256:sha256File(list)});
      }
      if (Array.isArray(rawTargets)) {
        for (const t of rawTargets) {
          if (typeof t === 'string') {
            if (t.trim()) targetRows.push({id:t.trim(),remark:'',prefix:''});
            continue;
          }
          if (!t || typeof t !== 'object') continue;
          const obj = t as Record<string, unknown>;
          const id = String(obj.id ?? obj.wechatId ?? obj.phone ?? '').trim();
          if (!id) continue;
          targetRows.push({ id, remark: String(obj.remark ?? ''), prefix: String(obj.prefix ?? '') });
        }
      }
      if (!targetRows.length && opts.mode === 'offline') {
        // 离线使用共享 add.xlsx 行
        const python = await ensurePython(out);
        if (python) {
          const asset = resolveAssetRef({ repo: 'wanxiang-qa-assets', path: 'wechat/tables/add.xlsx', usage: 'offline-prototype' }, ctx);
          if (asset.ok) {
            state.sources.push(asset.asset.file.source);
            state.files.push(asset.asset.file);
            const read = await readWorkbook(python, asset.asset.absPath);
            if (read.ok) {
              const rows = read.sheets[0]?.rows || [];
              for (const r of rows.slice(1)) {
                const id = String(r[0] ?? '').trim();
                if (!id) continue;
                targetRows.push({ id, remark: String(r[1] ?? ''), prefix: String(r[2] ?? '') });
              }
            }
          }
        }
      }
      if (!targetRows.length && !provided.files?.addList && !fields.addTargets && fields.addCase == null) {
        const poolRoot = request.runtime.workspaceRoot || resolve(request.runtime.privateRoot, '../../..');
        const desiredCount = Number(fields.contactCount);
        const picked = pickWechatTargets(poolRoot, {
          count: Number.isSafeInteger(desiredCount) && desiredCount > 0 ? desiredCount : undefined,
          includeFake: true,
        });
        for (const entry of picked) {
          const id = String(entry.id ?? '').trim();
          if (!id) continue;
          targetRows.push({
            id,
            remark: String(entry.remark ?? ''),
            prefix: String(entry.prefix ?? ''),
          });
        }
        if (targetRows.length) {
          state.sources.push({ type: 'provided-input', detail: '测试目标池兜底' });
        }
      }
      if (!targetRows.length) {
        addMissing(state, 'ADD_TARGETS_EMPTY', '目标名单为空，请检查表格或目标列表', { slot: contactSlot?.slot });
      }
      // 保留输入顺序与重复项，历史记录、本人、已有好友均不参与筛选。
      const count = single ? 1 : Number(fields.contactCount ?? (list === pool && !provided.files?.addList ? 1 : targetRows.length));
      state.data.addSelection = {available:targetRows.length,excluded:0};
      if (!Number.isSafeInteger(count) || count < 1 || count > targetRows.length) {
        if (targetRows.length) addMissing(state,'ADD_TARGETS_INSUFFICIENT','名单行数不足或数量无效，可用数量 '+targetRows.length);
        return {state};
      }
      if (fields.randomAdd === true) {
        for (let i=targetRows.length-1;i>0;i--) {
          const j=randomInt(i+1);
          [targetRows[i],targetRows[j]]=[targetRows[j],targetRows[i]];
        }
      }
      const selected = targetRows.slice(0,count);
      const friendIds = new Set((primary.contacts || []).map((c) => String(c.wechatId || '').toLowerCase()).filter(Boolean));
      const classified = selected.map((r) => ({ ...r, existingFriend: primary.contactsSnapshot ? friendIds.has(r.id.toLowerCase()) : undefined }));
      if (selected.length) {
        const file = await generateWorkbook(out, {
          templateId: 'wechat-add',
          filename: 'wechat-add.xlsx',
          rows: selected.map((r) => [r.id, r.remark, r.prefix]),
        });
        if (file) state.data.workbook = { file: file.path, rows: selected.length, columns: file.columns };
      }
      state.data.targets = classified;
      if (classified.length) {
        for (const b of contract.dynamicBindings) {
          if (b.slot === '{$contact.candidateP02}') binding(state,b.slot,b.kind,b.required,classified[0].id,{type:'provided-input',detail:'指定添加目标'});
          const book = state.data.workbook as {file:string}|undefined;
          if (b.slot === '{$file.addPrefix}' && book) binding(state,b.slot,b.kind,b.required,book.file,{type:'generated',path:book.file});
        }
      }
      break;
    }
    case 'wx-batch-contact-tags': {
      const tagValue = fields.tagValue ?? (Array.isArray(fields.tags) ? fields.tags.join(',') : undefined) ?? 'QA测试标签';
      const tags = String(tagValue).trim();
      if (!tags) addMissing(state, 'TAG_VALUE_REQUIRED', '缺少要写入的标签内容');
      const rows = selectedContacts.map((c) => [String(c.wechatId ?? ''), String(c.nickname ?? ''), tags]);
      if (selectedContacts.length) {
        const file = await generateWorkbook(out, { templateId: 'wechat-tags', filename: 'wechat-tags.xlsx', rows });
        if (file) {
          state.data.workbook = { file: file.path, rows: rows.length, columns: file.columns };
          const wbSlot = contract.dynamicBindings.find((b) => b.kind === 'workbook-file');
          if (wbSlot) binding(state, wbSlot.slot, wbSlot.kind, wbSlot.required, file.path, { type: 'generated', path: file.path, detail: '本模块生成的受控标签工作簿' });
        }
      }
      state.data.tags = { unified: tags, rows: rows.map((r) => ({ wechatId: r[0], tag: r[2] })), baseline: state.bindings[contactSlot?.slot || '']?.baseline };
      break;
    }
    case 'wx-batch-remark-edit': {
      const actionText = String(fields.action ?? '').trim();
      const ruleText = contactSlotRule;
      const action = actionText || (/导出|export/i.test(ruleText) ? 'export' : /异常好友/.test(ruleText) ? 'remark' : 'contacts');
      if (action === 'export') {
        const exportRef = contract.assetRefs.find((r) => r.usage === 'export-fixture' && (r.path.endsWith('cases.json') || r.path.includes('wechat/export'))) || {
          repo: 'wanxiang-qa-assets' as const,
          path: 'wechat/export/cases.json',
          caseKey: typeof fields.caseKey === 'string' ? fields.caseKey : undefined,
          usage: 'export-fixture',
        };
        const caseKey = typeof fields.caseKey === 'string' && fields.caseKey ? fields.caseKey : exportRef.caseKey || 'both';
        const ref = { ...exportRef, caseKey };
        const resolved = resolveAssetRef(ref, ctx);
        if (!resolved.ok) {
          state.missing.push(resolved.missing);
        } else {
          state.sources.push(resolved.asset.file.source);
          state.files.push(resolved.asset.file);
          const python = await ensurePython(out);
          if (python) {
            const casesPath = resolve(ctx.roots.assetsRoot, 'wechat/export/cases.json');
            const cases = JSON.parse(readFileSync(casesPath, 'utf8').replace(/^\uFEFF/, ''));
            const caseDef = cases.cases?.[caseKey];
            const columns: string[] = Array.isArray(cases.columns) ? cases.columns : [];
            const read = await readWorkbook(python, resolved.asset.absPath);
            if (!read.ok) {
              addMissing(state, 'EXPORT_FIXTURE_INVALID', '导出对照输入文件无法读取: ' + read.message);
            } else {
              const header = (read.sheets[0]?.rows[0] || []).map((v) => String(v ?? '').trim()).filter(Boolean);
              const headerOk = exportInputHeaderOk(header);
              if (!headerOk || !caseDef || !Array.isArray(caseDef.expected)) {
                addMissing(state, 'EXPORT_FIXTURE_INVALID', '导出对照工作簿表头或期望值不完整: caseKey=' + caseKey, { detail: { header, columns } });
              } else {
                state.data.export = { caseKey, columns, expected: caseDef.expected, friendTypes: caseDef.friend_types, inputFile: resolved.asset.absPath, inputRows: (read.sheets[0]?.rows || []).length - 1 };
                state.data.action = 'export';
              }
            }
          }
        }
        break;
      }
      // 普通名单或异常名单修改备注
      if (action === 'remark') {
        const prior = typeof provided.files?.sendResult === 'string' ? provided.files.sendResult : typeof fields.sendResultPath === 'string' ? fields.sendResultPath : '';
        if (!prior) {
          addMissing(state, 'PRIOR_RESULT_REQUIRED', '异常好友修改备注需要上一任务发送结果表（provided.files.sendResult 或 fields.sendResultPath）');
          break;
        }
        const v = validateFile(prior, { kind: 'xlsx' });
        if (!v.ok) {
          addMissing(state, 'PRIOR_RESULT_INVALID', '发送结果表校验失败: ' + v.issues.map((i) => i.code).join(','));
          break;
        }
        const remarkKey = 'remark_friend_check';
        const copy = addCopyToState(out, remarkKey, { required: true });
        state.files.push({
          id: 'provided:sendResult',
          kind: 'workbook',
          path: resolve(prior),
          scope: 'provided',
          format: v.format,
          size: v.size,
          sha256: v.sha256,
          usage: 'prior-result',
          source: { type: 'provided-input', path: resolve(prior), sha256: v.sha256, detail: '上一任务发送结果表' },
          verified: true,
        });
        state.data.remark = { action: 'remark', priorResult: resolve(prior), remarkText: copy.texts[0] };
        break;
      }
      const remarkMode = String(fields.remarkMode ?? 'overwrite').trim();
      if (!['overwrite', 'prepend', 'append', 'clear'].includes(remarkMode)) {
        addMissing(state, 'REMARK_MODE_INVALID', '不支持的备注修改方式: ' + remarkMode);
        break;
      }
      let newRemark = typeof fields.remarkText === 'string' ? fields.remarkText : '';
      if (!newRemark) {
        const map: Record<string, string> = { overwrite: 'remark_overwrite', prepend: 'remark_prepend', append: 'remark_append' };
        if (remarkMode !== 'clear') {
          const copy = addCopyToState(out, map[remarkMode], { required: false });
          newRemark = copy.texts[0] || '';
        }
      }
      if (remarkMode !== 'clear' && !newRemark.trim()) {
        addMissing(state, 'REMARK_VALUE_REQUIRED', '备注修改缺少明确的新备注内容（fields.remarkText 或共享文案）');
      }
      const rows = selectedContacts.map((c) => [String(c.wechatId ?? ''), remarkMode === 'clear' ? '' : newRemark]);
      if (rows.length && !state.missing.some((m) => m.blocking && ['REMARK_VALUE_REQUIRED', 'CONTACT_MISSING_WECHAT_ID', 'CONTACT_WECHAT_ID_AMBIGUOUS'].includes(m.code))) {
        const file = await generateWorkbook(out, { templateId: 'wechat-remark', filename: 'wechat-remark.xlsx', rows });
        if (file) {
          const restoreRows = selectedContacts.map((c) => [String(c.wechatId ?? ''), String(c.remark ?? '')]);
          const restoreFile = await generateWorkbook(out, { templateId: 'wechat-remark', filename: 'wechat-remark-restore.xlsx', rows: restoreRows });
          state.data.remark = {
            action,
            mode: remarkMode,
            newRemark,
            workbook: file.path,
            restoreWorkbook: restoreFile?.path,
            restorePlan: selectedContacts.map((c) => ({
              inventoryRef: c.inventoryRef,
              wechatId: c.wechatId,
              originalRemark: String(c.remark ?? ''),
              restoreMode: String(c.remark ?? '').trim() ? 'overwrite' : 'clear',
            })),
          };
          const wbSlot = contract.dynamicBindings.find((b) => b.kind === 'workbook-file');
          if (wbSlot) binding(state, wbSlot.slot, wbSlot.kind, wbSlot.required, file.path, { type: 'generated', path: file.path, detail: '本模块生成的受控备注工作簿' });
        }
      }
      break;
    }
    case 'wx-friend-check': {
      const actionText = String(fields.action ?? '').trim();
      const ruleText = contactSlotRule;
      const action = actionText || ((/修改|remark/i.test(ruleText) && !/仅导出|export/i.test(ruleText)) ? 'remark' : 'export');
      if (action === 'export') {
        const caseKey = typeof fields.caseKey === 'string' && fields.caseKey ? fields.caseKey : 'both';
        const ref = { repo: 'wanxiang-qa-assets' as const, path: 'wechat/export/cases.json', caseKey, usage: 'export-fixture' };
        const resolved = resolveAssetRef(ref, ctx);
        if (!resolved.ok) {
          state.missing.push(resolved.missing);
        } else {
          state.sources.push(resolved.asset.file.source);
          state.files.push(resolved.asset.file);
          const python = await ensurePython(out);
          if (python) {
            const cases = JSON.parse(readFileSync(resolve(ctx.roots.assetsRoot, 'wechat/export/cases.json'), 'utf8').replace(/^\uFEFF/, ''));
            const caseDef = cases.cases?.[caseKey];
            const columns: string[] = Array.isArray(cases.columns) ? cases.columns : [];
            const read = await readWorkbook(python, resolved.asset.absPath);
            if (!read.ok) {
              addMissing(state, 'EXPORT_FIXTURE_INVALID', '导出对照输入文件无法读取: ' + read.message);
            } else {
              const header = (read.sheets[0]?.rows[0] || []).map((v) => String(v ?? '').trim()).filter(Boolean);
              const headerOk = exportInputHeaderOk(header);
              if (!headerOk || !caseDef || !Array.isArray(caseDef.expected)) {
                addMissing(state, 'EXPORT_FIXTURE_INVALID', '导出对照工作簿表头或期望值不完整: caseKey=' + caseKey);
              } else {
                state.data.export = { caseKey, columns, expected: caseDef.expected, friendTypes: caseDef.friend_types, inputFile: resolved.asset.absPath, inputRows: (read.sheets[0]?.rows || []).length - 1 };
                state.data.action = 'export';
              }
            }
          }
        }
        break;
      }
      const prior = typeof provided.files?.sendResult === 'string' ? provided.files.sendResult : typeof fields.sendResultPath === 'string' ? fields.sendResultPath : '';
      if (!prior) {
        addMissing(state, 'PRIOR_RESULT_REQUIRED', '异常好友修改备注需要上一任务发送结果表（provided.files.sendResult）');
        break;
      }
      const v = validateFile(prior, { kind: 'xlsx' });
      if (!v.ok) {
        addMissing(state, 'PRIOR_RESULT_INVALID', '发送结果表校验失败: ' + v.issues.map((i) => i.code).join(','));
        break;
      }
      const copy = addCopyToState(out, 'remark_friend_check', { required: true });
      state.files.push({ id: 'provided:sendResult', kind: 'workbook', path: resolve(prior), scope: 'provided', format: v.format, size: v.size, sha256: v.sha256, usage: 'prior-result', source: { type: 'provided-input', path: resolve(prior), sha256: v.sha256 }, verified: true });
      state.data.remark = { action: 'remark', priorResult: resolve(prior), remarkText: copy.texts[0] };
      break;
    }
    case 'wx-invite-to-group': {
      const chatSlot = contract.dynamicBindings.find((b) => b.kind === 'wechat-group');
      const groupSelector = parseSelectionRule(contactSlotRule || '');
      const groupName = String(fields.groupName ?? groupSelector.groupName ?? '').trim();
      const rooms = primary.chatrooms || [];
      let group: WechatChatroom | undefined;
      if (!rooms.length) {
        // 群聊快照缺失已在上面记录
      } else if (groupName) {
        const hits = rooms.filter((r) => r.name === groupName || r.remark === groupName);
        if (hits.length === 0) addMissing(state, 'GROUP_NOT_FOUND', '群聊快照中未找到目标群: ' + groupName, { slot: chatSlot?.slot, detail: { groupName } });
        else if (hits.length > 1) addMissing(state, 'GROUP_AMBIGUOUS', '群聊同名冲突，拒绝自动选群: ' + groupName + '（命中 ' + hits.length + ' 个）', { slot: chatSlot?.slot, detail: { groupName, matches: hits.length } });
        else group = hits[0];
      } else if (rooms.length === 1) {
        group = rooms[0];
      } else {
        addMissing(state, 'GROUP_SELECTION_REQUIRED', '缺少目标群名（fields.groupName）且群聊快照不唯一，无法确定测试群', { slot: chatSlot?.slot, detail: { groups: rooms.length } });
      }
      if (group) {
        const slot = chatSlot?.slot || '{$wechat.group}';
        binding(state, slot, 'wechat-group', chatSlot?.required ?? true, group, { type: 'mcp', accountId: primary.account.accountId, detail: '精确匹配的目标测试群' });
        state.data.group = { chatroomId: group.chatroomId, name: group.name, memberCount: group.memberCount ?? null };
      }
      const inviteSelector = parseSelectionRule(contactSlotRule || wr.defaultSelector || '');
      let inviteContacts = selectedContacts;
      if (!inviteContacts.length && (contactSlot || primary.contacts)) {
        const res = applyContactSelector(primaryContacts, inviteSelector, {
          approvedRefs,
          accountId: primary.account.accountId,
          defaultCount: typeof fields.contactCount === 'number' ? fields.contactCount : 2,
          slot: contactSlot?.slot || '{$wechat.contact}',
        });
        inviteContacts = res.selected;
        if (contactSlot) {
          binding(state, contactSlot.slot, 'wechat-contact', contactSlot.required, res.selected, { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: primary.account.accountId, detail: '按规则筛选的邀请好友' }, { status: res.selected.length ? 'resolved' : 'missing', selection: res.meta, baseline: res.selected });
        }
        state.missing.push(...res.missing);
        state.missing.push(...checkWechatIdentity(primaryContacts, inviteContacts));
      }
      const hotkey = request.target.wechatHotkeys?.[primary.account.accountId] || String(fields.hotkey ?? '');
      if (group && inviteContacts.length) {
        const accountIdForRow = primary.account.wechatId || primary.account.accountId;
        const rows: Array<Array<string | number | null>> = inviteContacts.map((c) => [accountIdForRow, hotkey, group!.name, String(c.wechatId ?? '')]);
        if (fields.duplicateRow === true && rows.length) { rows.push([...rows[rows.length - 1]]); state.warnings.push('按字段 duplicateRow 故意保留一行重复邀请目标，用于边界对照'); }
        const file = await generateWorkbook(out, { templateId: 'wechat-invite', filename: 'wechat-invite.xlsx', rows });
        if (file) {
          const batchSize = typeof fields.batchSize === 'number' && Number.isInteger(fields.batchSize) ? fields.batchSize : undefined;
          let batches: Array<{ index: number; count: number }> | undefined;
          if (batchSize !== undefined) {
            if (batchSize < 1 || batchSize > 40) addMissing(state, 'BATCH_SIZE_INVALID', '批次人数超出 1-40 范围: ' + batchSize);
            else {
              batches = [];
              for (let i = 0, n = 0; i < rows.length; i += batchSize, n += 1) batches.push({ index: n + 1, count: Math.min(batchSize, rows.length - i) });
            }
          }
          state.data.invite = { workbook: file.path, rows: rows.length, group: group.name, account: accountIdForRow, hotkey, batchSize, batches, duplicateRowIncluded: fields.duplicateRow === true };
        }
      }
      break;
    }
    case 'wx-batch-timeline': {
      const text = addCopyToState(out, 'moments_text', { required: true });
      const gallery = addCopyToState(out, 'moments_gallery', { required: true });
      const media = matchMedia(ctx, 'image', 2, { required: fields.requireGallery === true, usage: '朋友圈多图配图', slot: '{$media.image}' });
      state.missing.push(...media.missing);
      state.warnings.push(...media.warnings);
      state.files.push(...media.files);
      state.data.accounts = accounts.map((a) => ({ accountId: a.accountId, wechatId: a.wechatId, wxid: a.wxid, nickname: a.nickname }));
      state.data.moments = [
        { text: text.texts[0] || '' },
        { text: gallery.texts[0] || '', images: media.files.map((f) => f.path) },
      ];
      break;
    }
    case 'wx-customer-intent': {
      const month = String(fields.calendarMonth ?? '').trim() || previousMonth(request.runtime.now);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        addMissing(state, 'CALENDAR_MONTH_INVALID', '自然月格式应为 YYYY-MM: ' + month);
      }
      const kwA = addCopyToState(out, 'intent_kw_a', { required: true });
      const kwB = addCopyToState(out, 'intent_kw_b', { required: true });
      const kwC = addCopyToState(out, 'intent_kw_c', { required: true });
      state.data.intent = { account: primary.account.accountId, calendarMonth: month, kw_a: kwA.texts.join('\n'), kw_b: kwB.texts.join('\n'), kw_c: kwC.texts.join('\n') };
      state.data.note = '会话内容由技能本地读取微信库；本模块只备账号、自然月与判定规则。';
      state.warnings.push('会话数据由技能运行时读取；当前受控 MCP 未提供会话只读预检接口（已记录接口需求）');
      break;
    }
    case 'wx-reply-status': {
      const value = typeof fields.timeValue === 'number' ? fields.timeValue : 24;
      const unit = String(fields.timeUnit ?? 'hour');
      if (!['hour', 'minute', 'none'].includes(unit)) addMissing(state, 'TIME_UNIT_INVALID', '不支持的时间单位: ' + unit);
      state.data.replyStatus = { accounts: accounts.map((a) => a.accountId), timeValue: value, timeUnit: unit, pendingOnly: fields.pendingOnly !== false };
      break;
    }
    case 'wx-delete-moments': {
      const range = fields.dateRange;
      if (!Array.isArray(range) || range.length !== 2 || range.some((d) => typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
        addMissing(state, 'DATE_RANGE_REQUIRED', '朋友圈周期清理需要两个日期组成的 date_range 数组');
      } else if (String(range[0]) > String(range[1])) {
        addMissing(state, 'DATE_RANGE_INVALID', 'date_range 起始日期晚于结束日期: ' + range.join(' ~ '));
      } else {
        state.data.deleteMoments = { account: primary.account.accountId, dateRange: [range[0], range[1]] };
      }
      state.warnings.push('朋友圈列表快照当前无受控 MCP 接口，删除前基线需人工/后续接口补充（已记录接口需求）');
      break;
    }
    case 'wx-follow-timeline': {
      const since = String(fields.since ?? '').trim();
      const until = typeof fields.until === 'string' ? fields.until.trim() : '';
      if (!since) addMissing(state, 'TIME_WINDOW_REQUIRED', '朋友圈跟发需要起始时间 since');
      if (since && until && since > until) addMissing(state, 'TIME_WINDOW_INVALID', 'since 晚于 until: ' + since + ' > ' + until);
      const source = selectedContacts[0];
      state.data.followTimeline = { account: primary.account.accountId, sourceFriend: source ? { inventoryRef: source.inventoryRef, wechatId: source.wechatId, nickname: source.nickname, remark: source.remark } : null, since, until: until || null };
      break;
    }
    case 'wx-kefu': {
      const target = selectedContacts[0];
      if (target) {
        const remark = String(target.remark ?? '').trim();
        const remarkCount = primaryContacts.filter((c) => String(c.remark ?? '').trim() === remark && remark).length;
        if (!remark) {
          addMissing(state, 'KEFU_REMARK_REQUIRED', 'AI 客服测试好友缺少独占备注，为防误回非测试联系人已拦截', { slot: contactSlot?.slot });
        } else if (remarkCount !== 1) {
          addMissing(state, 'KEFU_REMARK_AMBIGUOUS', '测试好友备注在当前账号命中 ' + remarkCount + ' 人，非独占备注，已拦截', { slot: contactSlot?.slot, detail: { remarkCount } });
        }
      }
      const triggers = resolveCopyKey(ctx, 'kefu_triggers', { required: true });
      if (!triggers.ok && triggers.missing) state.missing.push(triggers.missing);
      if (triggers.ok) {
        if (triggers.source) state.sources.push(triggers.source);
        state.data.kefu = { rules: triggers.value };
      }
      const img = matchMedia(ctx, 'image', 1, { required: fields.greetingMedia === true, usage: '欢迎语图片', slot: '{$media.image}' });
      state.missing.push(...img.missing);
      state.warnings.push(...img.warnings);
      state.files.push(...img.files);
      state.data.kefuGreeting = { images: img.files.map((f) => f.path) };
      state.data.target = target ? { inventoryRef: target.inventoryRef, wechatId: target.wechatId, remark: target.remark } : null;
      break;
    }
    case 'wx-moments-activate':
    case 'wx-moments-activate-new': {
      const source = String(fields.source ?? 'wechat');
      if (contract.slug === 'wx-moments-activate') {
        const hotkey = request.target.wechatHotkeys?.[primary.account.accountId] || String(fields.hotkey ?? '');
        if (hotkey) state.data.hotkey = hotkey;
      }
      const rows: Array<Array<string | number | null>> = [];
      for (const c of selectedContacts) {
        if (source === 'nickname') rows.push(['', String(c.nickname ?? ''), '']);
        else if (source === 'remark') rows.push(['', String(c.remark ?? ''), '']);
        else if (source === 'label') {
          const label = String(fields.labelName ?? (c.labels && c.labels[0]) ?? '').trim();
          if (!label) addMissing(state, 'LABEL_REQUIRED', '按标签筛选目标好友时缺少标签名');
          rows.push(['', '', label]);
        } else rows.push([String(c.wechatId ?? ''), '', '']);
      }
      if (rows.length) {
        const file = await generateWorkbook(out, { templateId: 'wechat-moments', filename: contract.slug + '.xlsx', rows });
        if (file) state.data.momentsActivate = { source, workbook: file.path, rows: rows.length, columns: file.columns };
      }
      const img = matchMedia(ctx, 'image', 1, { required: fields.requireImageVision === true, usage: '视觉识别测试图', slot: '{$media.image}' });
      state.missing.push(...img.missing);
      state.warnings.push(...img.warnings);
      state.files.push(...img.files);
      state.data.visionAssets = img.files.map((f) => f.path);
      break;
    }
    case 'wxcontacts-db-msg': {
      if (!selectedContacts.length) break;
      const mode = String(fields.messageMode ?? 'text');
      const messages: Array<{ kind: 'text' | 'image'; value: string }> = [];
      if (mode === 'empty') {
        // 故意留空，用于缺消息反例
      } else if (mode === 'media') {
        const begin = addCopyToState(out, 'dm_media_begin', { required: true });
        const end = addCopyToState(out, 'dm_media_end', { required: true });
        const img = matchMedia(ctx, 'image', 1, { required: true, usage: '图文私聊配图', slot: '{$media.image}' });
        state.missing.push(...img.missing);
        state.files.push(...img.files);
        if (begin.texts[0]) messages.push({ kind: 'text', value: begin.texts[0] });
        if (img.files[0]) messages.push({ kind: 'image', value: img.files[0].path });
        if (end.texts[0]) messages.push({ kind: 'text', value: end.texts[0] });
      } else if (Array.isArray(fields.messages) && fields.messages.length) {
        for (const m of fields.messages) {
          if (m && typeof m === 'object' && typeof (m as Record<string, unknown>).text === 'string') messages.push({ kind: 'text', value: String((m as Record<string, unknown>).text) });
          else if (typeof m === 'string' && m.trim()) messages.push({ kind: 'text', value: m });
        }
      } else {
        const key = mode === 'long' ? 'dm_long' : mode === 'special' ? 'dm_special' : 'dm_short';
        const copy = addCopyToState(out, key, { required: true });
        if (copy.texts[0]) messages.push({ kind: 'text', value: copy.texts[0] });
      }
      const six = messages.slice(0, 6).map((m) => m.value);
      const rows = selectedContacts.map((c) => [String(c.nickname ?? ''), String(c.wechatId ?? ''), String(c.remark ?? ''), ...six]);
      if (mode !== 'empty' && messages.length === 0) addMissing(state, 'MESSAGE_CONTENT_REQUIRED', '缺少可发送消息内容（文案或图文素材）');
      if (rows.length && !state.missing.some((m) => m.blocking && ['CONTACT_MISSING_WECHAT_ID', 'CONTACT_WECHAT_ID_AMBIGUOUS', 'MESSAGE_CONTENT_REQUIRED'].includes(m.code))) {
        const file = await generateWorkbook(out, { templateId: 'wechat-message', filename: 'wechat-message.xlsx', rows });
        if (file) state.data.messages = { mode, texts: messages.filter((m) => m.kind === 'text').map((m) => m.value), media: messages.filter((m) => m.kind === 'image').map((m) => m.value), workbook: file.path, rows: rows.length };
      }
      break;
    }
    case 'wxcontacts-db': {
      const contacts = primary.contacts || [];
      const friends = contacts.filter((c) => !c.type || c.type === '好友');
      const counts = {
        total: contacts.length,
        friends: friends.length,
        chatrooms: (primary.chatrooms || []).length,
        hasRemark: friends.filter((c) => matchState(c, 'hasRemark')).length,
        emptyRemark: friends.filter((c) => matchState(c, 'emptyRemark')).length,
        hasLabels: friends.filter((c) => matchState(c, 'hasLabels')).length,
        emptyLabels: friends.filter((c) => matchState(c, 'emptyLabels')).length,
      };
      const remarkFilters = Array.isArray(fields.remarkFilters) ? fields.remarkFilters.map(String) : [];
      const labelFilters = Array.isArray(fields.labelFilters) ? fields.labelFilters.map(String) : [];
      const excludeRemarkFilters = Array.isArray(fields.excludeRemarkFilters) ? fields.excludeRemarkFilters.map(String) : [];
      const excludeLabelFilters = Array.isArray(fields.excludeLabelFilters) ? fields.excludeLabelFilters.map(String) : [];
      const mkMatcher = (list: string[], source: (c: WechatContact) => string) => (c: WechatContact) => list.some((f) => source(c).toLowerCase().includes(f.toLowerCase()));
      const remarkSrc = (c: WechatContact) => String(c.remark ?? '');
      const labelSrc = (c: WechatContact) => (c.labels || []).join('\n');
      const includePreds = [remarkFilters.length ? mkMatcher(remarkFilters, remarkSrc) : null, labelFilters.length ? mkMatcher(labelFilters, labelSrc) : null].filter(Boolean) as Array<(c: WechatContact) => boolean>;
      const excludePreds = [excludeRemarkFilters.length ? mkMatcher(excludeRemarkFilters, remarkSrc) : null, excludeLabelFilters.length ? mkMatcher(excludeLabelFilters, labelSrc) : null].filter(Boolean) as Array<(c: WechatContact) => boolean>;
      const includeMode = fields.filterMode !== 'exclude';
      let filtered = friends;
      if (includePreds.length) filtered = includeMode ? filtered.filter((c) => includePreds.some((p) => p(c))) : filtered.filter((c) => !includePreds.some((p) => p(c)));
      if (excludePreds.length) filtered = filtered.filter((c) => !excludePreds.some((p) => p(c)));
      if (fields.requireFilterMatch === true && filtered.length === 0) {
        addMissing(state, 'FILTER_NO_MATCH', '按当前备注/标签筛选条件没有任何命中好友，无法验证筛选结果');
      }
      state.data.contactsSnapshot = {
        account: primary.account.accountId,
        counts,
        samples: {
          hasRemark: friends.filter((c) => matchState(c, 'hasRemark')).slice(0, 3).map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, remark: c.remark })),
          emptyRemark: friends.filter((c) => matchState(c, 'emptyRemark')).slice(0, 3).map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId })),
          hasLabels: friends.filter((c) => matchState(c, 'hasLabels')).slice(0, 3).map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, labels: c.labels })),
          emptyLabels: friends.filter((c) => matchState(c, 'emptyLabels')).slice(0, 3).map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId })),
        },
        filterCheck: { includeMode, remarkFilters, labelFilters, excludeRemarkFilters, excludeLabelFilters, matched: filtered.length, sample: filtered.slice(0, 5).map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, remark: c.remark, labels: c.labels })) },
      };
      break;
    }
    case 'wxsubmit': {
      const mode = String(fields.mode ?? 'info');
      const customerRef = String(fields.customerRef ?? '').trim();
      const contactName = String(fields.contactName ?? '').trim();
      let customer: WechatContact | undefined;
      if (customerRef) {
        const hits = primaryContacts.filter((c) => String(c.inventoryRef ?? '').toLowerCase() === customerRef.toLowerCase() || String(c.wechatId ?? '').toLowerCase() === customerRef.toLowerCase());
        if (hits.length === 0) addMissing(state, 'CUSTOMER_NOT_FOUND', '未在好友快照中找到指定客户: ' + customerRef);
        else if (hits.length > 1) addMissing(state, 'CUSTOMER_AMBIGUOUS', '客户标识命中多人，拒绝自动选择: ' + customerRef);
        else customer = hits[0];
      } else if (contactName) {
        const hits = primaryContacts.filter((c) => [c.nickname, c.remark, c.wechatId].some((v) => String(v ?? '').trim() === contactName));
        if (hits.length === 0) addMissing(state, 'CUSTOMER_NOT_FOUND', '未在好友快照中找到客户: ' + contactName);
        else if (hits.length > 1) addMissing(state, 'CUSTOMER_AMBIGUOUS', '客户昵称/备注命中 ' + hits.length + ' 人，存在同名歧义: ' + contactName);
        else customer = hits[0];
      } else {
        addMissing(state, 'CUSTOMER_SELECTION_REQUIRED', '需要明确客户标识（fields.customerRef 或 fields.contactName）');
      }
      const orderCopy = resolveCopyKey(ctx, 'order_info', { required: false });
      let orderFields: Record<string, unknown> = {};
      if (orderCopy.ok) {
        if (orderCopy.source) state.sources.push(orderCopy.source);
        if (orderCopy.value && typeof orderCopy.value === 'object') orderFields = { ...(orderCopy.value as Record<string, unknown>) };
      }
      if (fields.order && typeof fields.order === 'object') orderFields = { ...orderFields, ...(fields.order as Record<string, unknown>) };
      const chatImg = matchMedia(ctx, 'image', 1, { required: fields.requireScreenshot === true, usage: '合成聊天截图', slot: '{$media.image}' });
      state.missing.push(...chatImg.missing);
      state.files.push(...chatImg.files);
      state.data.order = {
        mode,
        account: primary.account.accountId,
        customer: customer ? { inventoryRef: customer.inventoryRef, wechatId: customer.wechatId, nickname: customer.nickname, remark: customer.remark } : null,
        fields: orderFields,
        screenshots: { chat: chatImg.files.map((f) => f.path) },
      };
      if (mode === 'submit') {
        const supplied: unknown = provided.files?.submitMaterials ?? provided.files;
        const requiredKinds = ['payment_screenshot', 'customer_qualification', 'sales_contract'] as const;
        const missingDocs = requiredKinds.filter((k) => {
          if (supplied && typeof supplied === 'object') {
            const v = (supplied as Record<string, unknown>)[k];
            return !(typeof v === 'string' && existsSync(v));
          }
          return true;
        });
        if (missingDocs.length) {
          addMissing(state, 'AUTHORIZED_SOURCE_MATERIAL_REQUIRED', '提交分支缺少必需附件文件: ' + missingDocs.join('、'), { detail: { missing: missingDocs } });
        }
      }
      break;
    }
    default:
      break;
  }

  // 其余 wechat-contact 槽位：标签名/备注词/前缀/客户标识等标量，或额外目标好友。
  for (const b of contract.dynamicBindings) {
    if (contract.slug === 'wxauto-add' || b.kind !== 'wechat-contact' || state.bindings[b.slot]) continue;
    resolveWechatContactSlot(b, request, state, primary, opts.mode, provider);
  }

  // 通用补充绑定：browser-profile / hotkey / time-window / email 等未在技能逻辑中覆盖的槽位
  for (const b of contract.dynamicBindings) {
    if (state.bindings[b.slot]) continue;
    if (b.kind === 'wechat-account' || b.kind === 'wechat-contact' || b.kind === 'wechat-group') continue;
    const resolved = resolveGenericBinding(b, request, state, opts.mode, ctx);
    if (resolved) state.bindings[b.slot] = resolved;
    else if (b.required) {
      state.bindings[b.slot] = { slot: b.slot, kind: b.kind, required: true, value: null, status: 'missing', source: { type: 'provided-input', detail: '未解析的绑定槽位' } };
      addMissing(state, 'BINDING_UNRESOLVED', '无法为槽位 ' + b.slot + '（' + b.kind + '）解析数据，选择规则: ' + b.selectionRule, { slot: b.slot });
    }
  }
  return { state };
}

function exportInputHeaderOk(header: string[]): boolean {
  const hasId = header.some((h) => /^(微信号|alias|wechatid)$/i.test(h));
  const hasStatus = header.some((h) => /好友状态|微信好友状态|备注名/.test(h));
  return hasId && hasStatus;
}

function previousMonth(nowIso?: string): string {
  const d = nowIso ? new Date(nowIso) : new Date();
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const year = m === 0 ? y - 1 : y;
  const month = m === 0 ? 12 : m;
  return String(year) + '-' + String(month).padStart(2, '0');
}

export function classifyAccountBindingRule(rule: string): 'account' | 'sales' | 'account-text' {
  const r = String(rule || '');
  if (/销售|姓名/.test(r)) return 'sales';
  if (/账号标识|账号\s*标识|标识$/.test(r)) return 'account-text';
  if (/测试微信号\/昵称|微信号\/昵称/.test(r)) return 'account-text';
  return 'account';
}
export function classifyContactBindingRule(rule: string): 'label' | 'remark' | 'prefix' | 'username' | 'scalar-id' | 'contact' {
  const r = String(rule || '');
  if (/标签/.test(r)) return 'label';
  if (/备注前缀/.test(r)) return 'prefix';
  if (/备注/.test(r)) return 'remark';
  if (/username/i.test(r)) return 'username';
  if (/非好友|合成客户标识|客户标识/.test(r)) return 'scalar-id';
  return 'contact';
}
export function extractFRuleRefs(rule: string): string[] {
  return [...new Set([...String(rule || '').matchAll(/\bF(\d{2})\b/g)].map((m) => 'F' + m[1]))];
}
export function contactMatchesFRef(c: WechatContact, token: string): boolean {
  const up = String(token).toUpperCase();
  const ref = String(c.inventoryRef || '').toUpperCase();
  const wid = String(c.wechatId || '').toUpperCase();
  return ref === up || ref.endsWith('_' + up) || ref.includes('_' + up + '_') || wid === up || wid.endsWith('_' + up);
}
export function contactIdentifier(c: WechatContact): string {
  return String(c.wechatId || c.wxid || c.nickname || c.inventoryRef || '').trim();
}
export function contactBindingValue(contacts: WechatContact[]): string | string[] {
  const values = contacts.map(contactIdentifier).filter(Boolean);
  return values.length === 1 ? values[0] : values;
}
export function resolveWechatContactSlot(
  b: DynamicBindingSlot, request: DataPrepRequest, state: WechatRuntimeState, primary: PreparedAccount, mode: 'offline' | 'live', provider: WechatDataSource,
): void {
  const fields = (request.provided?.fields || {}) as Record<string, unknown>;
  const overrides = fields.wechatContactValues && typeof fields.wechatContactValues === 'object' ? (fields.wechatContactValues as Record<string, unknown>) : {};
  const override = overrides[b.slot];
  if (typeof override === 'string' && override.trim()) {
    binding(state, b.slot, 'wechat-contact', b.required, override.trim(), { type: 'provided-input', detail: '调用方提供的槽位值' });
    return;
  }
  const contacts = (primary.contacts || []).filter((c) => !c.type || c.type === '好友');
  const rule = b.selectionRule || '';
  const kind = classifyContactBindingRule(rule);
  const frefs = extractFRuleRefs(rule);
  const fMatched = frefs.length ? contacts.filter((c) => frefs.some((tok) => contactMatchesFRef(c, tok))) : [];
  const firstContact = fMatched[0] || contacts[0];
  if (kind !== 'contact') {
    let value: string | undefined;
    if (kind === 'label') {
      const explicit = fields.labelName ?? fields.unifiedTag ?? fields.tagValue;
      if (typeof explicit === 'string' && explicit.trim()) value = explicit.trim();
      else value = [...fMatched, ...contacts].flatMap((c) => c.labels || []).map(String).find((s) => s.trim());
    } else if (kind === 'remark') {
      const explicit = fields.remarkFilter ?? fields.remarkWord ?? fields.excludeRemark ?? fields.remarkText;
      if (typeof explicit === 'string' && explicit.trim()) value = explicit.trim();
      else value = [...fMatched, ...contacts].map((c) => String(c.remark || '')).find((s) => s.trim());
    } else if (kind === 'prefix') {
      const explicit = fields.remarkPrefix ?? fields.remarkFilterPrefix;
      value = typeof explicit === 'string' && explicit.trim() ? explicit.trim() : 'QA_';
    } else if (kind === 'username') {
      value = firstContact ? contactIdentifier(firstContact) : typeof fields.username === 'string' ? fields.username : undefined;
    } else if (kind === 'scalar-id') {
      const explicit = fields.candidateWechat ?? fields.customerWxid ?? fields.scalarContactId;
      if (typeof explicit === 'string' && explicit.trim()) value = explicit.trim();
      else if (mode === 'offline') value = 'QA_OFFLINE_ADD_01';
    }
    if (value) {
      const source: DataSourceRef = kind === 'scalar-id' && mode === 'offline' && typeof override !== 'string'
        ? { type: 'provided-input', detail: '离线合成目标标识（非真实账号）', offlineOnly: true }
        : { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: primary.account.accountId, detail: '由微信快照/字段派生的筛选或文案值' };
      binding(state, b.slot, 'wechat-contact', b.required, value, source, {
        selection: { rule, matched: 1, candidates: contacts.length, selectedBy: 'derived-' + kind },
        baseline: firstContact ? { inventoryRef: firstContact.inventoryRef, wechatId: firstContact.wechatId, remark: firstContact.remark, labels: firstContact.labels } : undefined,
      });
    } else if (b.required) {
      binding(state, b.slot, 'wechat-contact', true, null, { type: 'provided-input', detail: '缺少槽位值' }, { status: 'missing' });
      addMissing(state, kind === 'label' ? 'LABEL_REQUIRED' : kind === 'remark' ? 'REMARK_VALUE_REQUIRED' : 'BINDING_UNRESOLVED', '无法为槽位 ' + b.slot + ' 解析 ' + kind + ' 值: ' + rule, { slot: b.slot });
    }
    return;
  }
  if (!contacts.length) {
    if (b.required) binding(state, b.slot, 'wechat-contact', true, null, { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', detail: '好友快照不可用' }, { status: 'missing' });
    return;
  }
  if (fMatched.length) {
    binding(state, b.slot, 'wechat-contact', b.required, contactBindingValue(fMatched), { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: primary.account.accountId, detail: '按规则中的成员标识匹配的测试好友' }, {
      selection: { rule, matched: fMatched.length, candidates: contacts.length, selectedBy: 'rule-explicit-ref' },
      baseline: fMatched.map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, nickname: c.nickname, remark: c.remark, labels: c.labels })),
    });
    return;
  }
  const selector = parseSelectionRule(rule || 'type=好友;allowAny');
  const res = applyContactSelector(contacts, selector, { approvedRefs: request.provided?.approvedRefs, accountId: primary.account.accountId, defaultCount: 1, slot: b.slot });
  state.missing.push(...res.missing);
  binding(state, b.slot, 'wechat-contact', b.required, res.selected.length ? contactBindingValue(res.selected) : null, { type: provider.kind === 'mcp' ? 'mcp' : 'provided-input', accountId: primary.account.accountId, detail: '按规则筛选的测试好友' }, {
    status: res.selected.length ? 'resolved' : 'missing', selection: res.meta, baseline: res.selected.map((c) => ({ inventoryRef: c.inventoryRef, wechatId: c.wechatId, nickname: c.nickname, remark: c.remark, labels: c.labels })),
  });
}

function guessSharedWorkbookRel(rule: string, ctx: MaterialContext | undefined, contract: DataPrepRequest['contract']): string | undefined {
  const r = String(rule || '');
  const nameMatch = r.match(/([A-Za-z0-9_.-]+\.(?:xlsx|csv|txt))/i);
  if (nameMatch) {
    const base = nameMatch[1].toLowerCase();
    const hit = ctx?.catalog?.assets.find((e) => e.path.toLowerCase().endsWith(base));
    if (hit) return hit.path;
    for (const ref of contract.assetRefs || []) if (ref.path.toLowerCase().endsWith(base)) return ref.path;
  }
  const rules: Array<[RegExp, string]> = [
    [/tags-no-id|缺微信号列/, 'wechat/negative/tags-no-id.xlsx'],
    [/tags-override/, 'wechat/tables/tags.xlsx'],
    [/标签/, 'wechat/tables/tags.xlsx'],
    [/invite-split|41\s*名/, 'wechat/tables/invite.xlsx'],
    [/invite-duplicate|跨片重复/, 'wechat/tables/invite.xlsx'],
    [/邀请|群名|拉新|拉群/, 'wechat/tables/invite.xlsx'],
    [/add-duplicate/, 'wechat/negative/add-duplicate.xlsx'],
    [/add-notexist|不存在/, 'wechat/negative/add-notexist.xlsx'],
    [/添加|前缀/, 'wechat/tables/add.xlsx'],
    [/moments-sources/, 'wechat/tables/moments.xlsx'],
    [/朋友圈/, 'wechat/tables/moments.xlsx'],
    [/message-full/, 'wechat/tables/message.xlsx'],
    [/消息/, 'wechat/tables/message.xlsx'],
    [/remark-conflict|冲突|混填|无内容反例/, 'wechat/negative/remark-conflict.xlsx'],
    [/remark-mixed/, 'wechat/negative/remark-mixed.xlsx'],
    [/header-only|仅表头|无数据行/, 'wechat/export/header-only.xlsx'],
    [/missing-status|缺好友状态/, 'wechat/export/missing-status.xlsx'],
    [/active-second|活动页为第二页/, 'wechat/export/active-second.xlsx'],
    [/备注名/, 'wechat/export/remark-name-input.xlsx'],
    [/异常名单/, 'wechat/export/remark-input.xlsx'],
    [/wechat-export|导出工作簿|受控只读导出/, 'wechat/export/mixed.xlsx'],
    [/普通名单|受控备注|备注工作簿/, 'wechat/tables/remark.xlsx'],
    [/authors-duplicate|重复作者/, 'douyin/negative/authors-duplicate.xlsx'],
    [/作者/, 'douyin/tables/authors-normal.xlsx'],
    [/重复.*(作品|多格式)|作品.*重复/, 'douyin/negative/works-duplicate.xlsx'],
    [/作品|视频链接|笔记链接/, 'douyin/tables/works-normal.xlsx'],
    [/CSV|csv/, 'douyin/tables/links.csv'],
    [/边界导入表|边界表格|链接表|导入表|导入表格|链接导入/, 'douyin/tables/links.xlsx'],
  ];
  for (const [re, rel] of rules) {
    if (!re.test(r)) continue;
    if (ctx?.catalog?.assets.some((e) => e.path === rel)) return rel;
  }
  return undefined;
}
function resolveSharedWorkbookSlot(rule: string, contract: DataPrepRequest['contract'], ctx: MaterialContext | undefined, state: WechatRuntimeState, slot: string): { abs: string; source: DataSourceRef } | undefined {
  if (!ctx) return undefined;
  // 契约直接声明的导入/边界表格文件优先
  const fixtureRefs = (contract.assetRefs || []).filter((r) => /\.(xlsx|csv|txt)$/i.test(r.path) && ['import-workbook', 'export-fixture', 'edge-cases', 'offline-prototype'].includes(r.usage));
  for (const ref of fixtureRefs) {
    const base = ref.path.split('/').pop()!.toLowerCase();
    if (rule.toLowerCase().includes(base)) {
      const resolved = resolveAssetRef(ref, ctx);
      if (resolved.ok) { state.files.push(resolved.asset.file); state.sources.push(resolved.asset.file.source); return { abs: resolved.asset.absPath, source: resolved.asset.file.source }; }
    }
  }
  const rel = guessSharedWorkbookRel(rule, ctx, contract);
  if (rel) {
    const resolved = resolveAssetRef({ repo: 'wanxiang-qa-assets', path: rel, usage: 'offline-prototype' }, ctx);
    if (resolved.ok) { state.files.push(resolved.asset.file); state.sources.push(resolved.asset.file.source); return { abs: resolved.asset.absPath, source: resolved.asset.file.source }; }
  }
  // 仅有一个契约夹具文件且规则明确指向表格/导入时采用
  if (fixtureRefs.length === 1 && /导入|表格|工作簿|反例|边界/.test(rule)) {
    const resolved = resolveAssetRef(fixtureRefs[0], ctx);
    if (resolved.ok) { state.files.push(resolved.asset.file); state.sources.push(resolved.asset.file.source); return { abs: resolved.asset.absPath, source: resolved.asset.file.source }; }
  }
  return undefined;
}
function resolveSharedMediaSlot(rule: string, ctx: MaterialContext | undefined, state: WechatRuntimeState, slot: string): { value: string | string[]; source: DataSourceRef } | undefined {
  if (!ctx) return undefined;
  let images: Array<{ name: string; relPath: string; abs: string }> = [];
  const catalogImgs = (ctx.catalog?.assets || [])
    .filter((e) => e.path.startsWith('media/images/') && e.path.toLowerCase().endsWith('.png'))
    .sort((a, b) => a.path.localeCompare(b.path));
  if (catalogImgs.length) {
    images = catalogImgs.map((e) => ({
      name: e.path.split('/').pop() || e.path,
      relPath: e.path,
      abs: resolve(ctx.roots.assetsRoot, e.path),
    }));
  } else {
    const sharedDir = resolve(ctx.roots.assetsRoot, 'media/images');
    if (existsSync(sharedDir)) {
      images = readdirSync(sharedDir)
        .filter((f) => f.toLowerCase().endsWith('.png'))
        .sort()
        .map((f) => ({ name: f, relPath: 'media/images/' + f, abs: resolve(sharedDir, f) }));
    }
  }
  if (!images.length) {
    const manifestPath = resolve(ctx.roots.sharedMediaRoot, 'manifest.json');
    if (!existsSync(manifestPath)) return undefined;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
      images = (manifest.images || [])
        .map((img: { name?: string; relPath?: string }) => ({
          name: String(img.name || ''),
          relPath: 'data/e2e-assets/' + String(img.relPath || ''),
          abs: resolve(ctx.roots.sharedMediaRoot, String(img.relPath || '')),
        }))
        .filter((x: { abs: string; relPath: string }) => x.relPath !== 'data/e2e-assets/');
    } catch { return undefined; }
  }
  const valid: typeof images = [];
  for (const img of images) {
    const v = validateFile(img.abs, { kind: 'image' });
    if (!v.ok) { state.warnings.push('共享图片不可用已跳过: ' + img.relPath); continue; }
    valid.push(img);
  }
  if (!valid.length) return undefined;
  let chosen: typeof valid = [];
  const isCollection = /九宫格|集合|多图|全部图片/.test(rule);
  if (isCollection) chosen = valid;
  else {
    const num = rule.match(/图片\s*0?(\d+)/) || rule.match(/qa-img-0?(\d+)/i);
    const order = rule.match(/顺序第\s*(\d+)\s*张/);
    let idx = num ? Number(num[1]) - 1 : order ? Number(order[1]) - 1 : 0;
    if (!Number.isInteger(idx) || idx < 0 || idx >= valid.length) idx = 0;
    chosen = [valid[idx]];
  }
  for (const img of chosen) {
    const v = validateFile(img.abs, { kind: 'image' });
    const rel = img.relPath;
    state.files.push({ id: 'media:' + rel, kind: 'image', path: img.abs, relativePath: rel, scope: 'shared-asset', format: v.format, size: v.size, sha256: v.sha256, usage: 'media-file', source: { type: 'shared-asset', path: rel, sha256: v.sha256, detail: '共享图片素材' }, verified: true });
    state.sources.push({ type: 'shared-asset', path: rel, sha256: v.sha256, detail: '共享图片素材' });
  }
  const first = chosen[0];
  const source: DataSourceRef = { type: 'shared-asset', path: first.relPath, detail: '共享图片素材' };
  const value = isCollection || chosen.length > 1 ? chosen.map((c) => c.abs) : chosen[0].abs;
  return { value, source };
}
export function resolveGenericBinding(
  b: { slot: string; kind: string; required: boolean; selectionRule: string },
  request: DataPrepRequest,
  state: WechatRuntimeState,
  mode: 'offline' | 'live',
  ctx?: MaterialContext,
): BindingValue | undefined {
  const fields = (request.provided?.fields || {}) as Record<string, unknown>;
  const target = request.target;
  const rule = b.selectionRule || '';
  const ok = (value: unknown, source: DataSourceRef) => ({ slot: b.slot, kind: b.kind, required: b.required, value, status: 'resolved' as const, source });
  switch (b.kind) {
    case 'browser-profile': {
      const v = target.browserProfiles?.[b.slot] || target.browserProfiles?.browser || target.browserProfiles?.default;
      return v ? ok(v, { type: 'device-config', detail: '目标设备浏览器档案' }) : undefined;
    }
    case 'wechat-install-dir': {
      const v = target.wechatInstallDir || (typeof fields.wechatInstallDir === 'string' ? fields.wechatInstallDir : '');
      return v ? ok(v, { type: 'device-config', detail: '目标设备微信安装目录' }) : undefined;
    }
    case 'output-dir': {
      const v = target.outputDir || (typeof fields.outputDir === 'string' ? fields.outputDir : '');
      return v ? ok(v, { type: 'device-config', detail: '目标机产物目录' }) : undefined;
    }
    case 'draft-dir': {
      const v = target.draftDir || (typeof fields.draftDir === 'string' ? fields.draftDir : '');
      return v ? ok(v, { type: 'device-config', detail: '目标机草稿目录' }) : undefined;
    }
    case 'hotkey': {
      const v = (typeof fields.hotkey === 'string' && fields.hotkey) || request.target.wechatHotkeys?.[request.contract.scenarioId] || Object.values(request.target.wechatHotkeys || {})[0] || '';
      return v ? ok(v, { type: 'device-config', detail: '唤醒快捷键' }) : undefined;
    }
    case 'email-address': {
      const v = request.provided?.email || target.emailRecipient || (typeof fields.email === 'string' ? fields.email : '');
      if (v) return ok(v, { type: 'provided-input', detail: '测试收件邮箱' });
      if (mode === 'offline') return ok('qa@example.invalid', { type: 'shared-asset', detail: '离线合成收件地址', offlineOnly: true });
      return undefined;
    }
    case 'knowledge-base': {
      const v = typeof fields.knowledgeBaseName === 'string' ? fields.knowledgeBaseName : typeof fields.knowledgeBaseId === 'string' ? fields.knowledgeBaseId : '';
      if (v) return ok(v, { type: 'provided-input', detail: '调用方提供的知识库' });
      if (mode === 'offline') { state.warnings.push('离线模式使用合成知识库名称 QA_OFFLINE_KB，仅用于预览占位'); return ok('QA_OFFLINE_KB', { type: 'provided-input', detail: '离线合成知识库名称', offlineOnly: true }); }
      return undefined;
    }
    case 'time-window': {
      // 值守起点使用本轮时间，不能回退到月份或历史日期。
      if (b.slot === '{$time.watchSinceEpoch}') {
        const epoch = fields.timeWindow ?? Math.floor(Date.parse(request.runtime?.now ?? new Date().toISOString()) / 1000);
        if (!Number.isSafeInteger(epoch) || Number(epoch) <= 0) return undefined;
        return ok(epoch, { type: 'provided-input', detail: '本轮值守起点（秒）' });
      }
      let v: unknown;
      if (/YYYY-MM|月份/.test(rule)) v = fields.calendarMonth ?? fields.publishMonth;
      else if (/起始日/.test(rule)) v = Array.isArray(fields.dateRange) ? (fields.dateRange as unknown[])[0] : fields.startDate;
      else if (/结束日/.test(rule)) v = Array.isArray(fields.dateRange) ? (fields.dateRange as unknown[])[1] : fields.endDate;
      else if (/起点|since/i.test(rule)) v = fields.since ?? fields.startTime;
      else if (/截止|until/i.test(rule)) v = fields.until ?? fields.endTime;
      else if (/基准|cutoff|中间/.test(rule)) v = fields.cutoffPoint ?? fields.since ?? fields.timeWindow;
      else v = fields.timeWindow ?? fields.calendarMonth ?? fields.dateRange ?? (fields.since ? { since: fields.since, until: fields.until ?? null } : undefined);
      return v !== undefined ? ok(v, { type: 'provided-input', detail: '时间窗口' }) : undefined;
    }
    case 'workbook-file': {
      const wbMap = fields.workbookFiles && typeof fields.workbookFiles === 'object' ? (fields.workbookFiles as Record<string, unknown>) : {};
      const providedPath = wbMap[b.slot] ?? fields.workbookFile ?? request.provided?.files?.workbook;
      if (typeof providedPath === 'string' && providedPath) {
        const ext = providedPath.toLowerCase();
        const okFile = ext.endsWith('.xlsx') ? validateFile(providedPath, { kind: 'xlsx' }) : validateFile(providedPath);
        if (!okFile.ok) { addMissing(state, 'WORKBOOK_FILE_INVALID', '提供的工作簿不可用: ' + okFile.issues.map((i) => i.code).join(','), { slot: b.slot }); return undefined; }
        return ok(resolve(providedPath), { type: 'provided-input', path: resolve(providedPath), sha256: okFile.sha256, detail: '调用方提供工作簿' });
      }
      const imp = state.data.importFile as { files?: string[] } | undefined;
      if (imp?.files?.length && /导入|表格|链接/.test(rule)) return ok(imp.files[0], { type: 'generated', path: imp.files[0], detail: '本模块生成的链接导入表' });
      if (mode === 'offline') {
        const shared = resolveSharedWorkbookSlot(rule, request.contract, ctx, state, b.slot);
        if (shared) return ok(shared.abs, shared.source);
      }
      return undefined;
    }
    case 'media-file': {
      const mediaMap = fields.mediaFiles && typeof fields.mediaFiles === 'object' ? (fields.mediaFiles as Record<string, unknown>) : {};
      const raw = mediaMap[b.slot] ?? fields.mediaFile ?? request.provided?.files?.media;
      const list = Array.isArray(raw) ? raw.map(String).filter(Boolean) : typeof raw === 'string' && raw ? [raw] : [];
      if (list.length) {
        const validated: string[] = [];
        for (const item of list) {
          const okFile = validateFile(item, { kind: /mp4|mov/i.test(item) ? 'video' : 'image' });
          if (!okFile.ok) { addMissing(state, 'MEDIA_FILE_INVALID', '提供的媒体文件不可用: ' + okFile.issues.map((i) => i.code).join(','), { slot: b.slot }); continue; }
          validated.push(resolve(item));
        }
        if (!validated.length) return undefined;
        const value = Array.isArray(raw) || validated.length > 1 ? validated : validated[0];
        return ok(value, { type: 'provided-input', path: validated[0], detail: '调用方提供媒体文件' });
      }
      if (mode === 'offline') {
        const m = resolveSharedMediaSlot(rule, ctx, state, b.slot);
        if (m) return ok(m.value, m.source);
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function finalizeOverlap(
  out: OutputContext,
  prepared: PreparedAccount[],
  provider: WechatDataSource,
  fields: Record<string, unknown>,
): WechatRuntimeState {
  const state = out.state;
  const contract = out.request.contract;
  const accounts = prepared.map((p) => p.account);
  const accountSlot = contract.dynamicBindings.find((b) => b.kind === 'wechat-account');
  if (!prepared.length) return state;
  const perAccount: Array<{ account: WechatAccount; refs: Set<string>; friends: WechatContact[] }> = [];
  for (const p of prepared) {
    const contacts = p.contacts || [];
    const friends = contacts.filter((c) => !c.type || c.type === '好友');
    const refs = new Set<string>();
    for (const c of friends) {
      const ref = String(c.inventoryRef ?? '').trim();
      if (!ref) {
        addMissing(state, 'CONTACT_IDENTITY_MISSING', '好友缺少稳定标识 inventoryRef，无法进行多账号去重比对（账号 ' + p.account.accountId + '）', { detail: { accountId: p.account.accountId } });
        continue;
      }
      if (refs.has(ref)) {
        addMissing(state, 'CONTACT_IDENTITY_DUPLICATE', '同一账号内 inventoryRef 重复，无法可靠比对: ' + ref, { detail: { accountId: p.account.accountId, ref } });
        continue;
      }
      refs.add(ref);
    }
    perAccount.push({ account: p.account, refs, friends });
  }
  if (!perAccount.length) return state;
  const counts = new Map<string, string[]>();
  for (const pa of perAccount) {
    for (const ref of pa.refs) {
      const arr = counts.get(ref) || [];
      arr.push(pa.account.accountId);
      counts.set(ref, arr);
    }
  }
  const union = counts.size;
  const sharedRefs = [...counts.entries()].filter(([, accs]) => accs.length >= 2).map(([ref]) => ref).sort();
  const intersectionRefs = [...counts.entries()].filter(([, accs]) => accs.length === perAccount.length).map(([ref]) => ref).sort();
  const exclusiveByAccount: Record<string, string[]> = {};
  for (const pa of perAccount) {
    exclusiveByAccount[pa.account.accountId] = [...pa.refs].filter((ref) => (counts.get(ref) || []).length === 1).sort();
  }
  const ruleText = contract.dynamicBindings.filter((b) => b.kind === 'wechat-account').map((b) => b.selectionRule).join(' ') + ' ' + (contract.blockingConditions || []).join(' ');
  let minShared = 0;
  const sharedMatch = ruleText.match(/(?:共同好友|交集|sharedFriends|intersection)\s*(?:>=|=|至少)?\s*(\d+)/i);
  if (sharedMatch) minShared = Number(sharedMatch[1]);
  else if (/共同好友|交集/.test(ruleText) && !/空交集|无交集|零交集/.test(ruleText)) minShared = 1;
  if (/空交集|无交集|零交集/.test(ruleText)) minShared = 0;
  if (sharedRefs.length < minShared) {
    addMissing(state, 'OVERLAP_INSUFFICIENT', '多账号共同好友不足：需要至少 ' + minShared + ' 个，实际 ' + sharedRefs.length + ' 个', { detail: { required: minShared, shared: sharedRefs.length, union } });
  }
  const sampleCount = typeof fields.sampleCount === 'number' && fields.sampleCount > 0 ? fields.sampleCount : 2;
  state.data.overlap = {
    accounts: perAccount.map((pa) => ({ accountId: pa.account.accountId, wechatId: pa.account.wechatId || '', nickname: pa.account.nickname || '', friendCount: pa.refs.size })),
    union,
    shared: sharedRefs.length,
    intersection: intersectionRefs.length,
    samples: {
      shared: sharedRefs.slice(0, sampleCount).map((ref) => ({ inventoryRef: ref, accounts: counts.get(ref) || [] })),
      intersection: intersectionRefs.slice(0, sampleCount),
      exclusive: Object.fromEntries(Object.entries(exclusiveByAccount).map(([acc, refs]) => [acc, refs.slice(0, sampleCount)])),
    },
    sharedRefs,
    intersectionRefs,
    exclusiveByAccount,
  };
  if (accountSlot && !state.bindings[accountSlot.slot]) {
    binding(state, accountSlot.slot, 'wechat-account', accountSlot.required, accounts, {
      type: provider.kind === 'mcp' ? 'mcp' : 'provided-input',
      accountId: accounts.map((a) => a.accountId).join(','),
      detail: '当前登录微信账号（多账号去重）',
    });
  }
  return state;
}
