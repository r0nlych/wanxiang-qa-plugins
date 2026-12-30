import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { fieldsOf } from './parameters.ts';
import {
  ARTIFACT_PRODUCERS, composeMoments, loadPool, pickCompletedTask, pickImportCaseFile, pickWechatMeta, pickWechatTargets, xhsLinkId,
  writeTempLinksWorkbook, writeTempTargetsWorkbook, writeTempWorkbook,
  readTemplateHeaders, buildRowsForTemplate,
  type ArtifactType, type MomentsNegativeKind, type PoolState, type TargetEntry,
} from './pool.ts';

export type ParsedField = {
  key: string; label: string; type: string; required: boolean; defaultValue?: unknown;
  options?: Array<{ value: unknown; label?: string }>; description?: string; min?: number; max?: number;
  minItems?: number; maxItems?: number; history?: string; range?: boolean; step?: number;
  when?: Array<Record<string, unknown>>; skillIds?: string[]; tabValues?: string[];
  extraColumns?: Array<Record<string, unknown>>;
  templateUrl?: string;
  columnTypes?: Record<string, string>;
};
export type SocialActionKind = 'like' | 'follow' | 'comment' | 'msg';
export function detectActionKind(f: Pick<ParsedField, 'key' | 'label'>): SocialActionKind | null {
  if (/^(is_?(digg|like)|enable_?like)$/i.test(f.key) || /点赞/.test(f.label)) return 'like';
  if (/^(is_?follow|enable_?follow)$/i.test(f.key) || /关注/.test(f.label)) return 'follow';
  if (/^(is_?comment|enable_?comment)$/i.test(f.key) || /(发表评论|评论作品|执行评论)/.test(f.label)) return 'comment';
  if (/^(is_?msg|enable_?msg)$/i.test(f.key) || /私信/.test(f.label)) return 'msg';
  return null;
}
export type AutoFillOverrides = {
  sourceUid?: string; actionKey?: string; notifyEmail?: string;
  targets?: TargetEntry[]; targetFile?: string; accountId?: string; accounts?: string[]; availableAccounts?: string[]; accountCount?: number;
  allowPoolWechatFallback?: boolean;
  count?: number; keywords?: string[]; params?: Record<string, unknown>; mode?: 'normal' | 'negative';
  browserId?: string; enableAllActions?: boolean; actions?: SocialActionKind[]; sourceMode?: string; kwsNoType?: string;
  momentsSpec?: string; shuffle?: boolean; hideTags?: string[]; remindTags?: string[];
  negativeCase?: MomentsNegativeKind;
};
export type GenericVerifyInput = {
  skillId: string; skillName?: string; host: string; taskUid?: string;
  expectedGeneration?: number; actualGeneration?: number; terminal?: string;
  mode?: 'normal' | 'negative'; submittedParams?: Record<string, any>;
  counts?: Record<string, number>; rows?: Record<string, any[]>;
  exportedFiles?: string[]; errorMessage?: string; errorCode?: string; rejected?: boolean; rejectedBy?: string;
  monitorRunning?: boolean;
};
export type DerivedTestCase = {
  id: string;
  label: string;
  kind: 'baseline' | 'branch' | 'negative';
  overrides: AutoFillOverrides;
  filled: ReturnType<typeof fillParamsFromPool>;
};

type Producer = { skillId?: string; wechatTool?: string; label: string };
type SocialKey = keyof PoolState['socialLinks'];
const SOCIAL_KEYS: Partial<Record<ArtifactType, SocialKey>> = {
  douyin_author_url: 'douyinAuthors', douyin_work_url: 'douyinWorks',
  xhs_author_url: 'xhsAuthors', xhs_note_url: 'xhsNotes',
  sph_author_url: 'sphAuthors', sph_work_url: 'sphWorks',
};
const SCOPE_RULES = [
  { label: '关键词', inc: /keyword|kw|search_?term|search_?word|query|词/i, exc: /block|exclude|intent|屏蔽|排除|意向/i, cols: ['kw_text', 'keyword', 'search_term', 'searchTerm', 'query'] },
  { label: '微信目标', inc: /wechat_?id|wx_?id|target|微信号|目标|手机号/i, exc: /account|file|xlsx|url|link|count|num|type|执行账号|链接|数量/i, cols: ['wechat', 'wechatId', 'wechat_id', 'target', 'wxid', 'phone'] },
  { label: '链接对象', inc: /url|link|author|video|note|homepage|主页|作品|视频|笔记|链接/i, exc: /avatar|cover|image|type|count|limit|mode|类型|数量/i, cols: ['video_url', 'videoUrl', 'note_url', 'noteUrl', 'work_url', 'workUrl', 'url', 'link'] },
];
const CW_RULES: Array<[RegExp, string]> = [
  [/(prefix|前缀)/, 'remarkPrefixes'], [/(remark|备注)/, 'remarks'], [/(comment|评论)/, 'comments'],
  [/(hello|greet|verify|验证语|招呼|打招呼|申请语)/, 'addHello'],
  [/(message|msg|reply|script|话术|消息|私信|回复)/, 'messages'],
];
const SKIP_TYPES = new Set(['browser-picker', 'hidden', 'kb-picker', 'kb-document-picker']);
const isNum = (t: string) => ['number', 'integer', 'slider', 'timestamp'].includes(t.toLowerCase());
const isBool = (t: string) => ['switch', 'boolean', 'checkbox'].includes(t.toLowerCase());
const isArr = (f: ParsedField) =>
  ['keywords', 'input-list', 'text-list', 'multiselect', 'array', 'tags', 'multi-select', 'list', 'checkbox-group', 'string[]']
    .includes(f.type.toLowerCase()) || Array.isArray(f.defaultValue);
const isBlank = (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const clamp = (v: number, f: ParsedField) => Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, f.type.toLowerCase() === 'integer' ? Math.round(v) : v));

export function parseLiveForm(rawForm: Record<string, any>[]): ParsedField[] {
  return fieldsOf(rawForm).map((f) => {
    const out: ParsedField = {
      key: String(f.key), label: String(f.label ?? f.title ?? f.name ?? f.key),
      type: String(f.type ?? 'text'), required: Boolean(f.required),
    };
    const def = f.defaultValue !== undefined ? f.defaultValue : f.default;
    if (def !== undefined) out.defaultValue = def;
    if (typeof f.description === 'string' && f.description) out.description = f.description;
    if (Array.isArray(f.options)) out.options = f.options.map((o: any) => (o && typeof o === 'object' ? { value: o.value ?? o.label, ...(o.label !== undefined ? { label: String(o.label) } : {}) } : { value: o, label: String(o) }));
    if (typeof f.min === 'number') out.min = f.min;
    if (typeof f.max === 'number') out.max = f.max;
    if (typeof f.range === 'boolean') out.range = f.range;
    if (typeof f.step === 'number') out.step = f.step;
    if (typeof f.minItems === 'number') out.minItems = f.minItems;
    if (typeof f.maxItems === 'number') out.maxItems = f.maxItems;
    if (typeof f.history === 'string' && f.history) out.history = f.history;
    if (Array.isArray(f.when) && f.when.length) out.when = f.when;
    if (Array.isArray(f.extraColumns) && f.extraColumns.length) out.extraColumns = f.extraColumns;
    if (typeof f.templateUrl === 'string' && f.templateUrl.trim()) out.templateUrl = f.templateUrl.trim();
    if (f.columnTypes && typeof f.columnTypes === 'object' && !Array.isArray(f.columnTypes)) {
      out.columnTypes = Object.fromEntries(
        Object.entries(f.columnTypes as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
      );
    }
    if (out.type.toLowerCase() === 'tabs' && Array.isArray(f.children)) {
      const tabValues = f.children
        .map((c: any) => (c && typeof c === 'object' ? c.value : undefined))
        .filter((v: unknown) => v !== undefined && v !== null && String(v) !== '')
        .map((v: unknown) => String(v));
      if (tabValues.length) out.tabValues = tabValues;
    }
    if (out.type.toLowerCase() === 'task-source-picker' && Array.isArray(f.skillIds)) {
      const skillIds = f.skillIds.map((id: unknown) => String(id)).filter(Boolean);
      if (skillIds.length) out.skillIds = skillIds;
    }
    return out;
  });
}

function isActive(f: ParsedField, params: Record<string, any>, defaults: Map<string, unknown>, ovr: Record<string, unknown>): boolean {
  return (f.when ?? []).every((w) => {
    const dep = String(w.key ?? w.field ?? '');
    if (!dep || (w.value === undefined && w.values === undefined)) return true;
    const cur = Object.hasOwn(ovr, dep) ? ovr[dep] : Object.hasOwn(params, dep) ? params[dep] : defaults.get(dep);
    return [w.value ?? w.values].flat().some((c) => String(c) === String(cur));
  });
}

function inferSocialPlatform(skillId: string, text: string): 'douyin' | 'xhs' | 'sph' | null {
  const scope = `${skillId} ${text}`.toLowerCase();
  if (/xhs|xiaohongshu|小红书/.test(scope)) return 'xhs';
  if (/sph|shipinhao|channels|视频号/.test(scope)) return 'sph';
  if (/douyin|\bdy\b|抖音/.test(scope)) return 'douyin';
  return null;
}

function inferLinkArtifact(skillId: string, text: string): ArtifactType | null {
  const plat = inferSocialPlatform(skillId, text);
  if (!plat) return null;
  const author = /author|creator|homepage|profile|主页|作者|博主/.test(text);
  return plat === 'douyin' ? (author ? 'douyin_author_url' : 'douyin_work_url')
    : plat === 'sph' ? (author ? 'sph_author_url' : 'sph_work_url') : (author ? 'xhs_author_url' : 'xhs_note_url');
}

function pickLinks(pool: PoolState, art: ArtifactType, device: string, env: string): string[] {
  const cached = Object.values(pool.runtimeCache)
    .filter(e => art !== 'sph_author_url' || (e.taskUid && e.skillId === ARTIFACT_PRODUCERS.sph_author_url?.skillId))
    .filter((e) => e.artifactType === art && e.device === device && e.environment === env && Array.isArray(e.items) && e.items.length > 0)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const raw = cached[0]?.items ?? (art !== 'sph_author_url' && SOCIAL_KEYS[art] ? pool.socialLinks[SOCIAL_KEYS[art]!] : []);
  return raw.map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as any).url ?? (x as any).link ?? '') : String(x ?? ''))).filter(Boolean);
}

export function fillParamsFromPool(opts: {
  root: string; runId: string; skillId: string; device: 'local' | 'test-pc';
  environment: 'dev' | 'test'; rawForm: Record<string, any>[]; inputSchema?: Record<string, any>[];
  overrides?: AutoFillOverrides;
}): {
  params: Record<string, any>; usedArtifacts: string[];
  missingArtifacts: Array<{ type: ArtifactType; producer?: Producer }>;
  generatedFiles: string[]; branches: string[]; unfilledRequired: string[];
} {
  const ovr = opts.overrides ?? {};
  const ovrParams = { ...ovr.params };
  const { generic, privatePool } = loadPool(opts.root);
  const fields = parseLiveForm(opts.rawForm);
  const params: Record<string, any> = {}, defaults = new Map<string, unknown>();
  const used = new Set<string>(), missing = new Map<ArtifactType, { type: ArtifactType; producer?: Producer }>();
  const generatedFiles: string[] = [], branches: string[] = [];
  const asListOrStr = (f: ParsedField, list: unknown[], take = 2) =>
    isArr(f) ? list.slice(0, take) : list.slice(0, take).join(',');

  for (const f of fields) {
    if (f.defaultValue !== undefined) {
      defaults.set(f.key, f.defaultValue);
      if (!SKIP_TYPES.has(f.type.toLowerCase())) params[f.key] = structuredClone(f.defaultValue);
    }
    if (f.options?.length || f.type.toLowerCase() === 'tabs' || /(source|mode|type|来源|模式|方式)/i.test(`${f.key} ${f.label}`)) branches.push(`${f.key}:${f.type}`);
  }

  // 第一轮：先确定全部 tabs 字段取值，确保依赖 when 的子字段准确激活或失活。
  const taskPickers = fields.filter((f) => f.type.toLowerCase() === 'task-source-picker');
  const pinnedSource = Boolean(ovr.sourceUid || ovr.actionKey) && (taskPickers.length > 0 || opts.skillId.endsWith('-action'));
  if (pinnedSource) {
    // 指定来源后，任何自动派生或预填参数都不能切回手动输入或全选。
    for (const f of fields) {
      if (/^source_?mode$/i.test(f.key)) ovrParams[f.key] = params[f.key] = 'task';
      if (taskPickers.includes(f) || f.when?.some(w => /^source_?mode$/i.test(String(w.key ?? w.field)))) delete ovrParams[f.key];
    }
    missing.set('task_result', { type: 'task_result', producer: { label: '请指定匹配的来源任务和单个目标（--source-task、--key）' } });
  }
  const actions: SocialActionKind[] | undefined = ovr.actions ?? (opts.skillId.endsWith('sph-action') ? ['like'] : undefined);
  const needAuthor = opts.skillId.endsWith('xhs-action') || (opts.skillId.endsWith('dy-action') && (
    (actions ? actions.includes('follow') || actions.includes('msg') : ovr.enableAllActions !== false)
    || Object.entries(ovrParams).some(([k, v]) => v === true && /^(is|enable)_?(follow|msg)$/i.test(k))
  ));
  const hasUpstreamTask = () => taskPickers.length
    ? taskPickers.some((tp) => Boolean(pickCompletedTask(opts.root, { device: opts.device, environment: opts.environment, skillIds: tp.skillIds })))
    : Boolean(pickCompletedTask(opts.root, { device: opts.device, environment: opts.environment }));

  for (const f of fields) {
    if (f.type.toLowerCase() !== 'tabs') continue;
    if (SKIP_TYPES.has(f.type.toLowerCase()) || !isActive(f, params, defaults, ovrParams) || Object.hasOwn(ovrParams, f.key)) continue;
    const tabs = f.tabValues ?? [];
    const defRaw = f.defaultValue;
    const defVal = String(defRaw !== undefined && defRaw !== '' ? defRaw : (tabs[0] ?? ''));
    const isSourceModeKey = /^source_?mode$/i.test(f.key);
    const isKwsNoTypeKey = /^kws_?no_?type$/i.test(f.key);
    if (isSourceModeKey && ovr.sourceMode !== undefined) {
      params[f.key] = ovr.sourceMode;
    } else if (isKwsNoTypeKey && ovr.kwsNoType !== undefined) {
      params[f.key] = ovr.kwsNoType;
    } else if (isSourceModeKey) {
      if (opts.device === 'test-pc' && (defVal === 'import' || defVal === 'task')) {
        if (tabs.includes('search')) params[f.key] = 'search';
        else if (tabs.includes('manual')) params[f.key] = 'manual';
        else params[f.key] = defRaw ?? tabs[0];
      } else if (defVal === 'task' && !hasUpstreamTask()) {
        if (tabs.includes('manual')) params[f.key] = 'manual';
        else if (tabs.includes('search')) params[f.key] = 'search';
        else if (tabs.includes('import')) params[f.key] = 'import';
        else params[f.key] = defRaw ?? tabs[0];
      } else {
        params[f.key] = defRaw ?? tabs[0];
      }
    } else {
      params[f.key] = defRaw ?? tabs[0];
    }
  }

  // 第二轮：填充其余已激活字段。
  for (const f of fields) {
    const fType = f.type.toLowerCase();
    if (fType === 'tabs') continue;
    if (SKIP_TYPES.has(fType) || !isActive(f, params, defaults, ovrParams) || Object.hasOwn(ovrParams, f.key)) continue;

    if (fType === 'user-activity-time') {
      params[f.key] = f.defaultValue && typeof f.defaultValue === 'object' && !Array.isArray(f.defaultValue)
        ? structuredClone(f.defaultValue)
        : { active: '0', active_num: '0' };
      continue;
    }
    if (fType === 'json') {
      if (f.defaultValue !== undefined) params[f.key] = structuredClone(f.defaultValue);
      continue;
    }
    if (fType === 'select-month') {
      params[f.key] = f.defaultValue ?? '';
      continue;
    }
    if (fType === 'radio' || fType === 'radio-group' || fType === 'select') {
      const validDefault = f.defaultValue !== undefined && (
        !f.options?.length || f.options.some((o) => String(o.value) === String(f.defaultValue))
      );
      if (validDefault) params[f.key] = f.defaultValue;
      else if (f.options?.length) params[f.key] = f.options[0].value;
      else if (f.defaultValue !== undefined) params[f.key] = f.defaultValue;
      continue;
    }
    if (fType === 'form-group' && !f.required) {
      params[f.key] = Array.isArray(f.defaultValue) ? structuredClone(f.defaultValue) : [];
      continue;
    }
    if (fType === 'form-group' && f.columnTypes && Object.keys(f.columnTypes).length) {
      const acct = ovr.accounts?.[0] ?? ovr.accountId ?? (ovr.allowPoolWechatFallback === false ? undefined : privatePool.wechatAccounts[0]?.id);
      const tgt = pickWechatTargets(opts.root, { count: 1, explicitTargets: ovr.targets })[0]?.id;
      const row: Record<string, unknown> = {};
      let missingCol = false;
      for (const [ck, ct] of Object.entries(f.columnTypes)) {
        const low = ct.toLowerCase();
        if (low === 'wechat-account') {
          if (acct) row[ck] = acct;
          else missingCol = true;
        } else if (low === 'wechat-contacts') {
          if (tgt) row[ck] = [tgt];
          else missingCol = true;
        } else {
          row[ck] = '';
        }
      }
      if (missingCol) {
        missing.set('wechat_account', { type: 'wechat_account', producer: { label: '已登录微信账号或目标好友' } });
      } else {
        params[f.key] = [row];
        used.add('wechat_account');
      }
      continue;
    }
    if (fType === 'multiselect' || fType === 'multi-select' || fType === 'select-area') {
      params[f.key] = Array.isArray(f.defaultValue) ? structuredClone(f.defaultValue) : [];
      continue;
    }
    if (fType === 'task-source-picker') {
      if (pinnedSource && (!ovr.sourceUid?.trim() || !ovr.actionKey?.trim())) continue;
      const picked = pickCompletedTask(opts.root, {
        taskUid: ovr.sourceUid,
        device: opts.device,
        environment: opts.environment,
        skillIds: f.skillIds,
      });
      if (picked) {
        params[f.key] = {
          taskUid: picked.taskUid,
          ...(picked.skillId ? { skillId: picked.skillId } : {}),
          ...(picked.taskName ? { taskName: picked.taskName } : {}),
          selection: pinnedSource ? { mode: 'include', keys: [ovr.actionKey!] } : { mode: 'exclude', keys: [] },
        };
        missing.delete('task_result');
        used.add('task_result');
      } else {
        missing.set('task_result', { type: 'task_result', producer: { label: '已完成意向匹配任务' } });
      }
      continue;
    }

    const text = `${f.key} ${f.label}`.toLowerCase(), ctx = `${opts.skillId} ${text}`;
    if (/email|邮箱/i.test(text) && !isBool(f.type)) {
      params[f.key] = ovr.notifyEmail?.trim() ?? '';
      if (f.required && !params[f.key]) missing.set('notify_email', { type: 'notify_email', producer: { label: '缺少接收邮箱，可用 --notify 指定' } });
      continue;
    }
    const isFileNameText = fType !== 'file-picker' && /(file_?name|save_?name|output_?name|文件名|输出名)/i.test(text);
    const isFile = fType === 'file-picker' || (!isFileNameText && fType !== 'folder-picker' && (
      /file|upload/i.test(f.type) || /(xlsx|xls|csv|source_?file|target_?file|file_?path|excel|workbook|名单|表格|上传)/i.test(text) || /(^|[_\-\s])file([_\-\s]|$)/.test(text)
    ));
    if (isFile) {
      if (ovr.targetFile) {
        params[f.key] = ovr.targetFile;
        used.add('wechat_target');
      } else {
        const plat = inferSocialPlatform(opts.skillId, text);
        const explicitWechat = /(wechat|wx|微信)/i.test(ctx);
        if (plat && !explicitWechat) {
          const preferAuthor = needAuthor || /author|dy-action|creator|homepage|profile|作者|博主|主页/i.test(ctx);
          const authorArt: ArtifactType = plat === 'douyin' ? 'douyin_author_url' : plat === 'sph' ? 'sph_author_url' : 'xhs_author_url';
          const workArt: ArtifactType = plat === 'douyin' ? 'douyin_work_url' : plat === 'sph' ? 'sph_work_url' : 'xhs_note_url';
          const primaryArt = preferAuthor ? authorArt : workArt;
          let links = pickLinks(privatePool, primaryArt, opts.device, opts.environment);
          let hitArt: ArtifactType = primaryArt;
          if (!links.length && preferAuthor && !needAuthor) {
            links = pickLinks(privatePool, workArt, opts.device, opts.environment);
            if (links.length) hitArt = workArt;
          }
          if (links.length) {
            const chosen = ovr.count ? links.slice(0, Math.max(1, ovr.count)) : links;
            const xlsx = writeTempLinksWorkbook(opts.root, opts.runId, chosen);
            params[f.key] = xlsx;
            generatedFiles.push(xlsx);
            used.add(hitArt);
          } else {
            const presetCase = !ovr.targets?.length && !ovr.count
              ? pickImportCaseFile(opts.root, {
                  skillId: opts.skillId,
                  platform: plat,
                  negative: ovr.mode === 'negative',
                  preferAuthor,
                })
              : undefined;
            if (presetCase) {
              params[f.key] = presetCase.absPath;
              generatedFiles.push(presetCase.absPath);
              used.add(primaryArt);
            } else {
              missing.set(primaryArt, { type: primaryArt, producer: ARTIFACT_PRODUCERS[primaryArt] });
            }
          }
        } else if (/(wechat|wx|friend|contact|微信|添加|目标|微信号|手机号)/i.test(ctx)) {
          // 微信正向名单强依赖当前登录账号的真实好友关系，只走动态取数；仅负向边界模式优先复用现成 import-cases 样本。
          const presetCase = ovr.mode === 'negative' && !ovr.targets?.length && !ovr.count && !f.templateUrl
            ? pickImportCaseFile(opts.root, {
                skillId: opts.skillId,
                platform: 'wechat',
                negative: true,
              })
            : undefined;
          if (presetCase) {
            params[f.key] = presetCase.absPath;
            generatedFiles.push(presetCase.absPath);
            used.add('wechat_target');
          } else {
            const targets = pickWechatTargets(opts.root, { count: ovr.count, explicitTargets: ovr.targets });
            const tplHeaders = f.templateUrl && ovr.mode !== 'negative'
              ? readTemplateHeaders(opts.root, f.templateUrl)
              : undefined;
            let xlsx: string;
            if (tplHeaders?.length) {
              const acct = ovr.accounts?.[0] ?? ovr.accountId ?? privatePool.wechatAccounts[0]?.id;
              const grp = privatePool.wechatGroups?.[0];
              const msg = Array.isArray(generic.copywriting?.messages) ? String(generic.copywriting.messages[0] ?? '') : undefined;
              const rows = buildRowsForTemplate(tplHeaders, { account: acct, group: grp, targets, message: msg });
              xlsx = writeTempWorkbook(opts.root, opts.runId, tplHeaders, rows, `${f.key}-template.xlsx`);
            } else {
              const desc = `${f.description ?? ''} ${f.label}`;
              const hasTagCol = /标签/.test(desc) || fields.some((x) => /unified_?tag|统一标签|^tags?$/i.test(`${x.key} ${x.label}`) && !/wechat-tags/.test(x.type.toLowerCase()));
              const isRemarkList = /表头为.*备注|新备注|备注名|目标列|原备注/.test(desc) || (/备注/.test(desc) && !/验证|前缀|招呼|发送结果/.test(desc));
              xlsx = isRemarkList && params.action !== 'remark'
                ? writeTempWorkbook(opts.root, opts.runId, ['微信号', '备注'], targets.map((t) => [t.id ?? '', t.remark ?? '']), 'wechat-remark.xlsx')
                : hasTagCol && !/验证|招呼/.test(desc)
                  ? writeTempWorkbook(opts.root, opts.runId, ['微信号', '标签'], targets.map((t) => [t.id ?? '', '']), 'wechat-tags.xlsx')
                  : writeTempTargetsWorkbook(opts.root, opts.runId, targets);
            }
            params[f.key] = xlsx;
            generatedFiles.push(xlsx);
            used.add('wechat_target');
          }
        }
      }
      continue;
    }

    if (isNum(f.type)) {
      if (f.range) {
        const pair = f.defaultValue;
        const min = f.min ?? 0;
        const step = f.step && f.step > 0 ? f.step : 1;
        const valid = Array.isArray(pair) && pair.length === 2 && pair[0] <= pair[1]
          && pair.every((n) => Number.isFinite(n) && clamp(n, f) === n
            && (!f.step || Math.abs((n - min) / step - Math.round((n - min) / step)) < 1e-8));
        params[f.key] = valid ? [...pair] : [min, min + step <= (f.max ?? Infinity) ? min + step : min];
        continue;
      }
      const isTargetCount = /target_?count|contact_?count|end_?num|limit/i.test(f.key)
        || (/(目标|数量)/.test(f.label) && !/(轮|页|上限|间隔|时长|追溯)/.test(f.label));
      const isScrollLimit = /max_?pages|max_?comment_?loops/i.test(f.key);
      if (isTargetCount) {
        params[f.key] = clamp(ovr.count ?? 1, f);
      } else if (isScrollLimit) {
        params[f.key] = clamp(1, f);
      } else {
        const defNum = typeof f.defaultValue === 'number'
          ? f.defaultValue
          : (typeof f.defaultValue === 'string' && f.defaultValue.trim() !== '' && Number.isFinite(Number(f.defaultValue)))
            ? Number(f.defaultValue)
            : undefined;
        params[f.key] = defNum !== undefined ? clamp(defNum, f) : clamp(f.min ?? 1, f);
      }
      continue;
    }

    if (isBool(f.type)) {
      const actKind = detectActionKind(f);
      if (actKind) {
        params[f.key] = actions !== undefined
          ? actions.includes(actKind)
          : (ovr.enableAllActions !== false ? true : (typeof f.defaultValue === 'boolean' ? f.defaultValue : false));
      } else {
        params[f.key] = typeof f.defaultValue === 'boolean' ? f.defaultValue : false;
      }
      continue;
    }

    if (fType === 'wechat-moments') {
      const isNeg = ovr.mode === 'negative';
      const picked = isNeg
        ? composeMoments(opts.root, { negative: ovr.negativeCase ?? 'img10' })
        : composeMoments(opts.root, { spec: ovr.momentsSpec, count: ovr.count, shuffle: ovr.shuffle });
      // 不替客户端静默截断条数上限，让产品自己校验超限边界
      for (const mf of picked.mediaFiles) generatedFiles.push(mf);
      if (picked.missingFiles.length) {
        missing.set('moments', {
          type: 'moments',
          producer: { label: `朋友圈素材文件缺失（${picked.missingFiles.length} 个）` },
        });
      }
      params[f.key] = picked.items;
      used.add('moments');
      continue;
    }
    if (fType === 'wechat-tags') {
      if (ovr.hideTags?.length) {
        params[f.key] = [...ovr.hideTags];
        used.add('wechat_contacts');
      } else {
        params[f.key] = Array.isArray(f.defaultValue) ? structuredClone(f.defaultValue) : [];
      }
      continue;
    }
    if (fType === 'wechat-contacts') {
      if (ovr.remindTags?.length) {
        params[f.key] = [...ovr.remindTags];
        used.add('wechat_target');
      } else {
        params[f.key] = Array.isArray(f.defaultValue) ? structuredClone(f.defaultValue) : [];
      }
      continue;
    }

    const isAcct = (
      f.history === 'wechat-account' ||
      /(wechat_?account|account_?id|exec_?account|执行账号|微信账号|指定微信号)/i.test(text) ||
      (/\baccounts?\b/.test(f.key.toLowerCase()) && /wechat|wx|微信/i.test(ctx))
    ) && !/(target|add|excel|xlsx|目标|添加|表格|好友)/i.test(text);
    if (isAcct) {
      const maxAccts = f.maxItems ?? 20;
      const wantMulti = isArr(f) || f.key.toLowerCase() === 'accounts';
      const fallbackAccts = ovr.allowPoolWechatFallback === false
        ? []
        : privatePool.wechatAccounts.map((a) => a.id).filter(Boolean);
      if (wantMulti) {
        const rawList = ovr.accounts?.length
          ? ovr.accounts
          : ovr.accountId
            ? [ovr.accountId]
            : fallbackAccts;
        const deduped = [...new Set(rawList.map((x) => String(x).trim()).filter(Boolean))];
        const wanted = ovr.accountCount ?? (ovr.accounts?.length ? deduped.length : f.minItems ?? 1);
        if (!deduped.length || deduped.length < wanted || wanted > maxAccts || wanted < (f.minItems ?? 1)) {
          missing.set('wechat_account', {
            type: 'wechat_account',
            producer: {
              label: wanted > maxAccts || wanted < (f.minItems ?? 1)
                ? `微信账号数应在 ${f.minItems ?? 1} 至 ${maxAccts} 之间`
                : deduped.length
                ? `至少需要 ${wanted} 个在线微信账号（当前仅 ${deduped.length} 个）`
                : '已登录微信账号',
            },
          });
        } else if (fType === 'wechat-name-shortcut' && f.extraColumns?.length) {
          const now = new Date();
          const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
          params[f.key] = deduped.slice(0, wanted).map((acct) => {
            const row: Record<string, unknown> = { wechat: acct };
            for (const col of f.extraColumns!) {
              const ck = String(col.key ?? '');
              if (!ck) continue;
              row[ck] = String(col.type ?? '').toLowerCase() === 'date-range' ? [today, today] : '';
            }
            return row;
          });
          used.add('wechat_account');
        } else {
          params[f.key] = deduped.slice(0, wanted);
          used.add('wechat_account');
        }
      } else {
        const acct = ovr.accounts?.[0] ?? ovr.accountId ?? fallbackAccts[0] ?? (ovr.allowPoolWechatFallback === false ? undefined : f.options?.[0]?.value);
        if (acct !== undefined) { params[f.key] = acct; used.add('wechat_account'); }
        else missing.set('wechat_account', { type: 'wechat_account', producer: { label: '已登录微信账号' } });
      }
      continue;
    }
    if (/(wechat_?id|wx_?id|target_?wechat|微信号|目标微信|好友微信号|手机号)/i.test(text) || (/(target|目标)/i.test(text) && /wechat|wx|微信/i.test(ctx))) {
      const picked = pickWechatTargets(opts.root, { count: isArr(f) ? (ovr.count ?? 1) : 1, explicitTargets: ovr.targets });
      params[f.key] = isArr(f) ? picked.map((t) => t.id) : picked[0]?.id; used.add('wechat_target'); continue;
    }
    if (/(url|link|homepage|author_?url|video_?url|note_?url|主页|作品|视频|笔记|作者|链接)/i.test(text) && !/avatar|cover|image|img|icon/.test(text)) {
      const art = inferLinkArtifact(opts.skillId, needAuthor ? 'author' : text);
      if (art) {
        const vals = pickLinks(privatePool, art, opts.device, opts.environment);
        if (vals.length) { params[f.key] = isArr(f) ? vals.slice(0, ovr.count ?? 1) : vals[0]; used.add(art); }
        else missing.set(art, { type: art, producer: ARTIFACT_PRODUCERS[art] });
        continue;
      }
    }
    if (/(block|exclude|blacklist|negative_?word|filter_?word|屏蔽词|排除词|过滤词|黑名单词)/i.test(text)) { params[f.key] = asListOrStr(f, Array.isArray(generic.blockKeywords) ? generic.blockKeywords : []); used.add('block_keywords'); continue; }
    if (/(intent|trigger|lead_?word|意向词|触发词|线索词|拦截词)/i.test(text)) { params[f.key] = asListOrStr(f, Array.isArray(generic.intentKeywords) ? generic.intentKeywords : []); used.add('intent_keywords'); continue; }
    if (/(keyword|kw|search_?term|search_?word|query|industry|topic|关键词|行业词|搜索词|词条)/i.test(text)) {
      if (typeof f.defaultValue === 'string' && f.defaultValue.trim() && /定义|标准/.test(f.label)) {
        params[f.key] = f.defaultValue; continue;
      }
      const kws = ovr.keywords?.length ? ovr.keywords : Array.isArray(generic.keywords) ? generic.keywords.slice(0, 2) : [];
      params[f.key] = isArr(f) ? kws : kws.join(','); used.add('keywords'); continue;
    }
    if ((/^(comment_?(corpus|templates?|words?))$/i.test(f.key) || /评论话术|评论词/.test(f.label)) && Array.isArray(generic.copywriting?.comments) && generic.copywriting.comments.length) {
      params[f.key] = isArr(f) ? [...generic.copywriting.comments] : generic.copywriting.comments.join('\n');
      used.add('copywriting'); continue;
    }
    if ((/^(msg_?(corpus|templates?))$/i.test(f.key) || /私信话术/.test(f.label)) && Array.isArray(generic.copywriting?.messages) && generic.copywriting.messages.length) {
      params[f.key] = isArr(f) ? [...generic.copywriting.messages] : generic.copywriting.messages.join('\n');
      used.add('copywriting'); continue;
    }
    if (f.key.toLowerCase() === 'content' && text.includes('评论') && Array.isArray(generic.copywriting?.comments) && generic.copywriting.comments.length) {
      params[f.key] = isArr(f) ? [String(generic.copywriting.comments[0])] : String(generic.copywriting.comments[0]);
      used.add('copywriting'); continue;
    }
    const cwHit = CW_RULES.find(([re]) => re.test(text));
    const cwList = cwHit ? generic.copywriting?.[cwHit[1]] : null;
    if (Array.isArray(cwList) && cwList.length) { params[f.key] = isArr(f) ? cwList.slice(0, 1) : String(cwList[0]); used.add('copywriting'); continue; }
    if (f.options?.length && isBlank(params[f.key])) params[f.key] = f.options[0].value;
  }

  // 文件导入已填充时，不自动并填可选的单个目标文本框（避免二选一冲突）。
  if (fields.some((f) => f.type.toLowerCase() === 'file-picker' && !isBlank(params[f.key]))) {
    for (const f of fields) {
      if (
        !f.required &&
        f.type.toLowerCase() === 'text' &&
        /^(wechat|wx_?id|remark)$/i.test(f.key) &&
        !Object.hasOwn(ovrParams, f.key)
      ) {
        delete params[f.key];
      }
    }
  }
  // 区间一致性保护：maxIntervalSec 不得小于 minIntervalSec。
  if (params.minIntervalSec !== undefined && params.maxIntervalSec !== undefined
    && Number.isFinite(Number(params.minIntervalSec)) && Number.isFinite(Number(params.maxIntervalSec))
    && Number(params.maxIntervalSec) < Number(params.minIntervalSec)) {
    params.maxIntervalSec = Number(params.minIntervalSec);
  }

  if (ovr.mode === 'negative' && (!ovr.params || pinnedSource)) {
    const hasMoments = fields.some((f) => f.type.toLowerCase() === 'wechat-moments');
    if (!hasMoments) {
      const candidates = fields.filter((f) => !SKIP_TYPES.has(f.type.toLowerCase()) && f.required
        && (!pinnedSource || (!taskPickers.includes(f) && !/^source_?mode$/i.test(f.key) && !Object.hasOwn(ovrParams, f.key)))
        && isActive(f, params, defaults, ovrParams));
      const req = candidates.find((f) => f.type.toLowerCase() !== 'tabs') ?? candidates[0];
      if (req) params[req.key] = isNum(req.type) ? (req.max !== undefined ? req.max + 1 : req.min !== undefined ? req.min - 1 : -1) : isArr(req) ? [] : '';
      else if (pinnedSource && !missing.has('task_result')) {
        missing.set('task_result', { type: 'task_result', producer: { label: '指定互动目标后无其他必填项可构造负例，已阻止重复互动' } });
      }
    }
  }
  for (const f of fields) {
    if (!isActive(f, params, defaults, ovrParams) && !Object.hasOwn(ovrParams, f.key)) delete params[f.key];
  }
  if (ovr.mode !== 'negative') {
    const textTypeKeys = new Set<string>();
    const rawMultiple = new Map<string, boolean>();
    const scanForm = (nodes: Record<string, any>[]) => {
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        if (typeof node.key === 'string' && node.multiple === true) rawMultiple.set(node.key, true);
        if (Array.isArray(node.children)) scanForm(node.children);
      }
    };
    scanForm(opts.rawForm);
    for (const f of fields) {
      const t = f.type.toLowerCase();
      if (
        ['radio', 'radio-group', 'tabs', 'select-month', 'hidden'].includes(t) ||
        (t === 'select' && !rawMultiple.get(f.key))
      ) {
        textTypeKeys.add(f.key);
      }
    }
    if (Array.isArray(opts.inputSchema)) {
      for (const def of opts.inputSchema) {
        if (
          def &&
          typeof def === 'object' &&
          typeof def.key === 'string' &&
          (def.type === 'text' || def.type === 'textarea')
        ) {
          textTypeKeys.add(def.key);
        }
      }
    }
    Object.assign(params, ovrParams);
    for (const k of textTypeKeys) {
      if (Object.hasOwn(params, k)) {
        const v = params[k];
        if (typeof v === 'number' || typeof v === 'boolean') params[k] = String(v);
      }
    }
  } else {
    Object.assign(params, ovrParams);
  }
  const unfilledRequired: string[] = [];
  if (ovr.mode !== 'negative') {
    for (const f of fields) {
      const fType = f.type.toLowerCase();
      if (fType === 'tabs' || SKIP_TYPES.has(fType)) continue;
      if (!isActive(f, params, defaults, ovrParams)) continue;
      if (f.required && isBlank(params[f.key])) unfilledRequired.push(`${f.label}（${f.key}）`);
    }
  }
  return { params, usedArtifacts: [...used], missingArtifacts: [...missing.values()], generatedFiles, branches: [...new Set(branches)], unfilledRequired };
}

export function deriveTestCases(opts: {
  root: string;
  runId: string;
  skillId: string;
  device: 'local' | 'test-pc';
  environment: 'dev' | 'test';
  rawForm: Record<string, any>[];
  inputSchema?: Record<string, any>[];
  baseOverrides?: AutoFillOverrides;
  onlyBaseline?: boolean;
}): DerivedTestCase[] {
  const baseOvr: AutoFillOverrides = { ...(opts.baseOverrides ?? {}) };
  const cases: DerivedTestCase[] = [];
  const fields = parseLiveForm(opts.rawForm);

  // 1. 主路径基线用例。
  const baselineFilled = fillParamsFromPool({
    root: opts.root,
    runId: `${opts.runId}-baseline`,
    skillId: opts.skillId,
    device: opts.device,
    environment: opts.environment,
    rawForm: opts.rawForm,
    inputSchema: opts.inputSchema,
    overrides: baseOvr,
  });
  cases.push({
    id: 'baseline',
    label: '主路径基线',
    kind: 'baseline',
    overrides: baseOvr,
    filled: baselineFilled,
  });
  if (opts.onlyBaseline) return cases;

  // 非监控/非互动技能的去重开关按实时表单生成对照；radio 仅限视频号避免抖音/小红书多筛选组合爆炸。
  if (!/monitor|action/.test(opts.skillId)) {
    for (const f of fields) {
      const values = f.type === 'radio' && opts.skillId.startsWith('com.wanfan.sph-')
        ? f.options?.map(o => o.value)
        : f.type === 'switch' && /去重/.test(f.label)
          ? [true, false]
          : [];
      for (const value of values ?? []) {
        if (String(value) === String(baselineFilled.params[f.key])) continue;
        const id = 'branch-' + f.key + '-' + String(value);
        const overrides = {...baseOvr, params:{...baseOvr.params,[f.key]:value}};
        cases.push({id, kind:'branch', label:f.label+' · '+String(value), overrides,
          filled:fillParamsFromPool({...opts,runId:opts.runId+'-'+id,overrides})});
      }
    }
  }

  // 2. 基于 tabs 字段的分支对照用例（如 kwsNoType/kws_no_type、sourceMode/source_mode）。
  for (const f of fields) {
    if (f.type.toLowerCase() !== 'tabs' || !f.tabValues?.length) continue;
    const baseVal = baselineFilled.params[f.key] !== undefined ? String(baselineFilled.params[f.key]) : undefined;
    const isKwsNoTypeKey = /^kws_?no_?type$/i.test(f.key);
    const isSourceModeKey = /^source_?mode$/i.test(f.key);
    if (isSourceModeKey && (baseOvr.sourceUid || baseOvr.actionKey) && opts.skillId.endsWith('-action')) continue;
    for (const val of f.tabValues) {
      if (val === baseVal) continue;
      const id = `branch-${f.key}-${val}`;
      const brOvr: AutoFillOverrides = { ...baseOvr };
      if (isKwsNoTypeKey || isSourceModeKey) {
        if (brOvr.params && Object.hasOwn(brOvr.params, f.key)) {
          const rest = { ...brOvr.params };
          delete rest[f.key];
          brOvr.params = rest;
        }
        if (isKwsNoTypeKey) brOvr.kwsNoType = val;
        else brOvr.sourceMode = val;
      } else {
        brOvr.params = { ...(baseOvr.params ?? {}), [f.key]: val };
      }
      cases.push({
        id,
        label: `分支对照：${f.label}=${val}`,
        kind: 'branch',
        overrides: brOvr,
        filled: fillParamsFromPool({
          root: opts.root,
          runId: `${opts.runId}-${id}`,
          skillId: opts.skillId,
          device: opts.device,
          environment: opts.environment,
          rawForm: opts.rawForm,
          overrides: brOvr,
        }),
      });
    }
  }

  // 3. 若存在 user-activity-time，派生 1 组活跃时间过滤对照用例。
  const actField = fields.find((f) => f.type.toLowerCase() === 'user-activity-time');
  if (actField) {
    const id = `branch-${actField.key}-active7d`;
    const contrastParams: Record<string, unknown> = {
      ...(baseOvr.params ?? {}),
      [actField.key]: { active: '2', active_num: '7' },
    };
    if (fields.some((f) => f.key === 'dedupCustomer')) contrastParams.dedupCustomer = false;
    const actOvr: AutoFillOverrides = { ...baseOvr, params: contrastParams };
    cases.push({
      id,
      label: `对照：${actField.label}过滤（7天）`,
      kind: 'branch',
      overrides: actOvr,
      filled: fillParamsFromPool({
        root: opts.root,
        runId: `${opts.runId}-${id}`,
        skillId: opts.skillId,
        device: opts.device,
        environment: opts.environment,
        rawForm: opts.rawForm,
        overrides: actOvr,
      }),
    });
  }

  // 3b. 若存在 wechat-moments，基于原子拼料与实时表单选填控件派生对照（不写死剧本或压测）。
  if (fields.some((f) => f.type.toLowerCase() === 'wechat-moments')) {
    const mediaOvr: AutoFillOverrides = { ...baseOvr, momentsSpec: 'blank:1,order:1,img9:1,video:1' };
    cases.push({
      id: 'branch-moments-media',
      label: '媒体边界：无文案单图 + 3图序 + 9图 + 单视频',
      kind: 'branch',
      overrides: mediaOvr,
      filled: fillParamsFromPool({
        root: opts.root,
        runId: `${opts.runId}-branch-moments-media`,
        skillId: opts.skillId,
        device: opts.device,
        environment: opts.environment,
        rawForm: opts.rawForm,
        overrides: mediaOvr,
      }),
    });

    const activeAccounts = baseOvr.accounts?.length
      ? baseOvr.accounts
      : baseOvr.accountId
        ? [baseOvr.accountId]
        : [];
    const hasTags = fields.some((f) => f.type.toLowerCase() === 'wechat-tags');
    const hasContacts = fields.some((f) => f.type.toLowerCase() === 'wechat-contacts');
    if (hasTags || hasContacts) {
      const meta = pickWechatMeta(opts.root, activeAccounts);
      const optOvr: AutoFillOverrides = {
        ...baseOvr,
        momentsSpec: baseOvr.momentsSpec ?? 'text:1',
        ...(hasTags && meta.labels.length ? { hideTags: [meta.labels[0]] } : {}),
        ...(hasContacts && meta.friends.length ? { remindTags: [meta.friends[0]] } : {}),
      };
      if (optOvr.hideTags?.length || optOvr.remindTags?.length) {
        cases.push({
          id: 'branch-moments-optional',
          label: '选填对照：不给谁看标签 / 提醒谁看',
          kind: 'branch',
          overrides: optOvr,
          filled: fillParamsFromPool({
            root: opts.root,
            runId: `${opts.runId}-branch-moments-optional`,
            skillId: opts.skillId,
            device: opts.device,
            environment: opts.environment,
            rawForm: opts.rawForm,
            overrides: optOvr,
          }),
        });
      }
    }

    const multiPool = baseOvr.accountCount === undefined && baseOvr.availableAccounts?.length ? baseOvr.availableAccounts : baseOvr.accounts;
    if ((baseOvr.accountCount === undefined || baseOvr.accountCount === 2) && multiPool && multiPool.length >= 2) {
      const multiOvr: AutoFillOverrides = {
        ...baseOvr,
        accounts: multiPool.slice(0, 2),
        count: Math.min(baseOvr.count ?? 50, 50),
        momentsSpec: baseOvr.momentsSpec ?? 'text:1,img1:1',
      };
      cases.push({
        id: 'branch-accounts-multi',
        label: '多号矩阵对照：双号并发发布',
        kind: 'branch',
        overrides: multiOvr,
        filled: fillParamsFromPool({
          root: opts.root,
          runId: `${opts.runId}-branch-accounts-multi`,
          skillId: opts.skillId,
          device: opts.device,
          environment: opts.environment,
          rawForm: opts.rawForm,
          overrides: multiOvr,
        }),
      });
    }
  }

  // 4. 负向异常参数用例。
  const negOvr: AutoFillOverrides = { ...baseOvr, mode: 'negative' };
  cases.push({
    id: 'negative',
    label: '负向异常参数',
    kind: 'negative',
    overrides: negOvr,
    filled: fillParamsFromPool({
      root: opts.root,
      runId: `${opts.runId}-negative`,
      skillId: opts.skillId,
      device: opts.device,
      environment: opts.environment,
      rawForm: opts.rawForm,
      overrides: negOvr,
    }),
  });

  return cases;
}

function collectExpected(submitted: Record<string, any> | undefined, inc: RegExp, exc: RegExp): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(submitted ?? {})) {
    if (!inc.test(k) || exc.test(k)) continue;
    for (const item of [v].flat()) {
      if (typeof item === 'string') {
        for (const part of item.split(/[,;，；\n]/)) if (part.trim()) out.add(norm(part));
      } else if (item && typeof item === 'object' && norm(item.id)) out.add(norm(item.id));
    }
  }
  return out;
}

// INVALID_ARGUMENTS 也可能来自 MCP 封装或档案路由，需有明确的业务校验依据。
function parameterRefusal(input: GenericVerifyInput): boolean {
  const reason = `${input.errorCode ?? ''} ${input.errorMessage ?? ''}`;
  if (input.rejectedBy === 'mcp' ||
      /网络|超时|断开|断线|断连|连接失败|不可用|未连接|未登录|未就绪|浏览器档案|未授权|未购买|未安装|network|time[ _-]?out|timed out|disconnect|connection|unavailable|offline|econn|socket|client_read_failed|login_required|not_purchased|skill_not_ready|profile_required/i.test(reason)) return false;
  return /(?:参数|字段|输入|业务规则|表单).{0,20}(?:无效|非法|错误|不合法|不正确|不符合|校验失败|校验不通过|拒绝|超出|缺失|需要有效)|必填|不能为空|不能[大小]于|必须为|请(?:至少|完整)?(?:填写|选择|输入)|(?:每项|总长度)最多|缺少(?:必选|必要)?(?:参数|字段)|(?:invalid|missing)[ _-](?:params?|parameters?|input|field)|(?:validation|business[ _-]rule)[ _-](?:failed|error|violation)|(?:field|parameter).{0,40}(?:required|out of range|must be)/i.test(reason);
}

export function genericVerify(input: GenericVerifyInput): {
  verdict: 'PASS' | 'FAIL' | 'UNVERIFIED'; summary: string;
  checks: Array<{ name: string; ok: boolean | null; detail: string }>;
  issues: string[]; missingEvidence: string[];
} {
  const checks: Array<{ name: string; ok: boolean | null; detail: string }> = [];
  const issues: string[] = [], missingEvidence: string[] = [];
  const terminal = (input.terminal ?? '').toLowerCase();
  const push = (name: string, ok: boolean | null, detail: string, kind?: 'issue' | 'miss') => {
    if (kind === 'issue') issues.push(detail); else if (kind === 'miss') missingEvidence.push(detail);
    checks.push({ name, ok, detail });
  };

  const firstPageBound = input.expectedGeneration === undefined
    && Number.isSafeInteger(input.actualGeneration) && input.actualGeneration! >= 0
    && Object.values(input.rows ?? {}).some(Array.isArray);
  const monitorRunningOk = input.monitorRunning === true
    && terminal === 'running' && input.mode !== 'negative'
    && Boolean(input.taskUid) && !input.rejected
    && (input.expectedGeneration === undefined || input.expectedGeneration === input.actualGeneration)
    && !input.errorMessage?.trim();

  const rejected = input.rejected || terminal === 'rejected';
  if (!input.taskUid && !rejected) push('轮次与身份一致', null, '缺少任务编号，无法核对执行身份', 'miss');
  else if (input.expectedGeneration !== undefined && input.actualGeneration !== undefined && input.expectedGeneration !== input.actualGeneration) push('轮次与身份一致', false, `轮次代次不一致（预期第 ${input.expectedGeneration} 代，实际第 ${input.actualGeneration} 代）`, 'issue');
  else if (firstPageBound) push('轮次与身份一致', true, '首轮任务已按实际代次核对结果页');
  else if ((input.expectedGeneration !== undefined) !== (input.actualGeneration !== undefined)) push('轮次与身份一致', null, '缺少预期或实际轮次代次', 'miss');
  else push('轮次与身份一致', true, rejected && !input.taskUid ? '请求已拦截，无需任务编号' : '任务编号与轮次代次一致');

  const negDone = input.mode === 'negative' && (rejected || terminal === 'failed');
  if (input.mode === 'negative') {
    if (terminal === 'completed') push('负向边界核对', false, '异常参数未被拦截，任务被静默放行并显示完成', 'issue');
    else if (negDone && parameterRefusal(input)) push('负向边界核对', true, '已确认客户端因业务规则或参数校验拒绝请求');
    else if (negDone) push('负向边界核对', null, '失败或拒绝回执未能证明异常参数被业务校验拦截', 'miss');
    else push('负向边界核对', null, '缺少负向用例的最终终态', 'miss');
  } else push('负向边界核对', null, '正向用例，不适用拦截校验');

  const hasRows = Object.values(input.rows ?? {}).some((a) => Array.isArray(a) && a.some(row => row && Object.keys(row).length));
  const awaitingEvent = monitorRunningOk && !hasRows;
  const eventPending = '监控任务已正常启动并持续运行，事件触发结果待核实';
  if (awaitingEvent) {
    push('真假成功核对', null, eventPending, 'miss');
  } else if (terminal === 'completed' && input.mode !== 'negative' && (input.monitorRunning || /-monitor(?:-|$)/.test(input.skillId))) {
    push('真假成功核对', null, '监控任务已结束，无法确认仍在运行', 'miss');
  } else if (terminal === 'completed' || monitorRunningOk) {
    const bad: string[] = [];
    if (input.errorMessage?.trim()) bad.push('任务显示已完成，但仍带有错误信息');
    for (const fp of input.exportedFiles ?? []) {
      try { const st = statSync(fp); if (!st.isFile() || st.size === 0) bad.push('导出的结果文件为空或不是普通文件'); }
      catch { bad.push('导出的结果文件不存在'); }
    }
    const entries = input.counts ? Object.entries(input.counts) : [];
    if (entries.length) {
      const okP = entries.filter(([k]) => /success|passed|ok|added|sent|matched|saved|collected|valid/i.test(k));
      const failP = entries.filter(([k]) => /fail|error|invalid|rejected/i.test(k));
      if (entries.every(([, v]) => Number(v) === 0)) bad.push('任务显示已完成，但所有结果计数均为 0');
      else if (okP.length && okP.every(([, v]) => Number(v) === 0) && failP.some(([, v]) => Number(v) > 0)) bad.push('任务显示已完成，但成功数为 0 且存在失败记录');
    }
    const hasFiles = Boolean(input.exportedFiles?.length);
    if (bad.length) { issues.push(...bad); checks.push({ name: '真假成功核对', ok: false, detail: bad.join('；') }); }
    else if (!entries.length && !hasRows && !hasFiles) push('真假成功核对', null, '缺少结果计数、明细行或导出文件，无法确认非空成功', 'miss');
    else push('真假成功核对', true, monitorRunningOk ? '监控运行中，已取得结果明细' : '任务完成状态与实际结果一致');
  } else if (negDone) push('真假成功核对', true, '负向用例未出现假成功');
  else if (!terminal) push('真假成功核对', null, '缺少任务终态，无法核对真假成功', 'miss');
  else if (['failed', 'error', 'rejected'].includes(terminal)) push('真假成功核对', false, '正向任务未完成，实际执行失败或被拒绝', 'issue');
  else push('真假成功核对', null, `当前终态为 ${terminal}，尚未进入完成态`, 'miss');

  const oos = new Set<string>();
  const social = /(?:dy|xhs)-/.test(input.skillId) || input.skillId === 'com.douyin.video-comment';
  for (const s of SCOPE_RULES) {
    // 视频号的作者主页、作品和评论者各自有独立身份，不能互相比对。
    if (input.skillId.startsWith('com.wanfan.sph-') && s.label === '链接对象') continue;
    if (social && s.label === '微信目标') continue;
    const exp = collectExpected(input.submittedParams, s.inc, s.exc);
    if (!exp.size) continue;
    for (const [table, rows] of Object.entries(input.rows ?? {})) {
      if (!Array.isArray(rows)) continue;
      let cols = s.cols;
      if (social && s.label === '链接对象') {
        // 作品表的 comment 可能是评论数。按表用途区分发布者主页、评论者主页与作品链接。
        if (input.skillId.endsWith('-author')) {
          if (/comment|custom/i.test(table)) continue;
          cols = ['author_url', 'authorUrl'];
        } else if (input.skillId.endsWith('-action')) {
          cols = ['target_url'];
        } else {
          cols = ['video_url', 'videoUrl', 'note_url', 'noteUrl', 'work_url', 'url', 'link'];
        }
      }
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        for (const col of cols) {
          const val = row[col];
          if (val != null && String(val).trim() !== '' && !exp.has(norm(val))) oos.add(`${s.label}出现越界值`);
        }
      }
    }
  }
  if (oos.size) push('目标归属一致', false, `结果对象超出提交范围（${[...oos].join('、')}）`, 'issue');
  else push('目标归属一致', true, '结果对象与提交目标一致或无越界记录');
  const verdict: 'PASS' | 'FAIL' | 'UNVERIFIED' = checks.some((c) => c.ok === false) ? 'FAIL' : missingEvidence.length ? 'UNVERIFIED' : 'PASS';
  const label = verdict === 'PASS' ? '通过' : verdict === 'FAIL' ? '不通过' : '暂未核实';
  const tail = verdict === 'FAIL' ? `，发现 ${issues.length} 项问题` : verdict === 'UNVERIFIED' ? `，尚缺 ${missingEvidence.length} 项证据` : '，四项核对均满足';
  return { verdict, summary: `【${label}】${input.skillName || input.skillId}（执行端：${input.host}）${tail}。`, checks, issues: [...new Set(issues)], missingEvidence: [...new Set(missingEvidence)] };
}

const SOCIAL_RESULT_TABLES = ['custom', 'comments', 'author', 'authors', 'users', 'interactions', 'xhs_author_comments', 'xhs_video_comments', 'xhs_actions'];
const ACTION_RECEIPT_KEYS: Record<SocialActionKind, string[]> = {
  like: ['is_digg', 'is_liked'],
  follow: ['is_follow', 'is_followed'],
  comment: ['is_comment', 'is_commented'],
  msg: ['is_msg', 'is_messaged'],
};
const isTruthyFlag = (v: unknown) => v === true || v === 1 || ['1', '是', '成功'].includes(norm(v));

// 对齐 worker3-store/source_tasks.rs：选择键由规范化后的目标链接生成，未必等于用户 ID。
export function matchesActionTarget(row: Record<string, any>, actionKey: string): boolean {
  const key = actionKey.trim();
  if (!key) return false;
  const ids = [row.user_id, row.unique_id, row.user_key, row.author_id, row.sec_uid, row.uid];
  if (ids.some((v) => String(v ?? '').trim() === key)) return true;
  for (const value of [row.target_url, row.author_url]) {
    const link = String(value ?? '').trim();
    if (!link) continue;
    if (link === key) return true;
    const sph = link.match(/^https:\/\/channels\.weixin\.qq\.com\/web\/pages\/profile\?([^#]*)/);
    const name = sph?.[1].split('&').find((p) => p.startsWith('username='))?.slice(9);
    if (sph && !name) continue;
    const clean = name ? 'https://channels.weixin.qq.com/web/pages/profile?username=' + name
      : link.split(/[?#]/)[0].replace(/^https:\/\/[^/]+/i, host => host.toLowerCase());
    const xhs = clean.match(/^https:\/\/(?:www\.)?xiaohongshu\.com\/user\/profile\/([a-f0-9]{24})\/?$/i);
    const url = xhs ? 'https://www.xiaohongshu.com/user/profile/' + xhs[1].toLowerCase() : clean;
    const id = name ?? url.match(/\/(?:user(?:\/profile)?|video|article|note)\/([^/]+)\/?$/)?.[1];
    if (id === key || url === key || createHash('sha256').update(JSON.stringify(['item', url])).digest('hex') === key) return true;
  }
  return false;
}

// 结果链接可能只是提交值的回显，独立核对采集 ID 与评论归属。
function checkXhsNotes(params: Record<string, any>, tables: Record<string, unknown[]>, failures: string[]) {
  const raw = params.video_urls ?? params.videoUrl ?? params.targetUrls;
  const links = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,，]+/).filter(Boolean);
  const targets = new Set(links.map(v => xhsLinkId(v)));
  const explicit = targets.size && !targets.has(undefined);
  const notes = new Set<string>();
  for (const row of (tables.xhs_video_notes ?? []) as Record<string, any>[]) {
    const id = norm(row?.note_id);
    const urlId = xhsLinkId(row?.url ?? row?.note_url);
    if (id) notes.add(id);
    if (id && urlId && id !== urlId) failures.push('结果链接与采集笔记 ID 不一致');
    else if (explicit && id && !targets.has(id)) failures.push('采集笔记 ID 超出提交范围');
  }
  for (const row of (tables.xhs_video_comments ?? []) as Record<string, any>[]) {
    const id = norm(row?.note_id);
    if (id && (notes.size ? !notes.has(id) : explicit && !targets.has(id)))
      failures.push('评论所属笔记与目标或采集结果不一致');
    const text = String(row?.content ?? row?.comment ?? '');
    // 仅在提取值只出现在技术短语中、且没有明确留号上下文时判异常。
    const handle = norm(row?.wechat);
    if (row?.matched_word !== '微信号线索' || !/^[a-z]{6,20}$/.test(handle) ||
        /微信|微[信号]|加我|wechat|\bvx\b/i.test(text)) continue;
    const phrases = /\bAI\s+([a-z]+)\b/gi;
    if ([...text.matchAll(phrases)].some(m => norm(m[1]) === handle) &&
        !norm(text.replace(phrases, '')).includes(handle))
      failures.push('把 AI 技术短语中的英文单词误识别为微信号');
  }
}

export function checkSocialOutcome(input: {
  skillId: string;
  params: Record<string, any>;
  tables: Record<string, unknown[]>;
  actionKey?: string;
}): { failures: string[] } {
  const failures: string[] = [];
  const commentTable = /(?:dy-|douyin\.)video-comment$/.test(input.skillId) ? 'videos'
    : input.skillId.endsWith('xhs-keyword-comment') ? 'video' : undefined;
  if (commentTable) {
    const records = input.tables?.[commentTable];
    if (Array.isArray(records) && !records.some((r: any) => isTruthyFlag(r?.status) || norm(r?.status) === 'success')) {
      failures.push('评论助手没有成功发布的记录');
    }
  }
  const rows = SOCIAL_RESULT_TABLES.flatMap((t) => (Array.isArray(input.tables?.[t]) ? input.tables[t] : []))
    .filter((r): r is Record<string, any> => Boolean(r && typeof r === 'object'));
  if (input.skillId.endsWith('xhs-video')) checkXhsNotes(input.params, input.tables, failures);
  if (!rows.length) return { failures: [...new Set(failures)] };

  const isAction = /action/i.test(input.skillId);
  const isMonitor = /monitor/i.test(input.skillId);
  const target = Number(input.params.end_num ?? input.params.targetCount ?? input.params.target_count);
  const authorKey = (r: Record<string, any>) => xhsLinkId(r.author_url, true) || norm(r.user_id || r.author_id || r.uid);
  const xhsAuthors = input.skillId.endsWith('xhs-keyword-author');
  const count = xhsAuthors ? new Set(rows.map(authorKey).filter(Boolean)).size : rows.length;
  if (!isAction && !isMonitor && Number.isFinite(target) && target > 0 && count > target) {
    failures.push(xhsAuthors ? '独立作者数超过目标（' + count + '/' + target + '）' : '本轮入库数超过目标');
  }

  const rawKws = input.params.kw ?? input.params.keywords;
  if (Array.isArray(rawKws) && rawKws.length) {
    const allowed = new Set(rawKws.map((k) => norm(k)).filter(Boolean));
    if (rows.some((r) => {
      const kw = r.kw_text ?? r.keyword;
      return kw != null && String(kw).trim() !== '' && !allowed.has(norm(kw));
    })) {
      failures.push('结果关键词超出输入范围');
    }
  }

  const dedupOn = input.params.is_repeat === true || input.params.isRepeat === true || input.params.dedupCustomer === true;
  if (dedupOn && /keyword-(author|user)/i.test(input.skillId)) {
    const seen = new Set<string>();
    for (const r of rows) {
      const id = xhsAuthors ? authorKey(r) : String(r.user_id || r.unique_id || r.user_key || r.uid || r.author_url || '').trim();
      if (!id) continue;
      if (seen.has(id)) {
        failures.push('开启去重后仍出现重复用户');
        break;
      }
      seen.add(id);
    }
  }

  // 视频号将 is_msg 用于评论，动作回执由 checkSph 根据实际表单核对。
  if (isAction && !input.skillId.endsWith('sph-action')) {
    const disabled = new Set<SocialActionKind>();
    for (const [k, v] of Object.entries(input.params)) {
      if (v !== false) continue;
      const act = detectActionKind({ key: k, label: '' });
      if (act) disabled.add(act);
    }
    const violated: string[] = [];
    for (const act of disabled) {
      if (rows.some((r) => ACTION_RECEIPT_KEYS[act].some((rk) => isTruthyFlag(r[rk])))) {
        violated.push(act);
      }
    }
    if (violated.length) failures.push(`未开启的互动动作被越界执行（${violated.join('、')}）`);
  }
  if (isAction && input.actionKey) {
    const hasWrongTarget = rows.some((r) => {
      if (input.skillId.endsWith('sph-action') && !(r.user_id || r.unique_id || r.user_key || r.uid || r.author_url || r.target_url)) return false;
      return !matchesActionTarget(r, input.actionKey!);
    });
    if (hasWrongTarget) failures.push('互动对象与指定目标不一致');
  }

  return { failures: [...new Set(failures)] };
}
