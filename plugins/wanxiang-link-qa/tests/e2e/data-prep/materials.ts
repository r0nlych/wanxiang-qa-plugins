// 共享测试素材定位、解析、匹配与校验（只读）。真实账号/联系人/任务结果不得写入本模块读取的共享素材。
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { WORKBOOK_TEMPLATES } from './catalog.ts';
import { sha256File, validateFile, safeResolveInside, isInside } from './files.ts';
import type {
  AssetRef,
  DataSourceRef,
  FileRef,
  MissingReason,
  ProvidedInput,
  DataPrepRuntime,
} from './types.ts';

export type MaterialRoots = {
  workspaceRoot: string;
  assetsRoot: string;
  sharedMediaRoot: string;
  privateRoot: string;
  assetsAvailable: boolean;
  assetsIssue?: MissingReason;
};

export function defaultWorkspaceRoot(): string {
  // 本文件位于 worker3-tests/tests/e2e/data-prep/，向上三级为 worker3-tests。
  return resolve(import.meta.dirname, '../../..');
}

function firstExisting(candidates: string[]): string | undefined {
  for (const c of candidates) {
    if (c && existsSync(c)) return resolve(c);
  }
  return undefined;
}

export function resolveRoots(runtime: DataPrepRuntime): MaterialRoots {
  const workspaceRoot = resolve(runtime.workspaceRoot || defaultWorkspaceRoot());
  const privateRoot = resolve(runtime.privateRoot);
  let configRoot: string | undefined;
  const cfgFile = resolve(workspaceRoot, 'config/local/qa-assets.local.json');
  if (existsSync(cfgFile)) {
    try {
      const cfg = JSON.parse(readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
      if (typeof cfg?.root === 'string' && cfg.root.trim()) configRoot = cfg.root;
    } catch {
      /* 配置损坏时继续使用其他候选路径 */
    }
  }
  const candidates = [
    runtime.assetsRoot || '',
    process.env.WANXIANG_QA_ASSETS || '',
    configRoot || '',
    resolve(workspaceRoot, 'data/private/wanxiang-qa-assets'),
    resolve(workspaceRoot, '../wanxiang-qa-assets'),
  ].filter(Boolean);
  const assetsRoot = firstExisting(candidates) || resolve(candidates[0] || resolve(workspaceRoot, '../wanxiang-qa-assets'));
  const assetsAvailable = existsSync(resolve(assetsRoot, 'index.adoc'));
  const sharedMediaRoot = resolve(workspaceRoot, 'data/e2e-assets');
  return {
    workspaceRoot,
    assetsRoot,
    sharedMediaRoot,
    privateRoot,
    assetsAvailable,
    assetsIssue: assetsAvailable
      ? undefined
      : {
          code: 'ASSETS_ROOT_NOT_FOUND',
          message: '未找到共享测试素材仓（缺少 index.adoc）: ' + assetsRoot,
          required: true,
          blocking: true,
        },
  };
}

// ============ AsciiDoc 标签解析 ============

export function parseAdocTag(text: string, tag: string): { found: boolean; raw: string; items: string[]; tables: string[][][] } {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const start = normalized.indexOf('// tag::' + tag + '[]');
  if (start < 0) return { found: false, raw: '', items: [], tables: [] };
  const afterStart = start + ('// tag::' + tag + '[]').length;
  const end = normalized.indexOf('// end::' + tag + '[]', afterStart);
  const raw = normalized.slice(afterStart, end < 0 ? normalized.length : end).trim();
  return { found: true, raw, items: extractListItems(raw), tables: extractTables(raw) };
}

export function extractListItems(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*[*-]\s+(.+?)\s*$/);
    if (m) {
      const item = m[1].replace(/^["'`]|["'`]$/g, '').trim();
      if (item) out.push(item);
    }
  }
  return out;
}

export function extractTables(raw: string): string[][][] {
  const tables: string[][][] = [];
  let current: string[][] | null = null;
  let row: string[] | null = null;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (t === '|===') {
      if (current) {
        if (row && row.length) current.push(row);
        tables.push(current);
        current = null;
        row = null;
      } else {
        current = [];
      }
      continue;
    }
    if (!current) continue;
    if (t.startsWith('|')) {
      const cells = t.split('|').slice(1).map((c) => c.trim());
      if (cells.some((c) => c !== '')) {
        if (row) current.push(row);
        row = cells;
      } else if (row) {
        current.push(row);
        row = null;
      }
    } else if (row && t) {
      // 续行并入最后一个单元格
      row[row.length - 1] = (row[row.length - 1] + ' ' + t).trim();
    }
  }
  if (current) {
    if (row) current.push(row);
    tables.push(current);
  }
  return tables;
}

export function readAdocTagFile(root: string, relPath: string, tag: string): { ok: boolean; parsed?: ReturnType<typeof parseAdocTag>; issue?: string } {
  const safe = safeResolveInside(root, relPath);
  if (!safe.ok) return { ok: false, issue: safe.issue.message };
  if (!existsSync(safe.path)) return { ok: false, issue: '文件不存在: ' + relPath };
  const text = readFileSync(safe.path, 'utf8');
  const parsed = parseAdocTag(text, tag);
  return { ok: parsed.found, parsed, issue: parsed.found ? undefined : '缺少 AsciiDoc 标签 tag::' + tag + '[]: ' + relPath };
}

// ============ 共享素材清单 ============

export type CatalogEntry = {
  id: string;
  kind: string;
  path: string;
  tag?: string;
  usage?: string[];
  platforms?: string[];
  skills?: string[];
  offlineOnly?: boolean;
  synthetic?: boolean;
  intentionalInvalid?: boolean;
  caseKey?: string;
  sha256?: string;
  size?: number;
  headers?: string[];
  desc?: string;
  keys?: string[];
};

export type SharedCatalog = {
  schemaVersion?: string;
  updatedAt?: string;
  assets: CatalogEntry[];
};

export function loadSharedCatalog(assetsRoot: string): { ok: boolean; catalog?: SharedCatalog; missing?: MissingReason } {
  const file = resolve(assetsRoot, 'catalog.json');
  if (!existsSync(file)) {
    return {
      ok: false,
      missing: { code: 'ASSET_CATALOG_MISSING', message: '共享素材清单不存在: catalog.json', required: false, blocking: false },
    };
  }
  try {
    const catalog = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as SharedCatalog;
    if (!Array.isArray(catalog.assets)) throw new Error('assets 不是数组');
    return { ok: true, catalog };
  } catch (err) {
    return {
      ok: false,
      missing: { code: 'ASSET_CATALOG_INVALID', message: '共享素材清单无法解析: ' + (err instanceof Error ? err.message : String(err)), required: false, blocking: false },
    };
  }
}

export function catalogEntryFor(catalog: SharedCatalog | undefined, path: string, tag?: string): CatalogEntry | undefined {
  if (!catalog) return undefined;
  return catalog.assets.find((e) => e.path === path && (!tag || !e.tag || e.tag === tag));
}

export type ResolvedAsset = {
  ref: AssetRef;
  absPath: string;
  relPath: string;
  file: FileRef;
  offlineOnly: boolean;
  rawText?: string;
  adoc?: { found: boolean; raw: string; items: string[]; tables: string[][][] };
  caseData?: { caseKey: string; inputPath?: string; expected?: unknown };
};

export type MaterialContext = {
  roots: MaterialRoots;
  mode: 'offline' | 'live';
  catalog?: SharedCatalog;
  provided?: ProvidedInput;
};

export function createMaterialContext(
  runtime: DataPrepRuntime,
  opts: { mode: 'offline' | 'live'; provided?: ProvidedInput },
): { ctx: MaterialContext; missing: MissingReason[]; warnings: string[] } {
  const roots = resolveRoots(runtime);
  const missing: MissingReason[] = [];
  const warnings: string[] = [];
  if (!roots.assetsAvailable && roots.assetsIssue) missing.push(roots.assetsIssue);
  const cat = roots.assetsAvailable ? loadSharedCatalog(roots.assetsRoot) : { ok: false as const };
  if ('missing' in cat && cat.missing && roots.assetsAvailable) warnings.push(cat.missing.message);
  return { ctx: { roots, mode: opts.mode, catalog: 'catalog' in cat ? cat.catalog : undefined, provided: opts.provided }, missing, warnings };
}

function makeMissing(code: string, message: string, detail?: Record<string, unknown>): MissingReason {
  return { code, message, required: true, blocking: true, detail };
}

export function resolveAssetRef(ref: AssetRef, ctx: MaterialContext): { ok: true; asset: ResolvedAsset } | { ok: false; missing: MissingReason } {
  if (ref.repo !== 'wanxiang-qa-assets' && ref.repo !== 'worker3-tests') {
    return { ok: false, missing: makeMissing('INVALID_ASSET_REPO', '非法素材仓库: ' + String(ref.repo)) };
  }
  const root = ref.repo === 'wanxiang-qa-assets' ? ctx.roots.assetsRoot : ctx.roots.workspaceRoot;
  const safe = safeResolveInside(root, ref.path);
  if (!safe.ok) return { ok: false, missing: makeMissing('ASSET_PATH_INVALID', safe.issue.message, { path: ref.path }) };
  let absPath = safe.path;
  let relPath = ref.path;
  let caseData: ResolvedAsset['caseData'];

  // caseKey 解析：仅对清单/夹具文件强制查表；AsciiDoc 与范围/组合描述（如 P1/P2、qa-img-01..03）作为说明标签保留。
  if (ref.caseKey) {
    const strictCase = ref.path.includes('wechat/export') || ref.path === 'wechat/tables/manifest.json';
    const descriptive =
      !strictCase &&
      (ref.path.endsWith('.adoc') ||
        ref.path.endsWith('.md') ||
        /[\/]|\.\.|->|[一-鿿()（）,:：]/.test(ref.caseKey));
    if (!descriptive) {
      const resolved = resolveCaseKey(root, ref.path, ref.caseKey);
      if (!resolved.ok) {
        return { ok: false, missing: makeMissing('ASSET_CASE_MISSING', resolved.message, { path: ref.path, caseKey: ref.caseKey }) };
      }
      if (resolved.inputRelPath) {
        const inputSafe = safeResolveInside(root, resolved.inputRelPath);
        if (!inputSafe.ok) return { ok: false, missing: makeMissing('ASSET_PATH_INVALID', inputSafe.issue.message, { path: resolved.inputRelPath }) };
        absPath = inputSafe.path;
        relPath = resolved.inputRelPath;
      }
      caseData = { caseKey: ref.caseKey, inputPath: relPath, expected: resolved.expected };
    } else {
      caseData = { caseKey: ref.caseKey };
    }
  }

  if (!existsSync(absPath) || !statSync(absPath).isFile()) {
    return { ok: false, missing: makeMissing('ASSET_NOT_FOUND', '共享素材文件不存在: ' + relPath, { repo: ref.repo, path: relPath }) };
  }
  const entry = catalogEntryFor(ctx.catalog, relPath, ref.tag) || catalogEntryFor(ctx.catalog, ref.path, ref.tag);
  const expectedSha = entry?.sha256 || (ref.path.endsWith('.xlsx') || ref.path.endsWith('.csv') || ref.path.endsWith('.json') ? undefined : undefined);
  const validation = validateFile(absPath, { expectedSha256: expectedSha });
  if (!validation.exists) {
    return { ok: false, missing: makeMissing('ASSET_NOT_FOUND', '共享素材文件不存在: ' + relPath, { repo: ref.repo, path: relPath }) };
  }
  if (!validation.ok) {
    const onlyFormatMismatch = validation.issues.every((i) => i.code === 'FORMAT_MISMATCH');
    if (!(onlyFormatMismatch && entry?.intentionalInvalid)) {
      return {
        ok: false,
        missing: makeMissing('ASSET_INVALID', '共享素材校验失败: ' + relPath + '（' + validation.issues.map((i) => i.code + ':' + i.message).join('; ') + '）', {
          path: relPath,
          issues: validation.issues,
        }),
      };
    }
  }

  let rawText: string | undefined;
  let adoc: ResolvedAsset['adoc'];
  if (absPath.toLowerCase().endsWith('.adoc') || absPath.toLowerCase().endsWith('.md')) {
    rawText = readFileSync(absPath, 'utf8');
    if (ref.tag) {
      adoc = parseAdocTag(rawText, ref.tag);
      if (!adoc.found) {
        return { ok: false, missing: makeMissing('ASSET_TAG_MISSING', '共享素材 ' + relPath + ' 缺少标签 tag::' + ref.tag + '[]', { path: relPath, tag: ref.tag }) };
      }
    }
  }

  const offlineOnly = entry?.offlineOnly === true;
  const file: FileRef = {
    id: 'asset:' + (ref.tag ? ref.path + '#' + ref.tag : relPath),
    kind: ref.usage === 'template' ? 'template' : ref.path.endsWith('.adoc') ? 'keywords' : ref.path.endsWith('.xlsx') ? 'workbook' : ref.path.endsWith('.csv') ? 'csv' : ref.path.endsWith('.json') ? 'copy' : 'document',
    path: absPath,
    relativePath: relPath,
    scope: 'shared-asset',
    format: validation.format,
    size: validation.size,
    sha256: validation.sha256,
    columns: entry?.headers,
    usage: ref.usage,
    source: {
      type: 'shared-asset',
      path: relPath,
      tag: ref.tag,
      caseKey: ref.caseKey,
      offlineOnly,
      sha256: validation.sha256,
    },
    offlineOnly,
    verified: true,
  };
  return { ok: true, asset: { ref, absPath, relPath, file, offlineOnly, rawText, adoc, caseData } };
}

function resolveCaseKey(
  repoRoot: string,
  declaredPath: string,
  caseKey: string,
): { ok: true; inputRelPath?: string; expected?: unknown } | { ok: false; message: string } {
  const absDeclared = resolve(repoRoot, declaredPath);
  const jsonCandidates = [
    absDeclared.endsWith('.json') ? absDeclared : '',
    resolve(repoRoot, 'wechat/export/cases.json'),
    resolve(repoRoot, 'wechat/tables/manifest.json'),
    resolve(dirname(absDeclared), 'cases.json'),
    resolve(dirname(absDeclared), 'manifest.json'),
  ].filter(Boolean);
  for (const jf of jsonCandidates) {
    if (!existsSync(jf)) continue;
    try {
      const j = JSON.parse(readFileSync(jf, 'utf8').replace(/^\uFEFF/, ''));
      if (j?.cases && typeof j.cases === 'object' && Object.hasOwn(j.cases, caseKey)) {
        const c = j.cases[caseKey];
        const input = c && typeof c.input === 'string' ? c.input : undefined;
        const inputRel = input ? 'wechat/export/' + input : undefined;
        return { ok: true, inputRelPath: inputRel, expected: c?.expected };
      }
      if (j?.files && typeof j.files === 'object' && Object.hasOwn(j.files, caseKey)) {
        const entry = j.files[caseKey];
        if (entry && typeof entry.relPath === 'string') {
          return { ok: true, inputRelPath: 'wechat/' + entry.relPath, expected: entry };
        }
        const dirRel = declaredPath.includes('/') ? declaredPath.slice(0, declaredPath.lastIndexOf('/') + 1) : '';
        return { ok: true, inputRelPath: dirRel + caseKey, expected: entry };
      }
      if (Array.isArray(j) && j.some((x) => x && (x.caseKey === caseKey || x.id === caseKey))) {
        return { ok: true };
      }
    } catch {
      /* 继续尝试下一个清单 */
    }
  }
  // 直接按同名文件匹配（例如 douyin-import 下的 caseKey 即相对文件名）
  const direct = resolve(dirname(absDeclared), caseKey);
  if (existsSync(direct) && isInside(repoRoot, direct)) {
    return { ok: true, inputRelPath: declaredPath.slice(0, declaredPath.lastIndexOf('/') + 1) + caseKey };
  }
  return { ok: false, message: '未找到 caseKey=' + caseKey + '（声明路径 ' + declaredPath + '）' };
}

// ============ 文案与媒体匹配 ============

export type CopyResolution = {
  ok: boolean;
  key: string;
  value?: unknown;
  source?: DataSourceRef;
  missing?: MissingReason;
};

const COPY_FILES = [
  { rel: 'common/copywriting.json', location: 'assets' as const },
];

export function resolveCopyKey(ctx: MaterialContext, key: string, opts: { required?: boolean } = {}): CopyResolution {
  const providedCopy = ctx.provided?.copy;
  if (providedCopy && Object.hasOwn(providedCopy, key) && providedCopy[key] !== undefined) {
    return {
      ok: true,
      key,
      value: providedCopy[key],
      source: { type: 'provided-input', id: 'copy:' + key, detail: '调用方显式提供文案' },
    };
  }
  for (const f of COPY_FILES) {
    const root = f.location === 'assets' ? ctx.roots.assetsRoot : ctx.roots.workspaceRoot;
    const abs = resolve(root, f.rel);
    if (!existsSync(abs)) continue;
    try {
      const j = JSON.parse(readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
      if (j && Object.hasOwn(j, key) && j[key] !== undefined && j[key] !== null) {
        return {
          ok: true,
          key,
          value: j[key],
          source: { type: 'shared-asset', path: f.rel, tag: key, sha256: sha256File(abs), detail: '共享合成文案' },
        };
      }
    } catch {
      /* 忽略损坏文案文件，继续下一候选 */
    }
  }
  return {
    ok: false,
    key,
    missing: {
      code: 'COPY_KEY_NOT_FOUND',
      message: '未找到文案模板键: ' + key,
      required: opts.required !== false,
      blocking: opts.required !== false,
      detail: { key },
    },
  };
}

export function resolveCopyText(ctx: MaterialContext, key: string, opts: { required?: boolean } = {}): { ok: boolean; texts: string[]; source?: DataSourceRef; missing?: MissingReason } {
  const r = resolveCopyKey(ctx, key, opts);
  if (!r.ok) return { ok: false, texts: [], missing: r.missing };
  const toTexts = (v: unknown): string[] => {
    if (typeof v === 'string') return [v];
    if (Array.isArray(v)) {
      return v.flatMap((x) => {
        if (typeof x === 'string') return [x];
        if (x && typeof x === 'object' && typeof (x as Record<string, unknown>).text === 'string') return [(x as Record<string, unknown>).text as string];
        return [];
      });
    }
    return [];
  };
  const texts = toTexts(r.value);
  if (!texts.length) {
    return {
      ok: false,
      texts: [],
      missing: {
        code: 'COPY_VALUE_EMPTY',
        message: '文案模板键无可用文本: ' + key,
        required: opts.required !== false,
        blocking: opts.required !== false,
      },
    };
  }
  return { ok: true, texts, source: r.source };
}

export type MediaMatch = {
  files: FileRef[];
  missing: MissingReason[];
  warnings: string[];
};

function mediaEntryFiles(ctx: MaterialContext, kind: 'image' | 'video'): Array<{ rel: string; abs: string; repo: 'wanxiang-qa-assets' | 'worker3-tests'; entry?: CatalogEntry; desc?: string }> {
  const out: Array<{ rel: string; abs: string; repo: 'wanxiang-qa-assets' | 'worker3-tests'; entry?: CatalogEntry; desc?: string }> = [];
  if (kind === 'image') {
    const manifestPath = resolve(ctx.roots.sharedMediaRoot, 'manifest.json');
    if (existsSync(manifestPath)) {
      try {
        const m = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
        for (const img of m.images || []) {
          if (typeof img.relPath !== 'string') continue;
          out.push({ rel: 'data/e2e-assets/' + img.relPath, abs: resolve(ctx.roots.sharedMediaRoot, img.relPath), repo: 'worker3-tests', desc: img.desc });
        }
      } catch {
        /* 清单损坏时返回缺失原因 */
      }
    }
  }
  for (const e of ctx.catalog?.assets || []) {
    const k = kind === 'video' ? 'video' : 'image';
    if (e.kind === k || (e.usage || []).includes('media-' + k)) {
      out.push({ rel: e.path, abs: resolve(ctx.roots.assetsRoot, e.path), repo: 'wanxiang-qa-assets', entry: e, desc: e.desc });
    }
  }
  return out;
}

export function matchMedia(ctx: MaterialContext, kind: 'image' | 'video', count: number, opts: { required?: boolean; usage?: string; slot?: string } = {}): MediaMatch {
  const files: FileRef[] = [];
  const missing: MissingReason[] = [];
  const warnings: string[] = [];
  const required = opts.required !== false;
  const candidates = mediaEntryFiles(ctx, kind).sort((a, b) => a.rel.localeCompare(b.rel));
  let invalidCount = 0;
  for (const c of candidates) {
    if (files.length >= count) break;
    if (!existsSync(c.abs)) {
      invalidCount += 1;
      warnings.push('素材清单列出的' + kind + '不存在: ' + c.rel);
      continue;
    }
    const v = validateFile(c.abs, { expectedSha256: c.entry?.sha256, kind });
    if (!v.ok) {
      invalidCount += 1;
      warnings.push('素材无效已跳过: ' + c.rel + '（' + v.issues.map((i) => i.code).join(',') + '）');
      continue;
    }
    files.push({
      id: 'media:' + c.rel,
      kind: kind,
      path: c.abs,
      relativePath: c.rel,
      scope: 'shared-asset',
      format: v.format,
      size: v.size,
      sha256: v.sha256,
      usage: opts.usage || kind,
      source: {
        type: 'shared-asset',
        path: c.rel,
        offlineOnly: c.entry?.offlineOnly ?? false,
        sha256: v.sha256,
        detail: c.desc,
      },
      offlineOnly: c.entry?.offlineOnly ?? false,
      verified: true,
    });
  }
  if (files.length < count) {
    const code = candidates.length === 0 ? 'MATERIAL_NOT_FOUND' : 'MATERIAL_INSUFFICIENT';
    missing.push({
      code,
      message: candidates.length === 0
        ? '共享素材库中没有可用的' + (kind === 'image' ? '图片' : '视频') + '素材'
        : '可用' + (kind === 'image' ? '图片' : '视频') + '不足：需要 ' + count + ' 个，有效 ' + files.length + ' 个，无效 ' + invalidCount + ' 个',
      required,
      blocking: required,
      slot: opts.slot,
      detail: { kind, required: count, available: files.length, candidates: candidates.length, invalid: invalidCount },
    });
  }
  return { files, missing, warnings };
}

export function templateAssetPath(assetsRoot: string, templateId: string): string | undefined {
  const t = WORKBOOK_TEMPLATES[templateId];
  if (!t) return undefined;
  return resolve(assetsRoot, t.templatePath);
}

export function resolveTemplateRef(ctx: MaterialContext, templateId: string): { ok: true; file: FileRef } | { ok: false; missing: MissingReason } {
  const def = WORKBOOK_TEMPLATES[templateId];
  if (!def) return { ok: false, missing: makeMissing('TEMPLATE_UNKNOWN', '未知业务模板: ' + templateId) };
  const safe = safeResolveInside(ctx.roots.assetsRoot, def.templatePath);
  if (!safe.ok) return { ok: false, missing: makeMissing('TEMPLATE_PATH_INVALID', safe.issue.message) };
  if (!existsSync(safe.path)) {
    return { ok: false, missing: makeMissing('TEMPLATE_NOT_FOUND', '共享模板不存在: ' + def.templatePath, { templateId }) };
  }
  const entry = catalogEntryFor(ctx.catalog, def.templatePath);
  const v = validateFile(safe.path, { expectedSha256: entry?.sha256, kind: 'xlsx' });
  if (!v.ok) {
    return { ok: false, missing: makeMissing('TEMPLATE_INVALID', '共享模板校验失败: ' + def.templatePath + '（' + v.issues.map((i) => i.code).join(',') + '）', { templateId }) };
  }
  return {
    ok: true,
    file: {
      id: 'template:' + templateId,
      kind: 'template',
      path: safe.path,
      relativePath: def.templatePath,
      scope: 'shared-asset',
      format: 'xlsx',
      size: v.size,
      sha256: v.sha256,
      columns: def.headers,
      template: templateId,
      source: { type: 'shared-asset', path: def.templatePath, sha256: v.sha256, offlineOnly: false },
      offlineOnly: false,
      verified: true,
    },
  };
}