// 其他平台（抖音/小红书/视频号）自动备数：共享词表与过滤词、授权目标池、任务结果复用、导入文件与素材校验。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getRecipe, WORKBOOK_TEMPLATES, type SkillRecipe } from './catalog.ts';
import { assertPrivateOutput, safeBasename } from './files.ts';
import {
  matchMedia,
  readAdocTagFile,
  resolveAssetRef,
  resolveCopyText,
  resolveTemplateRef,
  type MaterialContext,
} from './materials.ts';
import { resolvePython, writeCsv, writeWorkbook } from './workbooks.ts';
import { privateRunDir, resolveRunId, newWechatState, type WechatRuntimeState } from './wechat.ts';
import { selectSourceTask, TaskResultPool } from './task-results.ts';
import type {
  AssetRef,
  DataPrepContract,
  DataPrepRequest,
  DataSourceRef,
  FileRef,
  MissingReason,
  Platform,
  SocialEntity,
} from './types.ts';

function addMissing(state: { missing: MissingReason[] }, code: string, message: string, opts: { required?: boolean; blocking?: boolean; slot?: string; detail?: Record<string, unknown> } = {}): void {
  state.missing.push({ code, message, required: opts.required !== false, blocking: opts.blocking ?? opts.required !== false, slot: opts.slot, detail: opts.detail });
}

const KEYWORD_TAG_RE = /^[a-z][a-z0-9-]+$/;

function splitCsvLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function dedupStrings(arr: string[]): string[] {
  return [...new Set(arr.map((s) => s.trim()).filter(Boolean))];
}

function filterTagKind(tag: string): 'intent' | 'blockComment' | 'blockName' | 'block' | 'region' | 'other' {
  if (tag.startsWith('intent')) return 'intent';
  if (tag.startsWith('block-name')) return 'blockName';
  if (tag.startsWith('block-')) return 'blockComment';
  if (tag === 'content') return 'block';
  if (tag === 'region') return 'region';
  if (tag === 'name') return 'blockName';
  return 'other';
}

type KeywordResult = {
  tags: string[];
  values: string[];
};

function collectKeywords(
  request: DataPrepRequest,
  ctx: MaterialContext,
  state: WechatRuntimeState,
  recipe: SkillRecipe,
  resolvedRefs: Map<string, { adoc?: { items: string[]; raw: string; tables: string[][][] }; offlineOnly: boolean }>,
): KeywordResult {
  const fields = (request.provided?.fields || {}) as Record<string, unknown>;
  const ruleText = request.contract.dynamicBindings.map((b) => b.selectionRule).join(' ') + ' ' + (request.contract.dataPrerequisites || []).join(' ');
  const tags: string[] = [];
  // 1) 契约中已声明的关键词素材标签
  for (const ref of request.contract.assetRefs) {
    if (ref.path === 'common/keywords.adoc' && ref.tag) tags.push(ref.tag);
  }
  // 2) 显式字段或选择规则
  const industryRaw = fields.industry ?? fields.industryTag;
  const industry = Array.isArray(industryRaw) ? industryRaw.map(String) : typeof industryRaw === 'string' ? [industryRaw] : [];
  for (const t of industry) tags.push(t);
  const featureRaw = fields.feature ?? fields.featureTags;
  const features = Array.isArray(featureRaw) ? featureRaw.map(String) : typeof featureRaw === 'string' ? [featureRaw] : [];
  for (const t of features) tags.push(t);
  for (const m of ruleText.matchAll(/(?:industry|行业(?:标签)?|feature|特征(?:标签)?)\s*[=:：]\s*([a-z][a-z0-9-]+)/gi)) tags.push(m[1]);
  // 3) 配方默认标签
  if (!tags.length) {
    for (const need of recipe.materialNeeds || []) {
      if (need.kind === 'keywords' && need.tags) tags.push(...need.tags);
    }
  }
  const uniqueTags = dedupStrings(tags);
  const values: string[] = [];
  const ruleKeywords = fields.keywords;
  if (Array.isArray(ruleKeywords)) values.push(...ruleKeywords.map(String));
  for (const tag of uniqueTags) {
    if (!KEYWORD_TAG_RE.test(tag)) {
      addMissing(state, 'KEYWORD_TAG_INVALID', '非法关键词标签: ' + tag, { detail: { tag } });
      continue;
    }
    const cacheKey = 'wanxiang-qa-assets|common/keywords.adoc|' + tag;
    let entry = resolvedRefs.get(cacheKey);
    if (!entry) {
      const read = readAdocTagFile(ctx.roots.assetsRoot, 'common/keywords.adoc', tag);
      if (!read.ok || !read.parsed) {
        addMissing(state, 'KEYWORD_TAG_MISSING', '共享词表缺少标签 tag::' + tag + '[]（common/keywords.adoc）', { detail: { tag } });
        continue;
      }
      const ref: AssetRef = { repo: 'wanxiang-qa-assets', path: 'common/keywords.adoc', tag, usage: 'keywords' };
      const resolved = resolveAssetRef(ref, ctx);
      if (resolved.ok) {
        state.sources.push(resolved.asset.file.source);
        state.files.push(resolved.asset.file);
      }
      entry = { adoc: read.parsed, offlineOnly: false };
      resolvedRefs.set(cacheKey, entry);
      resolvedRefs.set(ref.path + '#' + tag, entry);
    }
    values.push(...(entry.adoc?.items || []));
  }
  const deduped = dedupStrings(values);
  if (!deduped.length) {
    const required = (recipe.materialNeeds || []).some((n) => n.kind === 'keywords' && n.required);
    if (required) addMissing(state, 'KEYWORDS_EMPTY', '没有取得可用的行业检索词（请检查 assetRefs/fields.industry 或共享词表）');
  }
  return { tags: uniqueTags, values: deduped };
}

function collectFilters(
  request: DataPrepRequest,
  ctx: MaterialContext,
  state: WechatRuntimeState,
  recipe: SkillRecipe,
  resolvedRefs: Map<string, { adoc?: { items: string[]; raw: string; tables: string[][][] }; offlineOnly: boolean }>,
): { intent: string[]; block: string[]; blockComment: string[]; blockName: string[]; region: string[]; sources: string[] } {
  const fields = (request.provided?.fields || {}) as Record<string, unknown>;
  const tags: string[] = [];
  for (const ref of request.contract.assetRefs) {
    if (ref.path === 'common/filters.adoc' && ref.tag) tags.push(ref.tag);
  }
  if (!tags.length) {
    for (const need of recipe.materialNeeds || []) {
      if (need.kind === 'filters' && need.tags) tags.push(...need.tags);
    }
  }
  const intent: string[] = [];
  const block: string[] = [];
  const blockComment: string[] = [];
  const blockName: string[] = [];
  const region: string[] = [];
  const sources: string[] = [];
  for (const tag of dedupStrings(tags)) {
    const cacheKey = 'wanxiang-qa-assets|common/filters.adoc|' + tag;
    let entry = resolvedRefs.get(cacheKey);
    if (!entry) {
      const read = readAdocTagFile(ctx.roots.assetsRoot, 'common/filters.adoc', tag);
      if (!read.ok || !read.parsed) {
        addMissing(state, 'FILTER_TAG_MISSING', '共享过滤词缺少标签 tag::' + tag + '[]（common/filters.adoc）', { detail: { tag } });
        continue;
      }
      const resolved = resolveAssetRef({ repo: 'wanxiang-qa-assets', path: 'common/filters.adoc', tag, usage: 'filters' }, ctx);
      if (resolved.ok) {
        state.sources.push(resolved.asset.file.source);
        state.files.push(resolved.asset.file);
      }
      entry = { adoc: read.parsed, offlineOnly: false };
      resolvedRefs.set(cacheKey, entry);
      resolvedRefs.set('common/filters.adoc#' + tag, entry);
    }
    const kind = filterTagKind(tag);
    const items = entry.adoc?.items || [];
    if (kind === 'intent') intent.push(...items);
    else if (kind === 'blockComment') blockComment.push(...items);
    else if (kind === 'blockName') blockName.push(...items);
    else if (kind === 'block') block.push(...items);
    else if (kind === 'region') region.push(...items);
    else block.push(...items);
    sources.push('common/filters.adoc#' + tag);
  }
  // 显式提供的覆盖值优先用于组合
  const overrideArr = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v.trim()] : undefined);
  const out = {
    intent: dedupStrings(overrideArr(fields.intentKeywords) || intent),
    block: dedupStrings(overrideArr(fields.blockKeywords) || block),
    blockComment: dedupStrings(overrideArr(fields.blockCommentKeywords) || blockComment),
    blockName: dedupStrings(overrideArr(fields.blockNameKeywords) || blockName),
    region: dedupStrings(overrideArr(fields.ipList) || region),
    sources,
  };
  if (!out.block.length && !out.blockComment.length && !out.blockName.length && /屏蔽/.test(request.contract.dynamicBindings.map((b) => b.selectionRule).join(' '))) {
    // 规则要求屏蔽词但共享标签为空时给出提示（不阻塞普通场景）
    state.warnings.push('选择规则提到屏蔽词，但未取得过滤词内容；请检查 common/filters.adoc 标签');
  }
  return out;
}

function normalizeTarget(raw: unknown, platform: Platform, defaultKind: SocialEntity['kind']): SocialEntity | undefined {
  if (typeof raw === 'string') {
    const v = raw.trim();
    if (!v) return undefined;
    return { kind: defaultKind, platform, id: v, url: v };
  }
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const kind = ['author', 'work', 'user', 'comment', 'item'].includes(String(r.kind)) ? (String(r.kind) as SocialEntity['kind']) : defaultKind;
  const url = String(r.url ?? (kind === 'author' ? r.authorUrl : r.workUrl) ?? r.author_url ?? r.video_url ?? r.note_url ?? '').trim();
  const id = String(r.id ?? r.item_key ?? r.key ?? url).trim();
  if (!id && !url) return undefined;
  return {
    kind,
    platform,
    id: id || url,
    url: url || undefined,
    authorUrl: typeof r.authorUrl === 'string' ? r.authorUrl : undefined,
    authorId: typeof r.authorId === 'string' ? r.authorId : undefined,
    workUrl: typeof r.workUrl === 'string' ? r.workUrl : undefined,
    nickname: typeof r.nickname === 'string' ? r.nickname : undefined,
    title: typeof r.title === 'string' ? r.title : undefined,
    code: undefined,
    commentCount: typeof r.commentCount === 'number' ? r.commentCount : undefined,
    hasComments: typeof r.hasComments === 'boolean' ? r.hasComments : undefined,
    raw: { ...(r.raw && typeof r.raw === 'object' ? (r.raw as Record<string, unknown>) : {}), ...r, offlineOnly: r.offlineOnly === true },
  } as SocialEntity;
}

function loadSharedTargets(ctx: MaterialContext, state: WechatRuntimeState, platform: Platform, kind: SocialEntity['kind'], variantMode: boolean): SocialEntity[] {
  const specs: Array<{ path: string; tags: string[] }> =
    platform === 'dy'
      ? [{ path: 'douyin/targets.adoc', tags: [kind === 'author' ? 'authors' : 'works'] }]
      : platform === 'xhs'
        ? [{ path: 'xiaohongshu/targets.adoc', tags: [kind === 'author' ? 'authors' : 'notes'] }]
        : platform === 'sph'
          ? [{ path: 'shipinhao/targets.adoc', tags: [kind === 'author' ? 'authors' : 'works'] }]
          : [];
  const out: SocialEntity[] = [];
  for (const spec of specs) {
    for (const tag of spec.tags) {
      const read = readAdocTagFile(ctx.roots.assetsRoot, spec.path, tag);
      if (!read.ok || !read.parsed) {
        addMissing(state, 'ASSET_TAG_MISSING', '共享目标清单缺少标签 tag::' + tag + '[]（' + spec.path + '）', { detail: { path: spec.path, tag } });
        continue;
      }
      const resolved = resolveAssetRef({ repo: 'wanxiang-qa-assets', path: spec.path, tag, usage: 'targets' }, ctx);
      if (resolved.ok) {
        state.sources.push(resolved.asset.file.source);
        state.files.push(resolved.asset.file);
      }
      for (const item of read.parsed.items) out.push({ kind, platform, id: item, url: item, raw: { offlineOnly: false } });
    }
  }
  // 异常/边界：补充 abnormal 表
  if (variantMode && (platform === 'dy' || platform === 'xhs')) {
    const abnormalPath = platform === 'dy' ? 'douyin/targets.adoc' : 'xiaohongshu/targets.adoc';
    const read = readAdocTagFile(ctx.roots.assetsRoot, abnormalPath, 'abnormal');
    if (read.ok && read.parsed) {
      for (const table of read.parsed.tables) {
        const header = table[0] || [];
        const inputCol = Math.max(0, header.findIndex((h) => /输入|值/.test(h)));
        for (const row of table.slice(1)) {
          const val = (row[inputCol] || row[1] || '').trim();
          if (!val) continue;
          out.push({ kind, platform, id: val, url: val, raw: { offlineOnly: false, abnormal: true } });
        }
      }
      const resolved = resolveAssetRef({ repo: 'wanxiang-qa-assets', path: abnormalPath, tag: 'abnormal', usage: 'offline-prototype' }, ctx);
      if (resolved.ok) {
        state.sources.push(resolved.asset.file.source);
        state.files.push(resolved.asset.file);
      }
    }
  }
  return out;
}

type TargetSelection = {
  entities: SocialEntity[];
  sourceLabel: string;
  totalCandidates: number;
  duplicatesRemoved: number;
  distinctAuthors: number;
  usedTaskUids: string[];
};

function parseTargetRule(ruleText: string, kind: SocialEntity['kind'], fields: Record<string, unknown>) {
  const flags = {
    multiAuthor: /多个作者|不同作者|多作者|多博主|不同博主|多个博主/.test(ruleText),
    hasComments: /有评论/.test(ruleText) && !/无评论/.test(ruleText),
    noComments: /无评论|零评论/.test(ruleText),
    topped: /有置顶/.test(ruleText) && !/无置顶/.test(ruleText),
    noTopped: /无置顶/.test(ruleText),
    expired: /失效|过期|已删除|不可见|expired|invalid/i.test(ruleText),
    mixedMedia: /视频.{0,4}图文|图文.{0,4}视频|混合类型/.test(ruleText),
    duplicate: /重复|duplicate/i.test(ruleText),
    variants: /变体|长短链|分享口令|格式/.test(ruleText),
    keepOrder: /保持顺序|按顺序|变体/.test(ruleText) || fields.keepOrder === true,
  };
  let minTargets = 1;
  const explicitMin = fields.minTargets ?? fields.targetInputCount ?? fields.contactCount;
  if (typeof explicitMin === 'number' && Number.isInteger(explicitMin) && explicitMin > 0) minTargets = explicitMin;
  for (const m of ruleText.matchAll(/(?:count|minTargets)\s*>=\s*(\d+)/gi)) minTargets = Math.max(minTargets, Number(m[1]));
  for (const m of ruleText.matchAll(/(?:至少|需要|取)\s*(\d+)\s*(?:个|条|位|名)?\s*(?:不同)?(?:作者|作品|笔记|视频|链接|目标|主页)/g)) minTargets = Math.max(minTargets, Number(m[1]));
  if (flags.multiAuthor) minTargets = Math.max(minTargets, 2);
  if (/多个(?:作品|链接|笔记|视频|目标)|不同(?:作品|笔记|目标)/.test(ruleText)) minTargets = Math.max(minTargets, 2);
  let maxTargets: number | undefined;
  const explicitMax = fields.maxTargets ?? fields.targetLimit;
  if (typeof explicitMax === 'number' && Number.isInteger(explicitMax) && explicitMax > 0) maxTargets = explicitMax;
  const maxCount = ruleText.match(/(?:count|maxTargets)\s*=\s*(\d+)/i);
  if (maxCount) maxTargets = Number(maxCount[1]);
  const minAuthors = flags.multiAuthor ? 2 : flags.mixedMedia ? 1 : 1;
  return { flags, minTargets, maxTargets, minAuthors };
}

function applyTargetSelection(candidates: SocialEntity[], ruleText: string, fields: Record<string, unknown>, kind: SocialEntity['kind']): { result: TargetSelection; missing: MissingReason[] } {
  const missing: MissingReason[] = [];
  const { flags, minTargets, maxTargets, minAuthors } = parseTargetRule(ruleText, kind, fields);
  const seen = new Set<string>();
  const duplicates: SocialEntity[] = [];
  const unique: SocialEntity[] = [];
  for (const e of candidates) {
    const key = (e.url || e.id).toLowerCase();
    if (seen.has(key)) {
      duplicates.push(e);
      continue;
    }
    seen.add(key);
    unique.push(e);
  }
  let pool = unique;
  let duplicatesRemoved = 0;
  if (fields.dedup === false) {
    // 明确提供的目标按原始顺序保留，避免合并重复测试输入。
    pool = candidates.slice();
    if (flags.duplicate && !duplicates.length && fields.includeDuplicate === true) pool.push(...unique.slice(0,1));
  } else if (flags.duplicate) {
    // 保留重复变体（最多保留原重复项 + 一个副本）
    pool = [...unique, ...duplicates.slice(0, Math.max(1, duplicates.length))];
    if (!duplicates.length && fields.includeDuplicate === true) {
      pool = [...unique, ...unique.slice(0, 1)];
      duplicatesRemoved = 0;
    }
  } else {
    duplicatesRemoved = duplicates.length;
    if (duplicates.length) {
      // 记录警告由调用方添加
    }
  }
  if (flags.expired) {
    const expired = pool.filter((e) => {
      const raw = (e.raw || {}) as Record<string, unknown>;
      return raw.expired === true || raw.invalid === true || /expired|invalid|deleted|not_found/i.test(String(raw.status ?? ''));
    });
    if (!expired.length) {
      missing.push({ code: 'TARGET_ATTRIBUTE_UNAVAILABLE', message: '选择规则需要失效/异常目标，但目标池中没有标记为失效的对象', required: true, blocking: true, detail: { attribute: 'expired', candidates: pool.length } });
      return { result: { entities: [], sourceLabel: '', totalCandidates: candidates.length, duplicatesRemoved, distinctAuthors: 0, usedTaskUids: [] }, missing };
    }
    pool = expired;
  }
  if (flags.hasComments) {
    const hit = pool.filter((e) => e.hasComments === true || (e.commentCount ?? 0) > 0);
    if (!hit.length) missing.push({ code: 'TARGET_ATTRIBUTE_UNAVAILABLE', message: '选择规则需要有评论的目标，但目标池中没有可用对象', required: true, blocking: true, detail: { attribute: 'hasComments', candidates: pool.length } });
    pool = hit;
  }
  if (flags.noComments) {
    const hit = pool.filter((e) => e.hasComments === false || e.commentCount === 0);
    if (!hit.length) missing.push({ code: 'TARGET_ATTRIBUTE_UNAVAILABLE', message: '选择规则需要无评论的目标，但目标池中没有可用对象', required: true, blocking: true, detail: { attribute: 'noComments', candidates: pool.length } });
    pool = hit;
  }
  if (flags.topped) {
    const hit = pool.filter((e) => { const raw = (e.raw || {}) as Record<string, unknown>; return raw.top === true || raw.is_top === true || raw.pinned === true; });
    if (!hit.length) missing.push({ code: 'TARGET_ATTRIBUTE_UNAVAILABLE', message: '选择规则需要有置顶作品的目标，但目标池中没有标记', required: true, blocking: true, detail: { attribute: 'top', candidates: pool.length } });
    pool = hit;
  }
  if (flags.noTopped) {
    pool = pool.filter((e) => { const raw = (e.raw || {}) as Record<string, unknown>; return raw.top !== true && raw.is_top !== true && raw.pinned !== true; });
  }
  if (flags.mixedMedia) {
    const mediaType = (e: SocialEntity) => String((e.raw || {}).mediaType ?? (e.raw || {}).type ?? '').toLowerCase();
    const isVideo = (e: SocialEntity) => (mediaType(e) ? /video|视频/.test(mediaType(e)) : /video/i.test(e.url || ''));
    const isNote = (e: SocialEntity) => (mediaType(e) ? /note|图文|image/.test(mediaType(e)) : /note|图文/i.test(e.url || ''));
    const videos = pool.filter(isVideo);
    const notes = pool.filter(isNote);
    if (!videos.length || !notes.length) {
      missing.push({ code: 'TARGET_ATTRIBUTE_UNAVAILABLE', message: '选择规则需要视频与图文混合，但目标池类型不足', required: true, blocking: true, detail: { attribute: 'mixedMedia', videos: videos.length, notes: notes.length } });
      pool = [];
    } else {
      pool = [...videos.slice(0, 1), ...notes.slice(0, 1), ...pool.filter((x) => !videos.includes(x) && !notes.includes(x))];
    }
  }
  const sortKey = (e: SocialEntity) => (e.kind + '|' + e.id).toLowerCase();
  if (!flags.keepOrder) pool = [...pool].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  if (minTargets > 1 && pool.length < minTargets && !missing.length) {
    missing.push({ code: 'TARGET_POOL_INSUFFICIENT', message: '可用目标数量不足：需要至少 ' + minTargets + ' 个，实际 ' + pool.length + ' 个', required: true, blocking: true, detail: { required: minTargets, available: pool.length } });
  }
  if (maxTargets !== undefined) pool = pool.slice(0, maxTargets);
  let distinctAuthors = 0;
  if (kind === 'work') {
    const authorKeys = new Set(pool.map((e) => String(e.authorUrl || e.authorId || '').toLowerCase()).filter(Boolean));
    distinctAuthors = authorKeys.size;
    if (minAuthors > 1 && distinctAuthors < minAuthors && !missing.length) {
      missing.push({ code: 'TARGET_DIVERSITY_INSUFFICIENT', message: '需要来自至少 ' + minAuthors + ' 个不同作者的作品，实际仅 ' + distinctAuthors + ' 个作者', required: true, blocking: true, detail: { requiredAuthors: minAuthors, distinctAuthors } });
    }
  }
  const taskUids = [...new Set(pool.map((e) => String((e.raw || {}).__taskUid ?? '')).filter(Boolean))];
  return {
    result: {
      entities: pool,
      sourceLabel: '',
      totalCandidates: candidates.length,
      duplicatesRemoved,
      distinctAuthors,
      usedTaskUids: taskUids,
    },
    missing,
  };
}

function sanitizeEntity(e: SocialEntity): Record<string, unknown> {
  return {
    kind: e.kind,
    platform: e.platform,
    id: e.id,
    url: e.url,
    authorUrl: e.authorUrl,
    authorId: e.authorId,
    workUrl: e.workUrl,
    nickname: e.nickname,
    title: e.title,
    commentCount: e.commentCount,
    hasComments: e.hasComments,
    offlineOnly: e.raw?.offlineOnly === true,
    fromTaskResult: Boolean(e.raw?.__taskUid),
  };
}

export async function prepareSocial(
  request: DataPrepRequest,
  ctx: MaterialContext,
  pool: TaskResultPool,
  opts: { mode: 'offline' | 'live'; runId: string },
): Promise<{ state: WechatRuntimeState }> {
  const state = newWechatState();
  const contract = request.contract;
  const recipe = getRecipe(contract.slug);
  if (!recipe || !recipe.social) {
    addMissing(state, 'SKILL_RECIPE_MISSING', '未登记该平台技能的备数配方: ' + contract.slug);
    return { state };
  }
  const sr = recipe.social;
  const platform = contract.platform;
  const fields = (request.provided?.fields || {}) as Record<string, unknown>;
  const bindingRuleText = contract.dynamicBindings.map((b) => b.selectionRule).join(' ');
  const ruleText = [bindingRuleText, (contract.dataPrerequisites || []).join(' '), (contract.blockingConditions || []).join(' ')].join(' ');
  const resolvedRefs = new Map<string, { adoc?: { items: string[]; raw: string; tables: string[][][] }; offlineOnly: boolean }>();

  // 1) 解析契约声明的素材引用
  for (const ref of contract.assetRefs) {
    const resolved = resolveAssetRef(ref, ctx);
    if (!resolved.ok) {
      state.missing.push(resolved.missing);
      continue;
    }
    state.sources.push(resolved.asset.file.source);
    state.files.push(resolved.asset.file);
    resolvedRefs.set((ref.tag ? ref.path + '#' + ref.tag : ref.path), { adoc: resolved.asset.adoc, offlineOnly: resolved.asset.offlineOnly });
    if (resolved.asset.caseData?.expected !== undefined) {
      state.data['case.' + (ref.caseKey || '')] = resolved.asset.caseData;
    }
  }

  // 2) 词表、过滤词与边界
  const keywordResult = collectKeywords(request, ctx, state, recipe, resolvedRefs);
  const filters = collectFilters(request, ctx, state, recipe, resolvedRefs);
  const edgeRead = readAdocTagFile(ctx.roots.assetsRoot, 'common/edge.adoc', '');
  // edge.adoc 使用表格式内容而非 tag 包裹，直接解析文件中的表格
  let edgeTables: string[][][] = [];
  const edgeFile = resolve(ctx.roots.assetsRoot, 'common/edge.adoc');
  if (existsSync(edgeFile)) {
    const raw = readFileSync(edgeFile, 'utf8');
    const lines = raw.replace(/\r\n/g, '\n');
    let current: string[][] | null = null;
    let row: string[] | null = null;
    for (const line of lines.split('\n')) {
      const t = line.trim();
      if (t === '|===') {
        if (current) {
          if (row) current.push(row);
          edgeTables.push(current);
          current = null;
          row = null;
        } else current = [];
        continue;
      }
      if (!current) continue;
      if (t.startsWith('|')) {
        if (row) current.push(row);
        row = t.split('|').slice(1).map((c) => c.trim());
      }
    }
    if (current) {
      if (row) current.push(row);
      edgeTables.push(current);
    }
  }
  const boundaries = { ...(sr.boundaryValues || {}), ...((fields.boundaryValues && typeof fields.boundaryValues === 'object') ? (fields.boundaryValues as Record<string, number[]>) : {}) };
  state.data.keywords = keywordResult;
  state.data.filters = filters;
  state.data.boundaries = boundaries;
  state.data.edgeCases = { tables: edgeTables };

  // 3) 评论文案/私信语料
  const copyOut: Record<string, string[]> = {};
  const providedText = request.provided?.text || {};
  const pickText = (k: string): string[] => {
    const v = providedText[k] ?? fields[k];
    if (Array.isArray(v)) return v.map(String);
    if (typeof v === 'string' && v.trim()) return v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return [];
  };
  if (sr.needsCopy && !(contract.slug==='sph-action' && contract.scenarioId==='sph-action.normal.selected-digg-only')) {
    const commentDirect = fields.copyText ?? fields.content ?? request.provided?.copy?.comment ?? request.provided?.copy?.[contract.slug + '_comment'];
    if (typeof commentDirect === 'string' && commentDirect.trim()) copyOut.comment = splitCsvLines(commentDirect);
    else if (Array.isArray(commentDirect)) copyOut.comment = commentDirect.map(String);
    if (!copyOut.comment?.length) { const picked = pickText('commentCorpus'); if (picked.length) copyOut.comment = picked; }
    if (!copyOut.comment?.length && offlineHasSharedCopy(platform, contract.slug)) {
      const ref = { repo: 'wanxiang-qa-assets' as const, path: 'common/comment-corpus.txt', usage: 'copywriting' };
      const resolved = resolveAssetRef(ref, ctx);
      if (resolved.ok) {
        state.sources.push(resolved.asset.file.source);
        state.files.push(resolved.asset.file);
        copyOut.comment = splitCsvLines(readFileSync(resolved.asset.absPath, 'utf8'));
      }
      if (!copyOut.comment?.length) {
        const c = resolveCopyText(ctx, 'social_comment_corpus', { required: false });
        if (c.ok) {
          if (c.source) state.sources.push(c.source);
          copyOut.comment = c.texts;
        }
      }
    }
    if (contract.slug === 'dy-action') {
      if (!copyOut.msg) {
        const ref = { repo: 'wanxiang-qa-assets' as const, path: 'common/msg-corpus.txt', usage: 'copywriting' };
        const resolved = resolveAssetRef(ref, ctx);
        if (resolved.ok) {
          state.sources.push(resolved.asset.file.source);
          state.files.push(resolved.asset.file);
          copyOut.msg = splitCsvLines(readFileSync(resolved.asset.absPath, 'utf8'));
        }
      }
      if (!copyOut.msg?.length) {
        const m = resolveCopyText(ctx, 'social_msg_corpus', { required: false });
        if (m.ok) {
          if (m.source) state.sources.push(m.source);
          copyOut.msg = m.texts;
        }
      }
      if (copyOut.comment && !copyOut.msg) copyOut.msg = [...copyOut.comment];
    }
    if (!copyOut.comment?.length) {
      addMissing(state, 'COPY_REQUIRED', '该技能缺少评论/私信文案（可通过 provided.copy、fields.copyText 或共享语料提供）');
    }
  }
  state.data.copy = copyOut;

  // 4) 邮件收件地址
  const emailSlots = contract.dynamicBindings.filter((b) => b.kind === 'email-address');
  const wantsEmail = sr.needsEmail || emailSlots.length > 0;
  let email: string | undefined;
  if (wantsEmail) {
    const candidate = request.provided?.email || (typeof fields.email === 'string' ? fields.email : '') || request.target.emailRecipient || '';
    if (candidate) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) addMissing(state, 'EMAIL_INVALID', '测试收件邮箱格式无效: ' + candidate);
      else email = candidate;
    } else if (opts.mode === 'offline') {
      email = 'qa@example.invalid';
      state.warnings.push('离线模式使用合成收件地址 qa@example.invalid，仅用于校验格式，不会发送邮件');
    } else {
      addMissing(state, 'EMAIL_RECIPIENT_REQUIRED', '需要测试收件邮箱（provided.email 或 target.emailRecipient），禁止编造真实邮箱地址');
    }
    if (email) {
      state.data.email = email;
      for (const slot of emailSlots) {
        state.bindings[slot.slot] = {
          slot: slot.slot,
          kind: 'email-address',
          required: slot.required,
          value: email,
          status: 'resolved',
          source: { type: candidate ? 'provided-input' : 'shared-asset', offlineOnly: !candidate, detail: '测试收件邮箱' },
        };
      }
    }
  }

  // 5) 任务结果来源（source-task）
  const taskSlots = contract.dynamicBindings.filter((b) => b.kind === 'source-task');
  const taskMode = sr.mode === 'task' || sr.mode === 'task+copy' || sr.targetKind === 'task' || taskSlots.length > 0;
  let sourceTaskItems: SocialEntity[] = [];
  let sourceTaskBindingValue: unknown;
  if (taskMode) {
    const preferred: Record<Platform, string[]> = {
      dy: ['dy-keyword', 'dy-author', 'dy-video', 'dy-monitor', 'dy-video-comment', 'dy-keyword-user', 'dy-keyword-author'],
      xhs: ['xhs-keyword-author', 'xhs-monitor-user', 'xhs-video', 'xhs-author', 'xhs-keyword'],
      sph: ['sph-post', 'sph-keyword', 'sph-author', 'sph-video', 'sph-user'],
      wechat: [],
    };
    const taskUid = typeof fields.taskUid === 'string' ? fields.taskUid : typeof fields.sourceTaskUid === 'string' ? fields.sourceTaskUid : undefined;
    const minItems = typeof fields.minItems === 'number' && fields.minItems > 0 ? fields.minItems : 1;
    const sel = selectSourceTask(pool, { platform, taskUid, minItems, preferredSkillSlugs: preferred[platform] });
    if (!sel.ok) {
      state.missing.push({ ...sel.missing, slot: taskSlots[0]?.slot });
      if (taskSlots[0]) {
        state.bindings[taskSlots[0].slot] = { slot: taskSlots[0].slot, kind: 'source-task', required: taskSlots[0].required, value: null, status: 'missing', source: { type: 'task-result', detail: '无可用已完成任务结果' } };
      }
    } else {
      sourceTaskItems = sel.items;
      const keys = sourceTaskItems.map((e) => e.id);
      sourceTaskBindingValue = { taskUid: sel.record.taskUid, selection: { mode: 'include', keys } };
      state.sources.push(sel.source);
      state.data.sourceTask = {
        taskUid: sel.record.taskUid,
        skillSlug: sel.record.skillSlug || null,
        skillId: sel.record.skillId || null,
        observedAt: sel.record.observedAt || null,
        items: sourceTaskItems.map((e) => ({ key: e.id, kind: e.kind, url: e.url || e.workUrl || e.authorUrl || null, nickname: e.nickname || null, offlineOnly: e.raw?.offlineOnly === true })),
        selection: { mode: 'include', keys },
      };
      for (const slot of taskSlots) {
        state.bindings[slot.slot] = {
          slot: slot.slot,
          kind: 'source-task',
          required: slot.required,
          value: sourceTaskBindingValue,
          status: 'resolved',
          source: sel.source,
          selection: { rule: slot.selectionRule, matched: sourceTaskItems.length, candidates: sel.record.entities.length, selectedBy: 'completed-task-result' },
        };
      }
    }
  }

  // 6) 目标池
  const needsTargets = sr.targetKind === 'author' || sr.targetKind === 'work';
  let selectedTargets: SocialEntity[] = [];
  let targetSource: DataSourceRef | undefined;
  if (needsTargets) {
    const targetKind = sr.targetKind as 'author' | 'work';
    const providedTargets = (request.provided?.targets?.[platform] || []).map((e) => normalizeTarget(e, platform, targetKind)).filter(Boolean) as SocialEntity[];
    const poolTargets = pool.entities(targetKind, { platform });
    const variantMode = /异常|变体|格式|abnormal|边界|失效/.test(bindingRuleText);
    let candidates: SocialEntity[] = [];
    let origin = '';
    if (providedTargets.length) {
      candidates = providedTargets.filter((e) => e.kind === targetKind);
      origin = 'provided-targets';
      targetSource = { type: 'provided-input', detail: '调用方提供的目标池' };
    } else if (poolTargets.length && fields.useTaskResults !== false && fields.useOfflineTargets !== true) {
      candidates = poolTargets;
      origin = 'task-results';
      targetSource = { type: 'task-result', detail: '从已有业务任务结果复用的目标' };
    } else if (fields.forbidSharedTargets !== true) {
      candidates = loadSharedTargets(ctx, state, platform, targetKind, variantMode);
      origin = 'shared-targets';
      if (candidates.length) targetSource = { type: 'shared-asset', offlineOnly: false, detail: '共享资产仓真实目标清单' };
    }
    if (!candidates.length) {
      addMissing(state, 'AUTHORIZED_TARGET_POOL_REQUIRED', '缺少可用目标池（请提供 provided.targets.' + platform + '、已有任务结果，或启用共享真实目标清单）', { detail: { platform, targetKind } });
    } else {
      // 有评作品与零评论对照必须分开选取，缺少评论数的作品不能充当零评论对照。
      const paired=contract.scenarioId==='sph-video.normal.single-work-intent-match';
      const { result, missing } = applyTargetSelection(candidates, paired?'':bindingRuleText, origin === 'provided-targets' ? {dedup:false,...fields} : fields, targetKind);
      if(paired){
        const yes=candidates.find(e=>e.hasComments===true || Number(e.commentCount)>0);
        const no=candidates.find(e=>e.url!==yes?.url && (e.hasComments===false || e.commentCount===0));
        result.entities=yes&&no?[yes,no]:[];
        if(!yes||!no)addMissing(state,'TARGET_POOL_INSUFFICIENT','需要不同的有评作品和零评论对照');
      }
      state.missing.push(...missing);
      selectedTargets = result.entities;
      if (result.duplicatesRemoved) state.warnings.push('目标池存在重复项，已去重 ' + result.duplicatesRemoved + ' 条');
      if (targetSource) state.sources.push(targetSource);
      state.data.targets = {
        origin,
        kind: targetKind,
        requested: result.totalCandidates,
        selected: selectedTargets.length,
        distinctAuthors: result.distinctAuthors,
        duplicatesRemoved: result.duplicatesRemoved,
        usedTaskUids: result.usedTaskUids,
        items: selectedTargets.map(sanitizeEntity),
      };
      state.data.targetSelection = { rule: ruleText.trim(), matched: selectedTargets.length, candidates: candidates.length, selectedBy: origin };
    }
  } else if (!taskMode && sr.mode !== 'keywords' && sr.mode !== 'keywords+copy') {
    // 无需目标的技能（仅关键词）
  }

  // 7) 绑定 social-author-url / social-work-url
  const urlBindings = contract.dynamicBindings.filter((b) => b.kind === 'social-author-url' || b.kind === 'social-work-url');
  const urlPool = selectedTargets.length
    ? selectedTargets
    : sourceTaskItems.length
      ? sourceTaskItems
      : pool.entities('author', { platform }).concat(pool.entities('work', { platform }));
  for (const b of urlBindings) {
    const wantAuthor = b.kind === 'social-author-url';
    const rawUrls = urlPool
        .map((e) => (wantAuthor ? e.authorUrl || (e.kind === 'author' ? e.url : '') : e.workUrl || (e.kind === 'work' ? e.url : '')) || '')
        .filter(Boolean);
    const urls = (fields.dedup ?? !request.provided?.targets?.[platform]?.length) ? dedupStrings(rawUrls) : rawUrls;
    if (urls.length) {
      const value = platform==='sph' && urlBindings.length>1
        ? urls[urlBindings.indexOf(b)] : urls.length === 1 ? urls[0] : urls;
      if (!value) {
        addMissing(state,'TARGET_POOL_INSUFFICIENT','需要独立的作品链接',{slot:b.slot});
        continue;
      }
      state.bindings[b.slot] = {
        slot: b.slot,
        kind: b.kind,
        required: b.required,
        value,
        status: 'resolved',
        source: targetSource || { type: 'task-result', detail: '任务结果目标' },
        selection: { rule: b.selectionRule, matched: urls.length, candidates: candidatesCountForBinding(selectedTargets, sourceTaskItems, urlPool), selectedBy: 'target-pool' },
      };
    } else if (b.required && !state.missing.some((m) => ['AUTHORIZED_TARGET_POOL_REQUIRED', 'TARGET_POOL_INSUFFICIENT', 'TASK_RESULT_UNAVAILABLE', 'TASK_RESULT_INSUFFICIENT_ITEMS', 'TASK_RESULT_INCOMPLETE', 'TASK_RESULT_NOT_FOUND'].includes(m.code))) {
      addMissing(state, 'BINDING_UNRESOLVED', '无法为槽位 ' + b.slot + '（' + b.kind + '）解析目标链接', { slot: b.slot });
    }
  }

  // 8) 导入文件（链接模板/CSV）与显式导入夹具
  const importAssets = contract.assetRefs.filter((r) => r.usage === 'import-workbook' || r.path.startsWith('douyin/tables/') || r.path.startsWith('douyin/negative/') || r.path.startsWith('xiaohongshu/tables/') || r.path.startsWith('shipinhao/tables/'));
  if (importAssets.length) {
    state.data.importAssets = importAssets.map((r) => r.path);
  }
  if (
    sr.acceptsImportFile &&
    !importAssets.length &&
    (fields.sourceMode === 'import' || fields.requireImportFile === true || /导入|import|链接表|表格/.test(bindingRuleText)) &&
    fields.generateImportFile !== false
  ) {
    const importPool = selectedTargets.length ? selectedTargets : sourceTaskItems;
    const rawUrls = importPool.map((e) => e.url || e.workUrl || e.authorUrl || '').filter(Boolean);
    const urls = (fields.dedup ?? !request.provided?.targets?.[platform]?.length) ? dedupStrings(rawUrls) : rawUrls;
    if (!urls.length) {
      addMissing(state, 'IMPORT_TARGETS_REQUIRED', '生成链接导入表需要至少一个可用目标链接');
    } else {
      const format = String(fields.importFormat ?? 'xlsx');
      const outDir = privateRunDir(request, opts.runId);
      if (request.runtime.dryRun) {
        for (const fmt of format === 'both' ? ['xlsx', 'csv'] : [format]) {
          const fname = 'link-import.' + fmt;
          const planned: FileRef = { id: 'planned:' + fname, kind: fmt === 'csv' ? 'csv' : 'workbook', path: assertPrivateOutput(request.runtime.privateRoot, resolve(outDir, fname)), relativePath: fname, scope: 'runtime-private', format: fmt, rows: urls.length, columns: ['链接'], usage: 'generated-link-import', source: { type: 'generated', id: 'link-import', detail: 'dryRun 计划路径，未写入' }, verified: false };
          state.files.push(planned);
          // 预演只登记计划文件，不作为可用文件返回。
        }
      } else {
      const pythonRes = await resolvePython(request.runtime.pythonBin);
      const importFiles: FileRef[] = [];
      if (format === 'xlsx' || format === 'both') {
        if (!pythonRes.ok) state.missing.push(pythonRes.missing);
        else {
          const tplRef = resolveTemplateRef(ctx, 'link-import');
          if (!tplRef.ok) state.missing.push(tplRef.missing);
          else {
            state.sources.push(tplRef.file.source);
            state.files.push(tplRef.file);
            const outPath = assertPrivateOutput(request.runtime.privateRoot, resolve(outDir, 'link-import.xlsx'));
            const w = await writeWorkbook(pythonRes.python, {
              outPath,
              templatePath: tplRef.file.path,
              templateId: 'link-import',
              expectedHeaders: WORKBOOK_TEMPLATES['link-import'].headers,
              rows: urls.map((u) => [u]),
              textColumns: ['链接'],
            });
            if (!w.ok) {
              if (w.missing) state.missing.push(w.missing);
            } else {
              const f: FileRef = {
                id: 'generated:link-import.xlsx',
                kind: 'workbook',
                path: outPath,
                relativePath: 'link-import.xlsx',
                scope: 'runtime-private',
                format: 'xlsx',
                size: w.size,
                sha256: w.sha256,
                rows: w.rows,
                columns: w.columns,
                template: 'link-import',
                usage: 'generated-link-import',
                source: { type: 'generated', id: 'link-import', path: outPath, sha256: w.sha256, detail: '按实际链接模板生成并回读校验' },
                verified: true,
              };
              state.files.push(f);
              importFiles.push(f);
            }
          }
        }
      }
      if (format === 'csv' || format === 'both') {
        const outPath = assertPrivateOutput(request.runtime.privateRoot, resolve(outDir, 'link-import.csv'));
        const c = writeCsv({ outPath, headers: ['链接'], rows: urls.map((u) => [u]) });
        if (!c.ok) {
          if (c.missing) state.missing.push(c.missing);
        } else {
          const f: FileRef = {
            id: 'generated:link-import.csv',
            kind: 'csv',
            path: outPath,
            relativePath: 'link-import.csv',
            scope: 'runtime-private',
            format: 'csv',
            size: c.size,
            sha256: c.sha256,
            rows: c.rows,
            columns: c.columns,
            usage: 'generated-link-import',
            source: { type: 'generated', id: 'link-import-csv', path: outPath, sha256: c.sha256, detail: 'CSV 写入并回读校验' },
            verified: true,
          };
          state.files.push(f);
          importFiles.push(f);
        }
      }
      if (importFiles.length) state.data.importFile = { format, files: importFiles.map((f) => f.path), links: urls.length };
      }
    }
  }

  // 9) 媒体需求（若有）
  for (const need of recipe.materialNeeds || []) {
    if (need.kind === 'image' || need.kind === 'video') {
      const m = matchMedia(ctx, need.kind, need.count || 1, { required: need.required === true, usage: need.usage, slot: '{$media.' + need.kind + '}' });
      state.missing.push(...m.missing);
      state.warnings.push(...m.warnings);
      state.files.push(...m.files);
      state.data['media.' + need.kind] = m.files.map((f) => f.path);
    }
  }

  state.data.coverage = { acquisition: recipe.acquisition, noPrep: recipe.noPrep, noPrepReason: recipe.noPrepReason };
  return { state };
}

function candidatesCountForBinding(selected: SocialEntity[], taskItems: SocialEntity[], fallback: SocialEntity[]): number {
  if (selected.length) return selected.length;
  if (taskItems.length) return taskItems.length;
  return fallback.length;
}

function offlineHasSharedCopy(platform: Platform, slug: string): boolean {
  if (platform === 'dy') return ['dy-action', 'dy-video-comment'].includes(slug);
  if (platform === 'xhs') return ['xhs-keyword-comment', 'xhs-action'].includes(slug);
  if (platform === 'sph') return ['sph-action'].includes(slug);
  return false;
}
