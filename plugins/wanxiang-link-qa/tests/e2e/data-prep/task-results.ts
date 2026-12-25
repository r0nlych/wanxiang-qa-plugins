// 复用已有业务任务结果：标准化作者/作品/用户/评论/条目，校验完成态与数据完整度，不伪造真实目标。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256Buffer } from './files.ts';
import type { MaterialContext } from './materials.ts';
import type { DataSourceRef, MissingReason, Platform, ProvidedInput, SocialEntity, TaskResultRecord, TaskResultSource } from './types.ts';

type RawDoc = Record<string, unknown>;

const PLATFORMS: Platform[] = ['wechat', 'dy', 'xhs', 'sph'];

function safePlatform(v: unknown, hint?: Platform): Platform | undefined {
  if (typeof v === 'string') {
    const lower = v.toLowerCase();
    if (lower.includes('douyin') || lower === 'dy') return 'dy';
    if (lower.includes('xhs') || lower.includes('xiaohongshu') || lower.includes('小红书')) return 'xhs';
    if (lower.includes('sph') || lower.includes('shipinhao') || lower.includes('视频号')) return 'sph';
    if (lower.includes('wechat') || lower.includes('wx')) return 'wechat';
  }
  return hint;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

function boolish(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (/^(true|1|yes)$/i.test(v)) return true;
    if (/^(false|0|no)$/i.test(v)) return false;
  }
  return undefined;
}

function pick(row: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = str(row[k]);
    if (v) return v;
  }
  return '';
}

function stableId(prefix: string, parts: string[]): string {
  return prefix + ':' + sha256Buffer(parts.join('|')).slice(0, 16);
}

function rowEntities(platform: Platform, tableName: string, row: Record<string, unknown>, index: number): SocialEntity[] {
  const out: SocialEntity[] = [];
  const lowerTable = tableName.toLowerCase();
  const authorUrl = pick(row, ['author_url', 'authorUrl', 'user_url', 'userUrl', 'home_url', 'homeUrl', 'profile_url', 'blogger_url']);
  const authorId = pick(row, ['sec_uid', 'secUid', 'author_id', 'authorId', 'user_id', 'userId', 'uid']).replace(/^user\//, '');
  const workUrl = pick(row, ['video_url', 'videoUrl', 'note_url', 'noteUrl', 'url_origin', 'work_url', 'workUrl', 'target_url', 'targetUrl', 'link', 'url']);
  const nickname = pick(row, ['nickname', 'nick_name', 'author_name', 'authorName', 'user_name', 'userName']);
  const commentText = pick(row, ['comment', 'content', 'comment_text', 'commentText', 'comment_content', 'text']);
  const cid = pick(row, ['cid', 'comment_id', 'commentId']);
  const itemKey = pick(row, ['item_key', 'itemKey', 'target_key', 'targetKey', 'key', 'row_key', 'rowKey']);
  const commentCountRaw = row.comment_count ?? row.commentCount;
  const commentCount = typeof commentCountRaw === 'number' ? commentCountRaw : typeof commentCountRaw === 'string' && /^\d+$/.test(commentCountRaw) ? Number(commentCountRaw) : undefined;

  const isCommentTable = /comment|评论/.test(lowerTable) || Boolean(commentText && (cid || /comment|评论/.test(lowerTable)));
  if (authorUrl || (authorId && (nickname || authorUrl))) {
    const id = authorUrl || authorId;
    out.push({ kind: 'author', platform, id, url: authorUrl || undefined, authorId: authorId || undefined, nickname: nickname || undefined, raw: row });
  }
  if (workUrl) {
    const workId = workUrl;
    out.push({
      kind: 'work',
      platform,
      id: workId,
      url: workUrl,
      authorUrl: authorUrl || undefined,
      authorId: authorId || undefined,
      nickname: nickname || undefined,
      title: pick(row, ['title', 'video_title', 'note_title']) || undefined,
      commentCount,
      hasComments: commentCount !== undefined ? commentCount > 0 : undefined,
      raw: row,
    });
  }
  if (isCommentTable || (commentText && (workUrl || cid))) {
    const id = cid || stableId('comment', [platform, workUrl, authorId || nickname, commentText]);
    out.push({
      kind: 'comment',
      platform,
      id,
      workUrl: workUrl || undefined,
      authorUrl: authorUrl || undefined,
      authorId: authorId || undefined,
      nickname: nickname || undefined,
      text: commentText || undefined,
      raw: row,
    });
  }
  if (authorId || (nickname && /user|用户/.test(lowerTable))) {
    const id = authorId || stableId('user', [platform, nickname]);
    if (!out.some((e) => e.kind === 'author' && e.id === id)) {
      out.push({ kind: 'user', platform, id, nickname: nickname || undefined, authorId: authorId || undefined, raw: row });
    }
  }
  const itemId = itemKey || (row.ordinal !== undefined ? String(row.ordinal) : '');
  if (itemId || /interaction|action|item|items|结果|source/.test(lowerTable)) {
    out.push({
      kind: 'item',
      platform,
      id: itemId || stableId('item', [platform, tableName, String(index), workUrl, authorUrl, nickname]),
      url: workUrl || authorUrl || undefined,
      authorUrl: authorUrl || undefined,
      workUrl: workUrl || undefined,
      nickname: nickname || undefined,
      raw: row,
    });
  }
  return out;
}

export function normalizeTaskResult(raw: unknown, opts: { platformHint?: Platform; source?: DataSourceRef } = {}): TaskResultRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as RawDoc;
  const taskUid = pick(r, ['taskUid', 'task_uid', 'taskId', 'task_id', 'id']);
  if (!taskUid) return undefined;
  const skillId = pick(r, ['skillId', 'skill_id']) || undefined;
  const skillSlug = pick(r, ['skillSlug', 'skill_slug', 'slug']) || undefined;
  const platform = safePlatform(r.platform, opts.platformHint || safePlatform(skillSlug) || safePlatform(skillId));
  if (!platform) return undefined;
  const status = pick(r, ['status', 'state', 'outcome']) || undefined;
  const completedFlag = boolish(r.completed) ?? (status ? /^(completed|succeeded|success|done)$/i.test(status) : undefined);
  const entities: SocialEntity[] = [];
  if (Array.isArray(r.entities)) {
    for (const e of r.entities) {
      if (!e || typeof e !== 'object') continue;
      const obj = e as Record<string, unknown>;
      const kind = str(obj.kind);
      if (!['author', 'work', 'user', 'comment', 'item'].includes(kind)) continue;
      entities.push({
        kind: kind as SocialEntity['kind'],
        platform: safePlatform(obj.platform, platform)!,
        id: str(obj.id) || stableId(kind, [platform, JSON.stringify(obj)]),
        url: str(obj.url) || undefined,
        authorUrl: str(obj.authorUrl) || undefined,
        authorId: str(obj.authorId) || undefined,
        workUrl: str(obj.workUrl) || undefined,
        nickname: str(obj.nickname) || undefined,
        title: str(obj.title) || undefined,
        text: str(obj.text) || undefined,
        publishedAt: str(obj.publishedAt) || undefined,
        commentCount: typeof obj.commentCount === 'number' ? obj.commentCount : undefined,
        hasComments: typeof obj.hasComments === 'boolean' ? obj.hasComments : undefined,
        tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string') : undefined,
        raw: obj.raw && typeof obj.raw === 'object' ? (obj.raw as Record<string, unknown>) : undefined,
      });
    }
  }
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  if (r.tables && typeof r.tables === 'object') {
    for (const [name, rows] of Object.entries(r.tables as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue;
      const arr: Array<Record<string, unknown>> = [];
      rows.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        const obj = row as Record<string, unknown>;
        arr.push(obj);
        entities.push(...rowEntities(platform, name, obj, idx));
      });
      tables[name] = arr;
    }
  }
  if (Array.isArray(r.items)) {
    r.items.forEach((row, idx) => {
      if (!row || typeof row !== 'object') return;
      entities.push(...rowEntities(platform, 'items', row as Record<string, unknown>, idx));
    });
  }
  const dedup = new Map<string, SocialEntity>();
  for (const e of entities) {
    const key = e.kind + '|' + e.id;
    if (!dedup.has(key)) dedup.set(key, e);
  }
  return {
    taskUid,
    skillId,
    skillSlug,
    platform,
    status,
    completed: completedFlag,
    observedAt: pick(r, ['observedAt', 'observed_at', 'createdAt', 'created_at']) || undefined,
    host: pick(r, ['host']) || undefined,
    environment: pick(r, ['environment']) || undefined,
    entities: [...dedup.values()],
    tables: Object.keys(tables).length ? tables : undefined,
    source: opts.source,
  };
}

export function taskResultsFromDocument(doc: unknown, opts: { platformHint?: Platform; source?: DataSourceRef; fileName?: string } = {}): TaskResultRecord[] {
  const out: TaskResultRecord[] = [];
  if (Array.isArray(doc)) {
    for (const item of doc) out.push(...taskResultsFromDocument(item, opts));
    return out;
  }
  if (!doc || typeof doc !== 'object') return out;
  const obj = doc as RawDoc;
  if (Array.isArray(obj.records)) {
    for (const item of obj.records) {
      const n = normalizeTaskResult(item, opts);
      if (n) out.push(n);
    }
  }
  if (Array.isArray(obj.tasks) && obj.taskUid) {
    for (const item of obj.tasks) {
      const merged = { ...item, taskUid: (item as RawDoc)?.taskUid ?? obj.taskUid, skillSlug: obj.skillSlug, skillId: obj.skillId, platform: obj.platform };
      const n = normalizeTaskResult(merged, opts);
      if (n) out.push(n);
    }
  }
  const direct = normalizeTaskResult(obj, opts);
  if (direct) out.push(direct);
  // 批次报告兜底：rows 中带 taskUid 的条目
  if (Array.isArray(obj.rows)) {
    for (const row of obj.rows) {
      if (!row || typeof row !== 'object') continue;
      const r = row as RawDoc;
      if (!r.taskUid && !r.taskUid) continue;
      const n = normalizeTaskResult({ ...r, platform: r.platform ?? obj.platform }, opts);
      if (n) out.push(n);
    }
  }
  return out;
}

export function loadSyntheticTaskResults(_ctx: MaterialContext, _runtime: { now?: string }, _state: { sources: DataSourceRef[]; warnings: string[] }): TaskResultRecord[] {
  return [];
}

export function loadTaskResultsFromFiles(files: string[], opts: { platformHint?: Platform } = {}): { records: TaskResultRecord[]; missing: MissingReason[] } {
  const records: TaskResultRecord[] = [];
  const missing: MissingReason[] = [];
  for (const file of files) {
    const abs = resolve(file);
    if (!existsSync(abs)) {
      missing.push({ code: 'TASK_RESULT_FILE_NOT_FOUND', message: '任务结果文件不存在: ' + abs, required: true, blocking: true, detail: { file: abs } });
      continue;
    }
    try {
      const text = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
      const source: DataSourceRef = { type: 'runtime-snapshot', path: abs, sha256: sha256Buffer(text), detail: '已有任务结果文件' };
      records.push(...taskResultsFromDocument(JSON.parse(text), { ...opts, source }));
    } catch (err) {
      missing.push({ code: 'TASK_RESULT_FILE_INVALID', message: '任务结果文件无法解析: ' + abs + '（' + (err instanceof Error ? err.message : String(err)) + '）', required: true, blocking: true, detail: { file: abs } });
    }
  }
  return { records, missing };
}

export class TaskResultPool {
  readonly records: TaskResultRecord[];
  readonly sources: DataSourceRef[];
  readonly warnings: string[];
  private constructor(records: TaskResultRecord[], sources: DataSourceRef[], warnings: string[]) {
    this.records = records;
    this.sources = sources;
    this.warnings = warnings;
  }

  static async build(
    ctx: MaterialContext,
    provided: ProvidedInput | undefined,
    provider: TaskResultSource | undefined,
    opts: { mode: 'offline' | 'live'; platform?: Platform; runtimeNow?: string },
  ): Promise<TaskResultPool> {
    const records: TaskResultRecord[] = [];
    const sources: DataSourceRef[] = [];
    const warnings: string[] = [];
    let explicitProvided = false;
    if (provided && whyArray(provided.taskResults)) {
      explicitProvided = true;
      const source: DataSourceRef = { type: 'provided-input', detail: '调用方提供的任务结果' };
      for (const item of provided.taskResults as unknown[]) {
        records.push(...taskResultsFromDocument(item, { platformHint: opts.platform, source }));
      }
      sources.push(source);
    }
    if (provided?.taskResultFiles?.length) {
      explicitProvided = true;
      const r = loadTaskResultsFromFiles(provided.taskResultFiles, { platformHint: opts.platform });
      records.push(...r.records);
      warnings.push(...r.missing.map((m) => m.message));
      if (r.records.length) sources.push({ type: 'runtime-snapshot', path: provided.taskResultFiles[0], detail: '任务结果文件' });
    }
    if (provider) {
      try {
        const loaded = await provider.load({ platform: opts.platform });
        if (Array.isArray(loaded)) {
          for (const item of loaded) {
            const n = normalizeTaskResult(item, { platformHint: opts.platform });
            if (n) records.push({ ...n, source: n.source || { type: 'task-result', taskUid: n.taskUid, detail: '任务结果数据源' } });
          }
          if (loaded.length) sources.push({ type: 'task-result', detail: '任务结果数据源，共 ' + loaded.length + ' 条' });
        }
      } catch (err) {
        warnings.push('任务结果数据源读取失败: ' + (err instanceof Error ? err.message : String(err)));
      }
    }
    if (!explicitProvided && opts.mode === 'offline') {
      const stateRef = { sources, warnings };
      const fixture = loadSyntheticTaskResults(ctx, { now: opts.runtimeNow }, stateRef);
      records.push(...fixture);
    }
    return new TaskResultPool(records, sources, warnings);
  }

  query(filter: { platform?: Platform; skillSlug?: string; taskUid?: string; completedOnly?: boolean } = {}) {
    const completedOnly = filter.completedOnly !== false;
    const all = this.records.filter((r) => {
      if (filter.platform && r.platform !== filter.platform) return false;
      if (filter.skillSlug && r.skillSlug !== filter.skillSlug) return false;
      if (filter.taskUid && r.taskUid !== filter.taskUid) return false;
      return true;
    });
    const completed = all.filter((r) => r.completed === true || (r.completed === undefined && r.status ? /^(completed|succeeded|success|done)$/i.test(r.status) : false));
    const sorted = [...completed].sort((a, b) => {
      const ta = a.observedAt || '';
      const tb = b.observedAt || '';
      if (ta !== tb) return tb.localeCompare(ta);
      return a.taskUid.localeCompare(b.taskUid);
    });
    return { completed: sorted, blockedByIncomplete: completedOnly ? all.filter((r) => !sorted.includes(r)) : [] };
  }

  entities(kind: SocialEntity['kind'], filter: { platform?: Platform; taskUid?: string } = {}): SocialEntity[] {
    const out: SocialEntity[] = [];
    for (const r of this.records) {
      if (filter.platform && r.platform !== filter.platform) continue;
      if (filter.taskUid && r.taskUid !== filter.taskUid) continue;
      for (const e of r.entities) {
        if (e.kind === kind) out.push({ ...e, raw: { ...(e.raw || {}), __taskUid: r.taskUid, __skillSlug: r.skillSlug } });
      }
    }
    const map = new Map<string, SocialEntity>();
    for (const e of out) {
      const key = e.platform + '|' + e.kind + '|' + e.id;
      if (!map.has(key)) map.set(key, e);
    }
    return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}

function whyArray(v: unknown): boolean {
  return Array.isArray(v);
}

export function selectSourceTask(
  pool: TaskResultPool,
  opts: { platform: Platform; taskUid?: string; skillSlug?: string; minItems?: number; preferredSkillSlugs?: string[] },
): { ok: true; record: TaskResultRecord; items: SocialEntity[]; source: DataSourceRef } | { ok: false; missing: MissingReason } {
  const { completed, blockedByIncomplete } = pool.query({ platform: opts.platform, taskUid: opts.taskUid, skillSlug: opts.skillSlug });
  let candidates = completed;
  if (!opts.taskUid && opts.preferredSkillSlugs?.length) {
    const preferred = candidates.filter((r) => r.skillSlug && opts.preferredSkillSlugs!.includes(r.skillSlug));
    if (preferred.length) candidates = preferred;
  }
  const minItems = opts.minItems ?? 1;
  for (const record of candidates) {
    const items = record.entities.filter((e) => e.kind === 'item' || e.kind === 'author' || e.kind === 'work' || e.kind === 'user');
    const uniqueItems = dedupTargetItems(items);
    if (uniqueItems.length >= minItems) {
      return {
        ok: true,
        record,
        items: uniqueItems,
        source: record.source || { type: 'task-result', taskUid: record.taskUid, detail: '已有业务任务结果' },
      };
    }
  }
  if (opts.taskUid) {
    if (!pool.records.some((r) => r.taskUid === opts.taskUid)) {
      return { ok: false, missing: { code: 'TASK_RESULT_NOT_FOUND', message: '未找到指定任务结果: ' + opts.taskUid, required: true, blocking: true, detail: { taskUid: opts.taskUid } } };
    }
    if (blockedByIncomplete.some((r) => r.taskUid === opts.taskUid)) {
      return { ok: false, missing: { code: 'TASK_RESULT_INCOMPLETE', message: '指定任务尚未完成，不能作为后续测试输入: ' + opts.taskUid, required: true, blocking: true, detail: { taskUid: opts.taskUid } } };
    }
  }
  if (candidates.length === 0) {
    if (blockedByIncomplete.length) {
      return { ok: false, missing: { code: 'TASK_RESULT_INCOMPLETE', message: '仅有未完成的任务结果，不能作为后续测试输入（' + blockedByIncomplete.map((r) => r.taskUid).join(', ') + '）', required: true, blocking: true } };
    }
    return { ok: false, missing: { code: 'TASK_RESULT_UNAVAILABLE', message: '没有可复用的已完成业务任务结果（平台 ' + opts.platform + (opts.skillSlug ? '，技能 ' + opts.skillSlug : '') + '）', required: true, blocking: true, detail: { platform: opts.platform, skillSlug: opts.skillSlug } } };
  }
  return {
    ok: false,
    missing: {
      code: 'TASK_RESULT_INSUFFICIENT_ITEMS',
      message: '已完成任务结果中的可用目标不足：需要 ' + minItems + ' 个，候选任务 ' + candidates.length + ' 个均不足',
      required: true,
      blocking: true,
      detail: { required: minItems, candidates: candidates.map((r) => r.taskUid) },
    },
  };
}

export function dedupTargetItems(items: SocialEntity[]): SocialEntity[] {
  const map = new Map<string, SocialEntity>();
  for (const e of items) {
    const key = e.kind + '|' + e.id;
    if (!map.has(key)) map.set(key, e);
  }
  return [...map.values()].sort((a, b) => (a.kind + '|' + a.id).localeCompare(b.kind + '|' + b.id));
}