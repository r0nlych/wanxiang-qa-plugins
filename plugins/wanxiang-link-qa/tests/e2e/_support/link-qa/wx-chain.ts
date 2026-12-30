// 微信 5 条主链路串行编排骨架（仅改插件，不改 MCP）。
// 固定的是：链路顺序、安全上限（单次<=10）、串行执行、改后回读与还原；
// 动态读取的是：实时表单字段/模板表头、在线微信账号、好友与群聊、未使用的测试号池。
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  disabledSkillReason,
  dispatch,
  forms,
  inspectWechat,
  replacePathsDeep,
  runTaskCommand,
  type Runtime,
} from './dispatch.ts';
import { fillParamsFromPool, parseLiveForm, type AutoFillOverrides } from './live-engine.ts';
import { targetHost } from './mcp.ts';
import {
  buildRowsForTemplate,
  composeMoments,
  loadPool,
  readTemplateHeaders,
  readValidArtifacts,
  recordArtifact,
  stageFileForDevice,
  writeTempWorkbook,
  type TargetEntry,
} from './pool.ts';
import type { Profile, Report } from './report.ts';
import { profileFor, runtimeProfiles, type Plan } from './route.ts';

export type ChainName = 'customer' | 'activate' | 'service' | 'moments' | 'multi';
export const CHAIN_NAMES: readonly ChainName[] = ['customer', 'activate', 'service', 'moments', 'multi'];
export const MAX_ADD_PER_RUN = 10;
export const MAX_MUTATE_PER_RUN = 10;

const CHAIN_SKILL_IDS = {
  add: 'com.wanfan.wxauto-add',
  remark: 'com.wanfan.wx-batch-remark-edit',
  tag: 'com.wanfan.wx-batch-contact-tags',
  invite: 'com.wanfan.wx-invite-to-group',
  msgSender: 'com.wanfan.wechat-msg-sender',
  kefu: 'com.wanfan.wx-kefu',
  intent: 'com.wanfan.wx-customer-intent',
  dingtalkSubmit: 'com.wanfan.wxsubmit',
  momentsBatch: 'com.wanfan.wx-batch-timeline',
  momentsFollow: 'com.wanfan.wx-follow-timeline',
  momentsActivate: 'com.wanfan.wx-activate',
  momentsClean: 'com.wanfan.wx-delete-moments',
  multiLaunch: 'com.wanfan.wechat-multi-launch',
  contactsExport: 'com.wanfan.wechat-contacts-export',
  overlapDetect: 'com.wanfan.wx-overlap-detect',
} as const;

const FALLBACK_HEADERS = {
  add: ['微信号/或手机号', '备注', '备注前缀'],
  remark: ['微信号', '备注'],
  tag: ['微信号', '昵称', '标签'],
  invite: ['微信号', '群名', '好友微信号'],
  msgSender: ['昵称', '微信号', '备注', '消息1'],
} as const;

export type ContactRow = {
  id: string;
  wechatId?: string;
  nickname?: string;
  remark?: string;
  labels: string[];
  raw?: Record<string, unknown>;
};

export type GroupRow = {
  name: string;
  raw?: Record<string, unknown>;
};

export type ChainStepStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'RECORDED' | 'UNVERIFIED' | 'SKIPPED';

export type ChainStepResult = {
  chain: ChainName;
  step: string;
  skill?: string;
  skillId?: string;
  status: ChainStepStatus;
  taskUid?: string;
  brief: string;
  issues?: string[];
};

export type ChainOptions = {
  device: 'local' | 'test-pc';
  environment: string;
  chain: ChainName | 'all';
  mode: 'check' | 'run';
  accountArg?: string;
  explicitTargets?: string[];
  explicitGroup?: string;
  explicitTag?: string;
  targetCount: number;
  addCount: number;
  skipSteps: Set<string>;
  restoreRemark: boolean;
  wait: boolean;
  verifyReport?: string;
};

export type ChainVerifyContext = {
  beforeContacts?: ContactRow[];
  expectedRemarks?: Record<string, string>;
  restoreExpected?: Record<string, string>;
  expectedLabels?: Record<string, string[]>;
  tagLabel?: string;
  groupName?: string;
  addIds?: string[];
};

export type ChainDeps = {
  inspectWechat?: typeof inspectWechat;
  forms?: typeof forms;
  dispatch?: typeof dispatch;
  loadPool?: typeof loadPool;
  readTemplateHeaders?: typeof readTemplateHeaders;
  writeTempWorkbook?: typeof writeTempWorkbook;
  stageFileForDevice?: typeof stageFileForDevice;
  targetHost?: typeof targetHost;
  runTaskCommand?: typeof import('./dispatch.ts').runTaskCommand;
  readPoolRows?: (poolPath: string) => TargetEntry[];
  now?: () => Date;
};

export type ChainContext = {
  root: string;
  runId: string;
  host: string;
  options: ChainOptions;
  account: string;
  accountId: string;
  loggedInAccounts: string[];
  selfIds: Set<string>;
  registry: Record<string, Profile>;
  steps: ChainStepResult[];
  verifyContext: ChainVerifyContext;
  getContacts: (refresh?: boolean) => Promise<ContactRow[]>;
  getChatrooms: (refresh?: boolean) => Promise<GroupRow[]>;
  runSkill: (input: {
    chain: ChainName;
    step: string;
    skillId: string;
    fileHeadersFallback?: readonly string[];
    buildRows?: (headers: string[]) => unknown[][];
    filename?: string;
    overrides?: AutoFillOverrides;
    paramPatch?: (fields: ReturnType<typeof parseLiveForm>, params: Record<string, any>) => void;
    skipIfUnchanged?: boolean;
  }) => Promise<{
    step: ChainStepResult;
    taskUid?: string;
    terminal?: string;
    tables?: Record<string, unknown[]>;
    params?: Record<string, any>;
    version?: string;
  }>;
  deps: Required<Pick<ChainDeps, 'inspectWechat' | 'forms' | 'dispatch' | 'loadPool' | 'readTemplateHeaders' | 'writeTempWorkbook' | 'stageFileForDevice' | 'targetHost' | 'now'>> & {
    readPoolRows?: ChainDeps['readPoolRows'];
  };
};

type ChainHandler = (ctx: ChainContext) => Promise<void>;

const SAFE_TEST_RE = /测试|test|qa|体验|demo/i;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const READ_TARGETS_PY = `import json, sys, openpyxl
path = sys.argv[1]
wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
ws = wb.active
out = []
for i, row in enumerate(ws.iter_rows(values_only=True)):
    if i == 0:
        continue
    val = "" if not row or row[0] is None else str(row[0]).strip()
    if not val:
        continue
    remark = "" if len(row) < 2 or row[1] is None else str(row[1]).strip()
    prefix = "" if len(row) < 3 or row[2] is None else str(row[2]).strip()
    out.append({"id": val, "remark": remark, "prefix": prefix})
wb.close()
print(json.dumps(out, ensure_ascii=False))`;

function defaultReadPoolRows(poolPath: string): TargetEntry[] {
  if (!existsSync(poolPath)) return [];
  const res = spawnSync('python', ['-c', READ_TARGETS_PY, poolPath], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (res.error || res.status !== 0 || !res.stdout?.trim()) return [];
  const parsed = JSON.parse(res.stdout.trim().split(/\r?\n/).pop()!);
  return Array.isArray(parsed) ? parsed : [];
}

export function addPoolPaths(root: string) {
  const dir = resolve(root, 'data/private/link-qa/wxauto-add');
  return { dir, pool: resolve(dir, 'targets.xlsx'), used: resolve(dir, 'used') };
}

export function readUnusedAddTargets(
  root: string,
  count: number,
  opts?: { readRows?: (poolPath: string) => TargetEntry[]; shuffle?: boolean; poolPath?: string; usedDir?: string },
): { picked: TargetEntry[]; available: number; total: number; skippedUsed: number; reason?: string } {
  const paths = addPoolPaths(root);
  const poolPath = opts?.poolPath ?? paths.pool;
  const usedDir = opts?.usedDir ?? paths.used;
  const reader = opts?.readRows ?? defaultReadPoolRows;
  const raw = reader(poolPath);
  if (!raw.length) {
    return { picked: [], available: 0, total: 0, skippedUsed: 0, reason: '加好友目标池为空或不存在' };
  }
  const seen = new Set<string>();
  const unique: TargetEntry[] = [];
  let skippedUsed = 0;
  for (const row of raw) {
    const id = String(row?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (existsSync(resolve(usedDir, `${sha256(id)}.json`))) {
      skippedUsed++;
      continue;
    }
    unique.push({ id, remark: row.remark ?? '', prefix: row.prefix ?? '' });
  }
  const take = Math.min(MAX_ADD_PER_RUN, Math.max(1, Math.floor(count || MAX_ADD_PER_RUN)));
  const candidates = [...unique];
  if (opts?.shuffle !== false) {
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
  }
  return {
    picked: candidates.slice(0, take),
    available: unique.length,
    total: seen.size,
    skippedUsed,
    ...(unique.length ? {} : { reason: '目标池里所有号码都已使用过' }),
  };
}

export function markAddTargetsUsed(
  root: string,
  ids: string[],
  operationId: string,
  opts?: { usedDir?: string; now?: Date },
): number {
  const usedDir = opts?.usedDir ?? addPoolPaths(root).used;
  mkdirSync(usedDir, { recursive: true });
  const at = (opts?.now ?? new Date()).toISOString();
  let written = 0;
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id) continue;
    const file = resolve(usedDir, `${sha256(id)}.json`);
    if (existsSync(file)) continue;
    writeFileSync(file, JSON.stringify({ operation: operationId, at }), 'utf8');
    written++;
  }
  return written;
}

export function normalizeContact(raw: Record<string, any>): ContactRow | null {
  const id = String(raw?.wechatId ?? raw?.alias ?? raw?.accountId ?? raw?.wxid ?? '').trim();
  if (!id) return null;
  const labels = Array.isArray(raw?.labels)
    ? [...new Set(raw.labels.map((x: unknown) => String(x ?? '').trim()).filter(Boolean))].sort()
    : [];
  return {
    id,
    wechatId: typeof raw?.wechatId === 'string' && raw.wechatId.trim() ? raw.wechatId.trim() : undefined,
    nickname: typeof raw?.nickname === 'string' ? raw.nickname.trim() : undefined,
    remark: typeof raw?.remark === 'string' ? raw.remark.trim() : undefined,
    labels,
    raw,
  };
}

export function patchRemarkParams(
  fields: ReturnType<typeof parseLiveForm>,
  params: Record<string, any>,
  targets: TargetEntry[],
): void {
  const allEmpty = targets.length > 0 && targets.every((t) => !String(t.remark ?? '').trim());
  const modeField = fields.find((f) => /mode|模式|方式/i.test(`${f.key} ${f.label}`));
  if (modeField?.options?.length) {
    const desired = allEmpty ? 'clear' : 'overwrite';
    if (modeField.options.some((o) => String(o.value) === desired)) {
      params[modeField.key] = desired;
    } else if (modeField.options.some((o) => String(o.value) === 'overwrite')) {
      params[modeField.key] = 'overwrite';
    }
  }
  // 表格驱动备注时清空统一备注文本，避免默认测试文案覆盖表格里的空值或逐行值。
  const textField = fields.find(
    (f) => f.type.toLowerCase() === 'text' && /(text|统一备注|备注内容)/i.test(`${f.key} ${f.label}`),
  );
  if (textField) params[textField.key] = '';
}

export function pickSafeTestFriends(
  contacts: ContactRow[],
  selfIds: Set<string>,
  opts?: {
    explicitTargets?: string[];
    poolTargetIds?: string[];
    maxCount?: number;
    allowAll?: boolean;
    reserveControl?: boolean;
  },
): { picked: ContactRow[]; missing: string[]; reason?: string } {
  const maxCount = Math.min(MAX_MUTATE_PER_RUN, Math.max(1, opts?.maxCount ?? MAX_MUTATE_PER_RUN));
  const usable = contacts.filter((c) => c.id && !selfIds.has(c.id));
  if (opts?.explicitTargets?.length) {
    const wanted = [...new Set(opts.explicitTargets.map((s) => s.trim()).filter(Boolean))];
    const picked: ContactRow[] = [];
    const missing: string[] = [];
    for (const id of wanted) {
      const hit = usable.find((c) => c.id === id || c.wechatId === id || c.remark === id);
      if (hit) {
        if (!picked.some((p) => p.id === hit.id)) picked.push(hit);
      } else {
        missing.push(id);
      }
    }
    return {
      picked: picked.slice(0, maxCount),
      missing,
      ...(picked.length ? {} : { reason: `指定好友不在当前账号通讯录中：${missing.join('、')}` }),
    };
  }
  const poolSet = new Set((opts?.poolTargetIds ?? []).map((s) => s.trim()).filter(Boolean));
  const safe = opts?.allowAll
    ? usable
    : usable.filter(
        (c) => poolSet.has(c.id) || SAFE_TEST_RE.test(`${c.remark ?? ''} ${c.nickname ?? ''}`),
      );
  if (!safe.length) {
    return { picked: [], missing: [], reason: '通讯录里未识别出测试好友，请用 --targets 指定' };
  }
  // 优先选池中号和备注唯一的好友，减少微信侧按备注定位会话时的串号风险。
  const remarkCounts = new Map<string, number>();
  for (const c of contacts) {
    const r = (c.remark ?? '').trim();
    if (r) remarkCounts.set(r, (remarkCounts.get(r) ?? 0) + 1);
  }
  const ordered = [...safe].sort((a, b) => {
    const pa = poolSet.has(a.id) ? 0 : 1;
    const pb = poolSet.has(b.id) ? 0 : 1;
    const ua = a.remark && (remarkCounts.get(a.remark) ?? 0) === 1 ? 0 : 1;
    const ub = b.remark && (remarkCounts.get(b.remark) ?? 0) === 1 ? 0 : 1;
    return pa - pb || ua - ub || a.id.localeCompare(b.id);
  });
  // 测试机默认全开放选人时，好友数 > 2 则至少留 1 人不选，用作未改动对照。
  const limit = opts?.allowAll && opts?.reserveControl !== false && usable.length > 2
    ? Math.min(maxCount, usable.length - 1)
    : maxCount;
  return { picked: ordered.slice(0, limit), missing: [] };
}

export function pickSafeTestGroup(
  groups: GroupRow[],
  opts?: { explicitGroup?: string; poolGroups?: string[] },
): { group?: string; reason?: string } {
  if (opts?.explicitGroup?.trim()) {
    const target = opts.explicitGroup.trim();
    const hit = groups.find((g) => g.name === target);
    return hit
      ? { group: hit.name }
      : { reason: `指定群「${target}」不在当前账号群聊列表中` };
  }
  const poolSet = new Set((opts?.poolGroups ?? []).map((s) => s.trim()).filter(Boolean));
  const hit =
    groups.find((g) => poolSet.has(g.name)) ??
    groups.find((g) => SAFE_TEST_RE.test(g.name));
  return hit
    ? { group: hit.name }
    : { reason: '群聊列表里未找到测试群，请用 --group 指定' };
}

export function buildRemarkRestoreRows(
  contacts: ContactRow[],
  editedIds: string[],
): Array<{ id: string; originalRemark: string }> {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return editedIds
    .map((id) => ({ id, originalRemark: byId.get(id)?.remark ?? '' }))
    .filter((r) => byId.has(r.id));
}

export function verifyContactsMutation(
  before: ContactRow[],
  after: ContactRow[],
  expected: Record<string, string | string[]>,
  field: 'remark' | 'labels',
): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  const beforeMap = new Map(before.map((c) => [c.id, c]));
  const afterMap = new Map(after.map((c) => [c.id, c]));

  for (const [id, exp] of Object.entries(expected)) {
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    if (!a) {
      issues.push(`回读找不到目标好友 ${id}`);
      continue;
    }
    if (field === 'remark') {
      if ((a.remark ?? '') !== String(exp)) {
        issues.push(`${id} 备注不符：期望「${String(exp)}」，实得「${a.remark ?? ''}」`);
      }
    } else {
      const want = Array.isArray(exp) ? exp : [exp].filter(Boolean);
      const beforeLabels = new Set(b?.labels ?? []);
      const afterLabels = new Set(a.labels ?? []);
      for (const oldLb of beforeLabels) {
        if (!afterLabels.has(oldLb)) issues.push(`${id} 原标签丢失：${oldLb}`);
      }
      for (const newLb of want) {
        if (!afterLabels.has(newLb)) issues.push(`${id} 未回读到追加标签：${newLb}`);
      }
    }
  }

  for (const [id, b] of beforeMap) {
    if (Object.hasOwn(expected, id)) continue;
    const a = afterMap.get(id);
    if (!a) continue;
    if (field === 'remark') {
      if ((a.remark ?? '') !== (b.remark ?? '')) {
        issues.push(`未选好友 ${id} 备注被意外改动：「${b.remark ?? ''}」→「${a.remark ?? ''}」`);
      }
    } else {
      const bs = [...(b.labels ?? [])].sort().join('|');
      const as = [...(a.labels ?? [])].sort().join('|');
      if (bs !== as) {
        issues.push(`未选好友 ${id} 标签被意外改动：「${bs}」→「${as}」`);
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

function summarizeRows(rows: Record<string, unknown[]> | undefined): string {
  if (!rows) return '';
  const parts: string[] = [];
  for (const [k, list] of Object.entries(rows)) {
    if (!Array.isArray(list)) continue;
    if (k === 'summary' && list.length === 1 && list[0] && typeof list[0] === 'object') continue;
    parts.push(`${k}:${list.length}`);
  }
  return parts.join(', ');
}

function extractIssuesFromTables(rows: Record<string, unknown[]> | undefined): string[] {
  const issues: string[] = [];
  for (const [table, list] of Object.entries(rows ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, any>;
      const st = String(r.status ?? r.result ?? '').toLowerCase();
      if (st === 'failed' || st === 'error') {
        const who = r.wechat_id ?? r.target ?? r.friend ?? r.account ?? '';
        const why = r.reason ?? r.error ?? r.message ?? st;
        issues.push(`${table}${who ? `[${who}]` : ''}: ${String(why).slice(0, 80)}`);
      }
    }
  }
  return issues.slice(0, 5);
}

// ── 第 1 条链路：客户管理（盘点 → 加好友 → 备注改/还原 → 打标签 → 拉群） ──
async function runCustomerChain(ctx: ChainContext): Promise<void> {
  const { options, root, deps } = ctx;
  const skip = options.skipSteps;
  const pushSkip = (step: string, skillId: string, brief: string) =>
    ctx.steps.push({ chain: 'customer', step, skillId, status: 'SKIPPED', brief });

  // 1) 共享盘点：一次读取复用于后面全部步骤
  let contacts: ContactRow[] = [];
  let chatrooms: GroupRow[] = [];
  try {
    contacts = await ctx.getContacts(false);
    chatrooms = await ctx.getChatrooms(false);
    ctx.steps.push({
      chain: 'customer',
      step: 'inventory',
      status: 'PASS',
      brief: `共享盘点：${contacts.length} 好友 / ${chatrooms.length} 群（后续步骤复用）`,
    });
  } catch (e) {
    ctx.steps.push({
      chain: 'customer',
      step: 'inventory',
      status: 'BLOCKED',
      brief: '读取当前微信通讯录/群聊失败',
      issues: [e instanceof Error ? e.message : String(e)],
    });
    return;
  }

  const poolState = deps.loadPool(root).privatePool;
  const poolTargetIds = poolState.wechatTargets.filter((t) => t.kind !== 'fake').map((t) => t.id);

  // 2) 精准客资自动添加：从用户提供的 targets.xlsx 随机抽 <=10 条未使用号码
  if (skip.has('add')) {
    pushSkip('add', CHAIN_SKILL_IDS.add, '已按 --skip 跳过');
  } else {
    const sample = readUnusedAddTargets(root, options.addCount, { readRows: deps.readPoolRows });
    if (!sample.picked.length) {
      ctx.steps.push({
        chain: 'customer',
        step: 'add',
        skillId: CHAIN_SKILL_IDS.add,
        status: 'BLOCKED',
        brief: sample.reason ?? '没有可用加好友目标',
      });
    } else {
      const res = await ctx.runSkill({
        chain: 'customer',
        step: 'add',
        skillId: CHAIN_SKILL_IDS.add,
        fileHeadersFallback: FALLBACK_HEADERS.add,
        filename: 'wx-chain-add.xlsx',
        buildRows: (headers) =>
          buildRowsForTemplate(headers, {
            account: ctx.account,
            targets: sample.picked,
          }),
      });
      if (options.mode === 'run' && res.taskUid) {
        ctx.verifyContext.addIds = sample.picked.map((t) => t.id);
        markAddTargetsUsed(
          root,
          sample.picked.map((t) => t.id),
          res.taskUid,
          { now: deps.now() },
        );
      }
      res.step.brief = `抽样 ${sample.picked.length}/${sample.available} 条未用目标 · ${res.step.brief}`;
    }
  }

  const pickedFriends = pickSafeTestFriends(contacts, ctx.selfIds, {
    explicitTargets: options.explicitTargets,
    poolTargetIds,
    maxCount: options.targetCount,
    allowAll: options.device === 'test-pc',
    reserveControl: true,
  });

  // 3) 批量客资备注修改（普通名单分支）+ 回读核验 + 默认自动还原
  if (skip.has('remark')) {
    pushSkip('remark', CHAIN_SKILL_IDS.remark, '已按 --skip 跳过');
  } else if (!pickedFriends.picked.length) {
    ctx.steps.push({
      chain: 'customer',
      step: 'remark',
      skillId: CHAIN_SKILL_IDS.remark,
      status: 'BLOCKED',
      brief: pickedFriends.reason ?? '无安全测试好友',
    });
  } else {
    const targets = pickedFriends.picked;
    const beforeSnapshot = await ctx.getContacts(false);
    const restorePlan = buildRemarkRestoreRows(beforeSnapshot, targets.map((t) => t.id));
    const stamp = `${deps.now().getMonth() + 1}${String(deps.now().getDate()).padStart(2, '0')}`;
    const expectedRemarks: Record<string, string> = {};
    const editTargets: TargetEntry[] = targets.map((t, idx) => {
      const next = `QA${stamp}_${idx + 1}`;
      expectedRemarks[t.id] = next;
      return { id: t.id, remark: next };
    });
    const restoreExpected = Object.fromEntries(restorePlan.map((r) => [r.id, r.originalRemark]));
    ctx.verifyContext.beforeContacts ??= beforeSnapshot.map((c) => ({ ...c, labels: [...c.labels] }));
    ctx.verifyContext.expectedRemarks = expectedRemarks;
    if (options.restoreRemark && restorePlan.length) ctx.verifyContext.restoreExpected = restoreExpected;

    const editRes = await ctx.runSkill({
      chain: 'customer',
      step: 'remark',
      skillId: CHAIN_SKILL_IDS.remark,
      fileHeadersFallback: FALLBACK_HEADERS.remark,
      filename: 'wx-chain-remark.xlsx',
      buildRows: (headers) =>
        buildRowsForTemplate(headers, { account: ctx.account, targets: editTargets }),
      paramPatch: (fields, params) => patchRemarkParams(fields, params, editTargets),
    });

    if (options.mode === 'run' && !options.wait && options.restoreRemark && restorePlan.length) {
      const restoreTargets: TargetEntry[] = restorePlan.map((r) => ({ id: r.id, remark: r.originalRemark }));
      await ctx.runSkill({
        chain: 'customer',
        step: 'remark-restore',
        skillId: CHAIN_SKILL_IDS.remark,
        fileHeadersFallback: FALLBACK_HEADERS.remark,
        filename: 'wx-chain-remark-restore.xlsx',
        buildRows: (headers) =>
          buildRowsForTemplate(headers, {
            account: ctx.account,
            targets: restoreTargets,
          }),
        paramPatch: (fields, params) => patchRemarkParams(fields, params, restoreTargets),
      });
    } else if (options.mode === 'run' && options.wait && editRes.terminal === 'completed') {
      const afterEdit = await ctx.getContacts(true);
      const check = verifyContactsMutation(beforeSnapshot, afterEdit, expectedRemarks, 'remark');
      if (!check.ok) {
        editRes.step.status = 'FAIL';
        editRes.step.issues = [...(editRes.step.issues ?? []), ...check.issues];
        editRes.step.brief = `备注回读核验失败（${check.issues.length} 处）`;
      } else {
        editRes.step.status = 'PASS';
        editRes.step.brief = `已改 ${targets.length} 位好友备注并回读一致（未选未动）`;
      }

      if (options.restoreRemark && restorePlan.length) {
        const restoreTargets: TargetEntry[] = restorePlan.map((r) => ({ id: r.id, remark: r.originalRemark }));
        const restoreRes = await ctx.runSkill({
          chain: 'customer',
          step: 'remark-restore',
          skillId: CHAIN_SKILL_IDS.remark,
          fileHeadersFallback: FALLBACK_HEADERS.remark,
          filename: 'wx-chain-remark-restore.xlsx',
          buildRows: (headers) =>
            buildRowsForTemplate(headers, {
              account: ctx.account,
              targets: restoreTargets,
            }),
          paramPatch: (fields, params) => patchRemarkParams(fields, params, restoreTargets),
        });
        if (restoreRes.terminal === 'completed') {
          const afterRestore = await ctx.getContacts(true);
          const rCheck = verifyContactsMutation(afterEdit, afterRestore, restoreExpected, 'remark');
          if (!rCheck.ok) {
            restoreRes.step.status = 'FAIL';
            restoreRes.step.issues = [...(restoreRes.step.issues ?? []), ...rCheck.issues];
            restoreRes.step.brief = `备注还原回读失败（${rCheck.issues.length} 处）`;
          } else {
            restoreRes.step.status = 'PASS';
            restoreRes.step.brief = `已还原 ${restorePlan.length} 位好友原备注并核实`;
          }
        }
      }
    }
  }

  // 4) 批量客资标签标记：使用账号已存在标签，验证追加且不丢原标签
  if (skip.has('tag')) {
    pushSkip('tag', CHAIN_SKILL_IDS.tag, '已按 --skip 跳过');
  } else if (!pickedFriends.picked.length) {
    ctx.steps.push({
      chain: 'customer',
      step: 'tag',
      skillId: CHAIN_SKILL_IDS.tag,
      status: 'BLOCKED',
      brief: pickedFriends.reason ?? '无安全测试好友',
    });
  } else {
    const beforeTag = await ctx.getContacts(false);
    const liveLabels = [...new Set(beforeTag.flatMap((c) => c.labels))].filter(Boolean);
    const chosenLabel = options.explicitTag?.trim() || liveLabels[0];
    if (!chosenLabel) {
      ctx.steps.push({
        chain: 'customer',
        step: 'tag',
        skillId: CHAIN_SKILL_IDS.tag,
        status: 'BLOCKED',
        brief: '当前账号通讯录未发现已有标签，请用 --tag 指定',
      });
    } else {
      const targets = pickedFriends.picked;
      const expectedLabels: Record<string, string[]> = {};
      for (const t of targets) expectedLabels[t.id] = [chosenLabel];
      ctx.verifyContext.beforeContacts ??= beforeTag.map((c) => ({ ...c, labels: [...c.labels] }));
      ctx.verifyContext.expectedLabels = expectedLabels;
      ctx.verifyContext.tagLabel = chosenLabel;
      const tagRes = await ctx.runSkill({
        chain: 'customer',
        step: 'tag',
        skillId: CHAIN_SKILL_IDS.tag,
        fileHeadersFallback: FALLBACK_HEADERS.tag,
        filename: 'wx-chain-tag.xlsx',
        buildRows: (headers) =>
          buildRowsForTemplate(headers, {
            account: ctx.account,
            targets: targets.map((t) => ({ id: t.id })),
            tag: chosenLabel,
          }),
      });
      if (options.mode === 'run' && options.wait && tagRes.terminal === 'completed') {
        const afterTag = await ctx.getContacts(true);
        const tCheck = verifyContactsMutation(beforeTag, afterTag, expectedLabels, 'labels');
        if (!tCheck.ok) {
          tagRes.step.status = 'FAIL';
          tagRes.step.issues = [...(tagRes.step.issues ?? []), ...tCheck.issues];
          tagRes.step.brief = `标签回读核验失败（${tCheck.issues.length} 处）`;
        } else {
          tagRes.step.status = 'PASS';
          tagRes.step.brief = `标签「${chosenLabel}」已核验（${targets.length} 位好友原标签保留、未选未动）`;
        }
      }
    }
  }

  // 5) 客群批量拉新助手：复用实时 templateUrl 表头
  if (skip.has('invite')) {
    pushSkip('invite', CHAIN_SKILL_IDS.invite, '已按 --skip 跳过');
  } else if (!pickedFriends.picked.length) {
    ctx.steps.push({
      chain: 'customer',
      step: 'invite',
      skillId: CHAIN_SKILL_IDS.invite,
      status: 'BLOCKED',
      brief: pickedFriends.reason ?? '无安全测试好友',
    });
  } else {
    const grp = pickSafeTestGroup(chatrooms, {
      explicitGroup: options.explicitGroup,
      poolGroups: poolState.wechatGroups,
    });
    if (!grp.group) {
      ctx.steps.push({
        chain: 'customer',
        step: 'invite',
        skillId: CHAIN_SKILL_IDS.invite,
        status: 'BLOCKED',
        brief: grp.reason ?? '未找到安全测试群',
      });
    } else {
      const targets = pickedFriends.picked;
      ctx.verifyContext.groupName = grp.group;
      await ctx.runSkill({
        chain: 'customer',
        step: 'invite',
        skillId: CHAIN_SKILL_IDS.invite,
        fileHeadersFallback: FALLBACK_HEADERS.invite,
        filename: 'wx-chain-invite.xlsx',
        buildRows: (headers) =>
          buildRowsForTemplate(headers, {
            account: ctx.account,
            group: grp.group,
            targets: targets.map((t) => ({ id: t.id })),
          }),
      });
    }
  }
}

function extractExportedResultFile(tables?: Record<string, unknown[]>): string | undefined {
  for (const rows of Object.values(tables ?? {})) {
    if (!Array.isArray(rows)) continue;
    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      for (const k of ['result_file', 'resultFile', 'export_path', 'exportPath', 'file_path', 'filePath', 'path']) {
        const v = typeof r[k] === 'string' ? r[k].trim() : '';
        if (v && /\.(xlsx|xls|csv)$/i.test(v)) return v;
      }
    }
  }
  return undefined;
}

async function runActivateChain(ctx: ChainContext) {
  const { options } = ctx;
  const skip = options.skipSteps;
  const pushSkip = (step: string, skillId: string, brief: string) =>
    ctx.steps.push({ chain: 'activate', step, skillId, status: 'SKIPPED', brief });

  const contacts = await ctx.getContacts(false);
  const poolState = ctx.deps.loadPool(ctx.root).privatePool;
  const pickedFriends = pickSafeTestFriends(contacts, ctx.selfIds, {
    explicitIds: options.explicitTargets,
    poolTargets: poolState.wechatTargets,
    maxCount: Math.min(3, options.targetCount),
    allowAll: options.device === 'test-pc',
    reserveControl: true,
  });

  // 1) 存量客户激活：用实时表头给安全测试好友发激活消息，结果写入活水池供下游异常备注复用
  let activateResultFile: string | undefined;
  if (skip.has('msg') || skip.has('activate')) {
    pushSkip('msg-sender', CHAIN_SKILL_IDS.msgSender, '已按 --skip 跳过');
  } else if (!pickedFriends.picked.length) {
    ctx.steps.push({
      chain: 'activate',
      step: 'msg-sender',
      skillId: CHAIN_SKILL_IDS.msgSender,
      status: 'BLOCKED',
      brief: pickedFriends.reason ?? '无安全测试好友',
    });
  } else {
    const targets = pickedFriends.picked.map((f) => ({
      id: f.id,
      remark: f.remark ?? '',
    }));
    const msgRes = await ctx.runSkill({
      chain: 'activate',
      step: 'msg-sender',
      skillId: CHAIN_SKILL_IDS.msgSender,
      fileHeadersFallback: FALLBACK_HEADERS.msgSender,
      filename: 'wx-chain-activate-msg.xlsx',
      buildRows: (headers) =>
        buildRowsForTemplate(headers, {
          account: ctx.account,
          targets,
          message: '你好，这是一条自动化激活测试消息，请忽略。',
        }),
    });
    activateResultFile = extractExportedResultFile(msgRes.tables);
    if (msgRes.taskUid && (activateResultFile || msgRes.terminal === 'completed')) {
      try {
        recordArtifact(ctx.root, `wx_activate_result:${options.device}:${options.environment}:${ctx.account}`, {
          artifactType: 'wx_activate_result',
          device: options.device,
          environment: options.environment,
          accountId: ctx.account,
          taskUid: msgRes.taskUid,
          skillId: CHAIN_SKILL_IDS.msgSender,
          updatedAt: ctx.deps.now().toISOString(),
          meta: activateResultFile ? { resultFile: activateResultFile } : undefined,
          items: activateResultFile ? [activateResultFile] : targets.map((t) => t.id),
        });
      } catch {
        // 私有活水池写入失败不阻断链路回报
      }
    }
  }

  // 2) 批量客资备注修改（异常名单分支）：严格吃上游真实发送结果表或活水池缓存，不凭空编造异常表
  if (skip.has('abnormal-remark')) {
    pushSkip('abnormal-remark', CHAIN_SKILL_IDS.remark, '已按 --skip 跳过');
    return;
  }
  if (!activateResultFile) {
    const cached = readValidArtifacts(ctx.root, {
      artifactType: 'wx_activate_result',
      device: options.device,
      environment: options.environment,
      accountId: ctx.account,
      now: ctx.deps.now(),
    });
    const fromMeta = cached[0]?.entry.meta?.resultFile;
    if (typeof fromMeta === 'string' && fromMeta.trim()) activateResultFile = fromMeta.trim();
  }
  if (!activateResultFile) {
    ctx.steps.push({
      chain: 'activate',
      step: 'abnormal-remark',
      skillId: CHAIN_SKILL_IDS.remark,
      status: options.mode === 'check' ? 'RECORDED' : 'BLOCKED',
      brief:
        options.mode === 'check'
          ? '异常好友备注分支需依赖「存量客户激活」实跑导出的发送结果表，预检阶段已跳过造表'
          : '缺少「存量客户激活」导出的发送结果表，已拒绝伪造异常好友名单',
    });
    return;
  }
  await ctx.runSkill({
    chain: 'activate',
    step: 'abnormal-remark',
    skillId: CHAIN_SKILL_IDS.remark,
    overrides: { targetFile: activateResultFile },
    paramPatch: (fields, params) => {
      const modeField = fields.find((f) => /source|type|mode|branch/i.test(f.key) && f.options?.some((o) => /abnormal|error|fail|异常/i.test(String(o.value) + String(o.label ?? ''))));
      if (modeField) {
        const opt = modeField.options?.find((o) => /abnormal|error|fail|异常/i.test(String(o.value) + String(o.label ?? '')));
        if (opt) params[modeField.key] = opt.value;
      }
    },
  });
}

async function runServiceChain(ctx: ChainContext) {
  const { options } = ctx;
  const skip = options.skipSteps;
  const pushSkip = (step: string, skillId: string, brief: string) =>
    ctx.steps.push({ chain: 'service', step, skillId, status: 'SKIPPED', brief });

  const contacts = await ctx.getContacts(false);
  const liveLabels = [...new Set(contacts.flatMap((c) => c.labels))].filter(Boolean);
  const safeLabel = options.explicitTag?.trim() || liveLabels[0];

  // 1) AI 客服助手：强制安全收窄（单次轮询、关闭新好友打招呼、优先按标签收窄）
  if (skip.has('kefu')) {
    pushSkip('kefu', CHAIN_SKILL_IDS.kefu, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'service',
      step: 'kefu',
      skillId: CHAIN_SKILL_IDS.kefu,
      paramPatch: (fields, params) => {
        for (const f of fields) {
          if (/watch_?mode/i.test(f.key)) params[f.key] = false;
          else if (/enable_?greeting|greeting/i.test(f.key) && ['switch', 'boolean'].includes(f.type)) params[f.key] = false;
          else if (/enable_?reply|auto_?reply/i.test(f.key) && ['switch', 'boolean'].includes(f.type)) params[f.key] = true;
          else if (/checks|max_?rounds|poll_?count/i.test(f.key)) params[f.key] = 1;
          else if (safeLabel && /tag|label/i.test(f.key) && !params[f.key]) {
            params[f.key] = f.type === 'text' ? safeLabel : [safeLabel];
          }
        }
      },
    });
  }

  // 2) 微信客户意向智能分级
  if (skip.has('intent')) {
    pushSkip('intent', CHAIN_SKILL_IDS.intent, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'service',
      step: 'intent',
      skillId: CHAIN_SKILL_IDS.intent,
    });
  }

  // 3) 微信聊天记录生成钉钉工单：安全护栏强制 mode = info（只导出文件夹，不提真实审批）
  if (skip.has('dingtalk') || skip.has('wxsubmit')) {
    pushSkip('dingtalk-submit', CHAIN_SKILL_IDS.dingtalkSubmit, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'service',
      step: 'dingtalk-submit',
      skillId: CHAIN_SKILL_IDS.dingtalkSubmit,
      paramPatch: (fields, params) => {
        const modeField = fields.find((f) => /^mode$/i.test(f.key) || /submit_?mode|run_?mode/i.test(f.key));
        if (modeField) params[modeField.key] = 'info';
        else params.mode = 'info';
      },
    });
  }
}

async function runMomentsChain(ctx: ChainContext) {
  const { options } = ctx;
  const skip = options.skipSteps;
  const pushSkip = (step: string, skillId: string, brief: string) =>
    ctx.steps.push({ chain: 'moments', step, skillId, status: 'SKIPPED', brief });

  const today = ctx.deps.now().toISOString().slice(0, 10);

  // 1) 矩阵朋友圈分发（安全上限 1 条图文动态，真实素材取自共享素材库）
  if (skip.has('publish') || skip.has('moments')) {
    pushSkip('moments-publish', CHAIN_SKILL_IDS.momentsBatch, '已按 --skip 跳过');
  } else {
    const composed = composeMoments(ctx.root, { spec: 'text:1', count: 1 });
    await ctx.runSkill({
      chain: 'moments',
      step: 'moments-publish',
      skillId: CHAIN_SKILL_IDS.momentsBatch,
      overrides: {
        momentsSpec: 'text:1',
        momentsItems: composed.items,
      },
    });
  }

  // 2) 朋友圈智能跟发：需要至少 2 个在线微信账号或显式目标账号
  if (skip.has('follow')) {
    pushSkip('moments-follow', CHAIN_SKILL_IDS.momentsFollow, '已按 --skip 跳过');
  } else {
    const followTargets = options.explicitTargets?.length
      ? options.explicitTargets
      : ctx.loggedInAccounts.filter((id) => id !== ctx.account);
    if (!followTargets.length) {
      ctx.steps.push({
        chain: 'moments',
        step: 'moments-follow',
        skillId: CHAIN_SKILL_IDS.momentsFollow,
        status: 'BLOCKED',
        brief: '朋友圈智能跟发需要第 2 个跟发目标微信号（当前仅 1 个在线账号且未传 --targets）',
      });
    } else {
      await ctx.runSkill({
        chain: 'moments',
        step: 'moments-follow',
        skillId: CHAIN_SKILL_IDS.momentsFollow,
        paramPatch: (fields, params) => {
          const followsField = fields.find((f) => /follow/i.test(f.key));
          if (followsField && (!Array.isArray(params[followsField.key]) || !params[followsField.key].length)) {
            params[followsField.key] = [{ field1: ctx.account, field3: followTargets.slice(0, 1) }];
          }
        },
      });
    }
  }

  // 3) 微信朋友圈客资激活（新版 wx-activate）
  if (skip.has('moments-activate')) {
    pushSkip('moments-activate', CHAIN_SKILL_IDS.momentsActivate, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'moments',
      step: 'moments-activate',
      skillId: CHAIN_SKILL_IDS.momentsActivate,
    });
  }

  // 4) 朋友圈周期清理：安全护栏强制限定在测试当天日期，绝不误删历史动态
  if (skip.has('clean') || skip.has('delete-moments')) {
    pushSkip('moments-clean', CHAIN_SKILL_IDS.momentsClean, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'moments',
      step: 'moments-clean',
      skillId: CHAIN_SKILL_IDS.momentsClean,
      paramPatch: (fields, params) => {
        for (const f of fields) {
          if (/start|from|begin/i.test(f.key) && /date|time|day/i.test(f.key + f.type)) {
            params[f.key] = today;
          } else if (/end|to/i.test(f.key) && /date|time|day/i.test(f.key + f.type)) {
            params[f.key] = today;
          } else if (/days|keep_?days|range/i.test(f.key) && ['number', 'integer', 'slider'].includes(f.type)) {
            params[f.key] = 1;
          }
        }
      },
    });
  }
}

async function runMultiChain(ctx: ChainContext) {
  const { options } = ctx;
  const skip = options.skipSteps;
  const pushSkip = (step: string, skillId: string, brief: string) =>
    ctx.steps.push({ chain: 'multi', step, skillId, status: 'SKIPPED', brief });

  // 1) 微信多开助手：实跑模式默认只预检或跳过，避免破坏当前桌面已登录微信实例（可用 --skip 显式控制）
  if (skip.has('multi-launch')) {
    pushSkip('multi-launch', CHAIN_SKILL_IDS.multiLaunch, '已按 --skip 跳过');
  } else if (options.mode === 'run' && ctx.loggedInAccounts.length >= 2) {
    pushSkip('multi-launch', CHAIN_SKILL_IDS.multiLaunch, `已检测到 ${ctx.loggedInAccounts.length} 个在线微信，直接复用跳过多开启动`);
  } else {
    await ctx.runSkill({
      chain: 'multi',
      step: 'multi-launch',
      skillId: CHAIN_SKILL_IDS.multiLaunch,
    });
  }

  // 2) 私域客资盘点（多账号分支）
  if (skip.has('contacts-export')) {
    pushSkip('contacts-export', CHAIN_SKILL_IDS.contactsExport, '已按 --skip 跳过');
  } else {
    await ctx.runSkill({
      chain: 'multi',
      step: 'contacts-export',
      skillId: CHAIN_SKILL_IDS.contactsExport,
      overrides: {
        accounts: ctx.loggedInAccounts,
        availableAccounts: ctx.loggedInAccounts,
      },
    });
  }

  // 3) 多账号客资去重检测：至少需要 2 个在线微信账号
  if (skip.has('overlap-detect')) {
    pushSkip('overlap-detect', CHAIN_SKILL_IDS.overlapDetect, '已按 --skip 跳过');
  } else if (ctx.loggedInAccounts.length < 2) {
    ctx.steps.push({
      chain: 'multi',
      step: 'overlap-detect',
      skillId: CHAIN_SKILL_IDS.overlapDetect,
      status: 'BLOCKED',
      brief: `多账号客资去重检测需要至少 2 个在线微信账号（当前仅检测到 ${ctx.loggedInAccounts.length} 个）`,
    });
  } else {
    await ctx.runSkill({
      chain: 'multi',
      step: 'overlap-detect',
      skillId: CHAIN_SKILL_IDS.overlapDetect,
      overrides: {
        accounts: ctx.loggedInAccounts,
        availableAccounts: ctx.loggedInAccounts,
      },
    });
  }
}

const CHAIN_HANDLERS: Record<ChainName, ChainHandler> = {
  customer: runCustomerChain,
  activate: runActivateChain,
  service: runServiceChain,
  moments: runMomentsChain,
  multi: runMultiChain,
};

function parseChainArgs(flags: string[]): { ok: true; options: ChainOptions } | { ok: false; reason: string } {
  const [device, environment, third, modeFlag, ...rest] = flags;
  if (!device || !['local', 'test-pc'].includes(device)) {
    return { ok: false, reason: '用法：--wx-chain <local|test-pc> <auto|dev|test|prod> <customer|activate|service|moments|multi|all> <--check|--run> [--wait] [--account <账号|auto>] [--targets id1,id2] [--group 群名] [--tag 标签名] [--add-count 1..10] [--skip add,remark,tag,invite] [--no-restore]；验收：--wx-chain <local|test-pc> <auto|dev|test|prod> --verify <报告路径>' };
  }
  if (!environment || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(environment)) {
    return { ok: false, reason: '环境标识格式无效（示例：auto、dev、test、prod）' };
  }
  if (third === '--verify') {
    if (!modeFlag?.trim() || modeFlag.startsWith('--') || rest.length) {
      return { ok: false, reason: '用法：--wx-chain <local|test-pc> <auto|dev|test|prod> --verify <报告路径>' };
    }
    return {
      ok: true,
      options: {
        device: device as 'local' | 'test-pc',
        environment,
        chain: 'customer',
        mode: 'run',
        targetCount: 8,
        addCount: MAX_ADD_PER_RUN,
        skipSteps: new Set(),
        restoreRemark: true,
        wait: false,
        verifyReport: modeFlag.trim(),
      },
    };
  }
  const chain = third;
  if (!chain || (chain !== 'all' && !CHAIN_NAMES.includes(chain as ChainName))) {
    return { ok: false, reason: `链路仅支持：${CHAIN_NAMES.join('、')} 或 all` };
  }
  if (modeFlag !== '--check' && modeFlag !== '--run') {
    return { ok: false, reason: '模式仅支持 --check 或 --run' };
  }
  const options: ChainOptions = {
    device: device as 'local' | 'test-pc',
    environment,
    chain: chain as ChainName | 'all',
    mode: modeFlag === '--run' ? 'run' : 'check',
    targetCount: 8,
    addCount: MAX_ADD_PER_RUN,
    skipSteps: new Set(),
    restoreRemark: true,
    wait: false,
  };
  const cur = [...rest];
  while (cur.length) {
    const f = cur.shift()!;
    if (f === '--no-restore') {
      options.restoreRemark = false;
    } else if (f === '--wait') {
      options.wait = true;
    } else if (f === '--no-wait') {
      options.wait = false;
    } else if (f === '--count') {
      const raw = cur.shift();
      const n = Number(raw);
      if (!raw || !Number.isInteger(n) || n < 1 || n > MAX_MUTATE_PER_RUN) {
        return { ok: false, reason: `--count 必须为 1..${MAX_MUTATE_PER_RUN} 的整数` };
      }
      options.targetCount = n;
    } else if (f === '--account') {
      const v = cur.shift()?.trim();
      if (!v || v.startsWith('--')) return { ok: false, reason: '--account 不能为空' };
      options.accountArg = v;
    } else if (f === '--targets') {
      const v = cur.shift()?.trim();
      if (!v || v.startsWith('--')) return { ok: false, reason: '--targets 不能为空' };
      options.explicitTargets = v.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean);
    } else if (f === '--group') {
      const v = cur.shift()?.trim();
      if (!v || v.startsWith('--')) return { ok: false, reason: '--group 不能为空' };
      options.explicitGroup = v;
    } else if (f === '--tag') {
      const v = cur.shift()?.trim();
      if (!v || v.startsWith('--')) return { ok: false, reason: '--tag 不能为空' };
      options.explicitTag = v;
    } else if (f === '--add-count') {
      const raw = cur.shift();
      const n = Number(raw);
      if (!raw || !Number.isInteger(n) || n < 1 || n > MAX_ADD_PER_RUN) {
        return { ok: false, reason: `--add-count 必须为 1..${MAX_ADD_PER_RUN} 的整数` };
      }
      options.addCount = n;
    } else if (f === '--skip') {
      const v = cur.shift()?.trim();
      if (!v || v.startsWith('--')) return { ok: false, reason: '--skip 不能为空' };
      for (const s of v.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean)) options.skipSteps.add(s);
    } else {
      return { ok: false, reason: `不支持的选项：${f}` };
    }
  }
  return { ok: true, options };
}

export async function runWxChain(root: string, flags: string[], injectedDeps: ChainDeps = {}) {
  const parsed = parseChainArgs(flags);
  if (!parsed.ok) return { status: 'BLOCKED' as const, reason: parsed.reason };
  const options = parsed.options;
  const deps = {
    inspectWechat: injectedDeps.inspectWechat ?? inspectWechat,
    forms: injectedDeps.forms ?? forms,
    dispatch: injectedDeps.dispatch ?? dispatch,
    loadPool: injectedDeps.loadPool ?? loadPool,
    readTemplateHeaders: injectedDeps.readTemplateHeaders ?? readTemplateHeaders,
    writeTempWorkbook: injectedDeps.writeTempWorkbook ?? writeTempWorkbook,
    stageFileForDevice: injectedDeps.stageFileForDevice ?? stageFileForDevice,
    targetHost: injectedDeps.targetHost ?? targetHost,
    runTaskCommand: injectedDeps.runTaskCommand ?? runTaskCommand,
    now: injectedDeps.now ?? (() => new Date()),
    readPoolRows: injectedDeps.readPoolRows,
  };
  if (options.verifyReport) {
    return verifyWxChainReport(root, options, deps);
  }
  const host = deps.targetHost(root, options.device);
  if (!host) return { status: 'BLOCKED' as const, reason: '目标设备未绑定主机' };

  // 1) 解析在线微信账号（不写死账号）
  const login = await deps.inspectWechat(root, options.device, options.environment);
  if (!login.ok) return { status: 'BLOCKED' as const, reason: '无法读取微信账号列表' };
  const items = Array.isArray(login.data?.items) ? login.data.items : [];
  const wanted = options.accountArg?.trim();
  const matches = !wanted || wanted.toLowerCase() === 'auto'
    ? items.filter((a: any) => a.loggedIn && a.wechatId)
    : items.filter((a: any) => a.loggedIn && [a.accountId, a.wechatId, a.wxid, a.nickname].includes(wanted));
  if (!matches.length || (wanted && wanted.toLowerCase() !== 'auto' && matches.length > 1)) {
    return {
      status: 'BLOCKED' as const,
      reason: wanted ? '指定微信账号未登录、重名或缺少微信号' : '未检测到在线微信账号',
    };
  }
  const chosen = matches[0];
  const account = String(chosen.wechatId || chosen.accountId).trim();
  const accountId = String(chosen.accountId || chosen.wechatId).trim();
  const loggedInAccounts = [
    ...new Set(
      items
        .filter((a: any) => a?.loggedIn && (a?.wechatId || a?.accountId))
        .map((a: any) => String(a.wechatId || a.accountId).trim())
        .filter(Boolean),
    ),
  ];
  const selfIds = new Set(
    [chosen.wechatId, chosen.accountId, chosen.wxid, chosen.alias]
      .map((x) => String(x ?? '').trim())
      .filter(Boolean),
  );

  // 2) 共享缓存：通讯录、群聊、实时表单均只读一次
  const runId = randomUUID();
  const registry = runtimeProfiles();
  let cachedContacts: ContactRow[] | undefined;
  let cachedGroups: GroupRow[] | undefined;
  const cachedForms = new Map<string, any>();

  const ctx: ChainContext = {
    root,
    runId,
    host,
    options,
    account,
    accountId,
    loggedInAccounts: loggedInAccounts.length ? loggedInAccounts : [account],
    selfIds,
    registry,
    steps: [],
    verifyContext: {},
    deps,
    async getContacts(refresh = false) {
      if (cachedContacts && !refresh) return cachedContacts;
      const res = await deps.inspectWechat(root, options.device, options.environment, {
        contacts: accountId,
        all: true,
        ...(refresh ? { refresh: true } : {}),
      });
      if (!res.ok) throw new Error(res.reason ?? '读取通讯录失败');
      const raw = Array.isArray(res.data?.items) ? res.data.items : [];
      cachedContacts = raw.map(normalizeContact).filter((x): x is ContactRow => Boolean(x));
      return cachedContacts;
    },
    async getChatrooms(refresh = false) {
      if (cachedGroups && !refresh) return cachedGroups;
      const res = await deps.inspectWechat(root, options.device, options.environment, {
        chatrooms: accountId,
        all: true,
        ...(refresh ? { refresh: true } : {}),
      });
      if (!res.ok) throw new Error(res.reason ?? '读取群聊列表失败');
      const raw = Array.isArray(res.data?.items) ? res.data.items : [];
      cachedGroups = raw
        .map((g: any) => ({ name: String(g?.nickname ?? g?.name ?? g?.title ?? '').trim(), raw: g }))
        .filter((g) => g.name);
      return cachedGroups;
    },
    async runSkill(input) {
      const banned = disabledSkillReason(input.skillId);
      if (banned) {
        const step: ChainStepResult = {
          chain: input.chain, step: input.step, skillId: input.skillId, status: 'BLOCKED', brief: banned,
        };
        ctx.steps.push(step);
        return { step };
      }
      const key = Object.entries(registry).find(([, p]) => p.skillId === input.skillId)?.[0] ?? input.skillId;
      const profile = profileFor(key, registry);
      let liveItem = cachedForms.get(input.skillId);
      if (!liveItem) {
        const fetchPlan: Plan = {
          registry,
          action: 'list',
          target: options.device,
          explicitTarget: true,
          scenario: 'normal',
          skills: [key],
          latest: false,
          failedOnly: false,
        };
        const formRes = await deps.forms(
          root,
          fetchPlan,
          { host, environment: options.environment, requests: {} },
          options.mode === 'run',
        );
        liveItem = (formRes.items ?? []).find((x: any) => x?.skillId === input.skillId);
        if (liveItem) cachedForms.set(input.skillId, liveItem);
      }
      if (!liveItem || !Array.isArray(liveItem.form)) {
        const code = liveItem?.code || 'FORM_MISSING';
        const step: ChainStepResult = {
          chain: input.chain,
          step: input.step,
          skill: profile.name,
          skillId: input.skillId,
          status: 'BLOCKED',
          brief: `未读取到实时表单（${code}）`,
        };
        ctx.steps.push(step);
        return { step };
      }

      const fields = parseLiveForm(liveItem.form);
      let targetFile: string | undefined;
      let localGenerated: string | undefined;
      if (input.buildRows) {
        const fileField = fields.find((f) => f.type.toLowerCase() === 'file-picker');
        const liveHeaders = fileField?.templateUrl
          ? deps.readTemplateHeaders(root, fileField.templateUrl)
          : undefined;
        const headers = liveHeaders?.length ? liveHeaders : [...(input.fileHeadersFallback ?? FALLBACK_HEADERS.add)];
        const rows = input.buildRows(headers);
        localGenerated = deps.writeTempWorkbook(
          root,
          runId,
          headers,
          rows,
          input.filename ?? `${input.step}.xlsx`,
        );
        targetFile = localGenerated;
      }

      const filled = fillParamsFromPool({
        root,
        runId,
        skillId: input.skillId,
        device: options.device,
        environment: options.environment,
        rawForm: liveItem.form,
        inputSchema: liveItem.input_schema,
        overrides: {
          accountId: account,
          accounts: [account],
          availableAccounts: [account],
          ...(targetFile ? { targetFile } : {}),
          ...input.overrides,
        },
      });

      input.paramPatch?.(fields, filled.params);

      // 测试机跑本地生成的 xlsx 必须先 scp 过去
      if (options.mode === 'run' && options.device === 'test-pc') {
        const toStage = [...new Set([...filled.generatedFiles, ...(localGenerated ? [localGenerated] : [])])];
        if (toStage.length) {
          const mapped = new Map<string, string>();
          for (const localPath of toStage) {
            mapped.set(localPath, deps.stageFileForDevice('test-pc', localPath, runId));
          }
          filled.params = replacePathsDeep(filled.params, mapped);
        }
      }

      const runPlan: Plan = {
        registry,
        action: options.mode === 'run' ? (options.wait ? 'wait' : 'submit') : 'preflight',
        target: options.device,
        explicitTarget: true,
        scenario: 'normal',
        skills: [key],
        latest: false,
        failedOnly: false,
      };
      const rawTables = new Map<string, Record<string, unknown[]>>();
      let evidenceReport: Report | undefined;
      const runtime: Runtime = {
        hooks: {
          onRawRows: (uid, rows) => {
            rawTables.set(uid, rows);
          },
        },
      };
      const batch = await deps.dispatch(
        root,
        runPlan,
        {
          input: {
            host,
            environment: options.environment,
            requests: {
              [input.skillId]: {
                version: liveItem.version,
                params: filled.params,
                scenario: 'normal',
              },
            },
          },
          onEvidence: (r) => {
            evidenceReport = r;
          },
        },
        runtime,
      );
      if (Array.isArray(batch)) throw new Error('调度返回格式异常');
      const row = batch.rows[0] as any;
      const taskUid: string | undefined = row?.knownIds?.[0] ?? row?.taskUid ?? row?.tasks?.[0]?.taskUid;
      const terminal: string | undefined = row?.rawStatus ?? row?.state ?? row?.tasks?.[0]?.outcome;
      const tables = (taskUid ? rawTables.get(taskUid) : undefined) ?? (evidenceReport?.evidence as any)?.rows;

      let status: ChainStepStatus;
      let brief: string;
      let issues: string[] = [];
      if (options.mode === 'check') {
        const valid = row?.validation?.valid ?? null;
        if (row?.status === 'BLOCKED') {
          status = 'BLOCKED';
          issues = [row?.reason ?? '预检受阻'];
        } else if (row?.status === 'FAIL' || valid === false) {
          status = 'FAIL';
          issues = [
            ...(row?.reason ? [row.reason] : []),
            ...(row?.validation?.missingKeys?.length ? [`缺少必填：${row.validation.missingKeys.join('、')}`] : []),
            ...(row?.validation?.invalidKeys?.length ? [`格式有误：${row.validation.invalidKeys.join('、')}`] : []),
          ];
        } else {
          status = 'RECORDED';
        }
        brief = status === 'RECORDED' ? '预检通过' : issues[0] ?? '预检未通过';
      } else if (!options.wait) {
        if (taskUid && row?.status !== 'FAIL') {
          status = 'RECORDED';
          brief = '已入队（未等待）';
        } else if (row?.status === 'BLOCKED' && !taskUid) {
          status = 'BLOCKED';
          issues = [row?.reason ?? '任务未提交'];
          brief = issues[0];
        } else {
          status = row?.status === 'FAIL' ? 'FAIL' : 'UNVERIFIED';
          issues = [row?.reason ?? '未取得明确任务回执'];
          brief = issues[0];
        }
      } else {
        const detailIssues = extractIssuesFromTables(tables);
        const rowCounts = summarizeRows(tables);
        if (row?.status === 'BLOCKED' && !taskUid) {
          status = 'BLOCKED';
          issues = [row?.reason ?? '任务未提交'];
          brief = issues[0];
        } else if (terminal === 'failed' || detailIssues.length) {
          status = 'FAIL';
          issues = detailIssues.length ? detailIssues : [row?.reason ?? '执行失败'];
          brief = `失败${rowCounts ? `（${rowCounts}）` : ''}`;
        } else if (terminal === 'completed') {
          status = tables ? 'PASS' : 'UNVERIFIED';
          brief = tables ? `已完成${rowCounts ? `（${rowCounts}）` : ''}` : '已完成但缺明细';
          if (!tables) issues = ['缺少任务明细'];
        } else {
          status = 'UNVERIFIED';
          brief = `状态未决：${terminal ?? row?.status ?? 'unknown'}`;
          issues = [brief];
        }
      }

      const step: ChainStepResult = {
        chain: input.chain,
        step: input.step,
        skill: profile.name,
        skillId: input.skillId,
        status,
        ...(taskUid ? { taskUid } : {}),
        brief,
        ...(issues.length ? { issues } : {}),
      };
      ctx.steps.push(step);
      return { step, taskUid, terminal, tables, params: filled.params, version: liveItem.version };
    },
  };

  // 3) 严格串行执行选定链路
  const targets: ChainName[] = options.chain === 'all' ? [...CHAIN_NAMES] : [options.chain];
  for (const name of targets) {
    await CHAIN_HANDLERS[name](ctx);
  }

  const overall: ChainStepStatus = ctx.steps.some((s) => s.status === 'FAIL')
    ? 'FAIL'
    : ctx.steps.some((s) => s.status === 'BLOCKED')
      ? 'BLOCKED'
      : ctx.steps.some((s) => s.status === 'UNVERIFIED')
        ? 'UNVERIFIED'
        : options.mode === 'check' || (options.mode === 'run' && !options.wait)
          ? 'RECORDED'
          : 'PASS';

  const reportDir = resolve(root, 'reports/e2e/wx-chains');
  mkdirSync(reportDir, { recursive: true });
  const report = resolve(reportDir, `${runId}.json`);
  const payload = {
    status: overall,
    mode: options.mode,
    wait: options.wait,
    chain: options.chain,
    device: options.device,
    environment: options.environment,
    account,
    accountId,
    summary: options.mode === 'run' && !options.wait
      ? `微信链路「${options.chain}」（${options.device} ${options.environment} / ${account}）：已提交入队 ${ctx.steps.filter((s) => s.taskUid).length} 步，未等待`
      : `微信链路「${options.chain}」（${options.device} ${options.environment} / ${account}）：${overall}，共 ${ctx.steps.length} 步`,
    report,
    steps: ctx.steps,
    verifyContext: ctx.verifyContext,
  };
  writeFileSync(report, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return {
    status: payload.status,
    mode: payload.mode,
    wait: payload.wait,
    chain: payload.chain,
    device: payload.device,
    environment: payload.environment,
    account,
    summary: payload.summary,
    report,
    steps: ctx.steps,
  };
}

async function verifyWxChainReport(
  root: string,
  options: ChainOptions,
  deps: {
    inspectWechat: typeof inspectWechat;
    runTaskCommand: typeof runTaskCommand;
  },
) {
  const reportPath = resolve(options.verifyReport!);
  if (!existsSync(reportPath)) {
    return { status: 'BLOCKED' as const, reason: `未找到链路报告：${reportPath}` };
  }
  const saved = JSON.parse(readFileSync(reportPath, 'utf8'));
  const steps: ChainStepResult[] = Array.isArray(saved.steps) ? saved.steps : [];
  const vc: ChainVerifyContext = saved.verifyContext ?? {};
  const verifiedSteps: ChainStepResult[] = [];
  let needContactsRead = Boolean(vc.beforeContacts && (vc.restoreExpected || vc.expectedRemarks || vc.expectedLabels));

  for (const s of steps) {
    if (!s.taskUid) {
      verifiedSteps.push(s);
      continue;
    }
    const hist = await deps.runTaskCommand(root, options.device, options.environment, 'task_history', {
      taskUid: s.taskUid,
      inputs: false,
    });
    if (!hist.ok) {
      verifiedSteps.push({ ...s, status: 'UNVERIFIED', brief: '查询任务历史失败', issues: [hist.message ?? hist.code ?? ''] });
      needContactsRead = false;
      continue;
    }
    const hd = (hist.data ?? {}) as Record<string, any>;
    const terminal = String(hd.task?.status ?? '').toLowerCase();
    if (!['completed', 'failed', 'stopped', 'cancelled'].includes(terminal)) {
      verifiedSteps.push({ ...s, status: 'UNVERIFIED', brief: `仍在执行（${terminal || 'pending'}）` });
      needContactsRead = false;
      continue;
    }
    const groups = Array.isArray(hd.groups) ? hd.groups : [];
    const gen = typeof hd.task?.generation === 'number' ? hd.task.generation : 0;
    const tables: Record<string, unknown[]> = {};
    for (const g of groups) {
      if (!g?.kind) continue;
      const r = await deps.runTaskCommand(root, options.device, options.environment, 'task_result', {
        taskUid: s.taskUid,
        kind: g.kind,
        expectedGeneration: gen,
        page: 1,
      });
      if (r.ok && Array.isArray(r.data?.rows)) tables[g.kind] = r.data.rows;
    }
    const detailIssues = extractIssuesFromTables(tables);
    const counts = summarizeRows(tables);
    if (terminal === 'failed' || detailIssues.length) {
      verifiedSteps.push({
        ...s,
        status: 'FAIL',
        brief: `失败${counts ? `（${counts}）` : ''}`,
        issues: detailIssues.length ? detailIssues : [`终态：${terminal}`],
      });
    } else if (terminal === 'completed') {
      verifiedSteps.push({
        ...s,
        status: Object.keys(tables).length ? 'PASS' : 'UNVERIFIED',
        brief: Object.keys(tables).length ? `已完成${counts ? `（${counts}）` : ''}` : '已完成但缺明细',
      });
    } else {
      verifiedSteps.push({ ...s, status: 'UNVERIFIED', brief: `终态：${terminal}` });
    }
  }

  if (needContactsRead && vc.beforeContacts && saved.accountId) {
    const res = await deps.inspectWechat(root, options.device, options.environment, {
      contacts: saved.accountId,
      all: true,
      refresh: true,
    });
    if (res.ok) {
      const after = (Array.isArray(res.data?.items) ? res.data.items : [])
        .map(normalizeContact)
        .filter((x): x is ContactRow => Boolean(x));
      if (vc.restoreExpected) {
        const rc = verifyContactsMutation(vc.beforeContacts, after, vc.restoreExpected, 'remark');
        verifiedSteps.push({
          chain: saved.chain,
          step: 'readback-remark',
          status: rc.ok ? 'PASS' : 'FAIL',
          brief: rc.ok ? '回读核实备注已还原且未选未动' : `备注还原回读失败（${rc.issues.length} 处）`,
          ...(rc.issues.length ? { issues: rc.issues } : {}),
        });
      }
      if (vc.expectedLabels) {
        const lc = verifyContactsMutation(vc.beforeContacts, after, vc.expectedLabels, 'labels');
        verifiedSteps.push({
          chain: saved.chain,
          step: 'readback-tag',
          status: lc.ok ? 'PASS' : 'FAIL',
          brief: lc.ok ? `回读核实标签「${vc.tagLabel ?? ''}」保留且未选未动` : `标签回读失败（${lc.issues.length} 处）`,
          ...(lc.issues.length ? { issues: lc.issues } : {}),
        });
      }
    } else {
      verifiedSteps.push({
        chain: saved.chain,
        step: 'readback',
        status: 'UNVERIFIED',
        brief: '回读通讯录失败',
        issues: [res.reason ?? ''],
      });
    }
  }

  const overall: ChainStepStatus = verifiedSteps.some((s) => s.status === 'FAIL')
    ? 'FAIL'
    : verifiedSteps.some((s) => s.status === 'BLOCKED')
      ? 'BLOCKED'
      : verifiedSteps.some((s) => s.status === 'UNVERIFIED')
        ? 'UNVERIFIED'
        : 'PASS';

  return {
    status: overall,
    mode: 'verify' as const,
    chain: saved.chain,
    device: options.device,
    environment: options.environment,
    account: saved.account,
    summary: `微信链路「${saved.chain}」验收（${options.device} ${options.environment} / ${saved.account}）：${overall}`,
    report: reportPath,
    steps: verifiedSteps,
  };
}
