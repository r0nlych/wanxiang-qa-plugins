import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

export type MomentMediaItem = { kind: 'image' | 'video'; path: string };
export type MomentItem = { text: string; media: MomentMediaItem[] };
export type MomentsNegativeKind = 'empty' | 'img10' | 'video2' | 'mix' | 'missing-file';
export type ComposeMomentsOptions = {
  spec?: string;
  count?: number;
  shuffle?: boolean;
  negative?: MomentsNegativeKind;
};

export type ArtifactType =
  | 'keywords' | 'intent_keywords' | 'block_keywords' | 'copywriting' | 'notify_email'
  | 'wechat_account' | 'wechat_target' | 'wechat_contacts' | 'wechat_groups' | 'moments' | 'wx_published_moments'
  | 'wx_abnormal_friends' | 'wx_activate_result'
  | 'douyin_author_url' | 'douyin_work_url' | 'xhs_author_url' | 'xhs_note_url'
  | 'sph_author_url' | 'sph_work_url' | 'task_result';

export type TargetEntry = {
  id: string; remark?: string; prefix?: string; note?: string; kind?: 'account' | 'fake';
};

export type RuntimeArtifactEntry = {
  artifactType: ArtifactType;
  device: string;
  environment: string;
  accountId?: string;
  taskUid?: string;
  skillId?: string;
  taskName?: string;
  updatedAt: string;
  expiresAt?: string;
  schemaVersion?: number;
  consumers?: string[];
  meta?: Record<string, unknown>;
  items: unknown[];
};

export type PoolState = {
  wechatAccounts: Array<{ id: string; nickname?: string; note?: string }>;
  wechatTargets: TargetEntry[];
  wechatGroups: string[];
  socialLinks: {
    douyinAuthors: string[]; douyinWorks: string[]; xhsAuthors: string[];
    xhsNotes: string[]; sphAuthors: string[]; sphWorks: string[];
  };
  defaultBrowsers?: Record<string, string>;
  runtimeCache: Record<string, RuntimeArtifactEntry>;
};

export const ARTIFACT_TTL_HOURS: Partial<Record<ArtifactType, number>> = {
  wechat_contacts: 24,
  wechat_groups: 24,
  wx_abnormal_friends: 24,
  wx_activate_result: 48,
  wx_published_moments: 72,
  douyin_author_url: 72,
  douyin_work_url: 72,
  xhs_author_url: 72,
  xhs_note_url: 72,
  sph_author_url: 72,
  sph_work_url: 72,
  task_result: 168,
};

export const ARTIFACT_CONSUMERS: Partial<Record<ArtifactType, string[]>> = {
  wechat_contacts: ['com.wanfan.wx-batch-remark-edit', 'com.wanfan.wx-batch-contact-tags', 'com.wanfan.wx-invite-to-group', 'com.wanfan.wechat-msg-sender'],
  wechat_groups: ['com.wanfan.wx-invite-to-group'],
  wx_abnormal_friends: ['com.wanfan.wx-batch-remark-edit'],
  wx_activate_result: ['com.wanfan.wx-batch-remark-edit'],
  wx_published_moments: ['com.wanfan.wx-follow-timeline', 'com.wanfan.wx-activate', 'com.wanfan.wx-delete-moments'],
  douyin_work_url: ['com.wanfan.dy-video', 'com.wanfan.dy-action'],
  douyin_author_url: ['com.wanfan.dy-author', 'com.wanfan.dy-action'],
  xhs_note_url: ['com.worker3.xhs-video', 'com.worker3.xhs-action'],
  xhs_author_url: ['com.worker3.xhs-author', 'com.worker3.xhs-action'],
  sph_work_url: ['com.wanfan.sph-video', 'com.wanfan.sph-action'],
  sph_author_url: ['com.wanfan.sph-author', 'com.wanfan.sph-action'],
};

export const ARTIFACT_PRODUCERS: Partial<Record<
  ArtifactType,
  { skillId?: string; wechatTool?: 'wechat_contacts' | 'wechat_chatrooms'; label: string }
>> = {
  wechat_contacts: { wechatTool: 'wechat_contacts', label: '微信通讯录' },
  wechat_groups: { wechatTool: 'wechat_chatrooms', label: '微信群聊列表' },
  douyin_work_url: { skillId: 'com.wanfan.dy-keyword', label: '抖音关键词采集作品' },
  douyin_author_url: { skillId: 'com.wanfan.dy-keyword-author', label: '抖音关键词采集作者' },
  sph_author_url: { skillId: 'com.wanfan.sph-post', label: '视频号行业词作者集' },
  sph_work_url: { skillId: 'com.wanfan.sph-keyword', label: '视频号关键词采集作品' },
  xhs_note_url: { skillId: 'com.worker3.xhs-keyword', label: '小红书关键词采集笔记' },
  xhs_author_url: { skillId: 'com.worker3.xhs-keyword-author', label: '小红书关键词采集作者' },
};

const DEFAULT_GENERIC: Record<string, any> = {
  keywords: ['手冲咖啡', '露营装备', '家用投影仪'],
  intentKeywords: ['多少钱', '求链接', '哪里买', '推荐'],
  blockKeywords: ['招聘', '兼职', '培训'],
  copywriting: {
    addHello: ['你好，方便通过一下吗？'], remarks: ['测试备注A'], remarkPrefixes: ['QA_'],
    messages: ['你好，这是一条测试消息。'], comments: ['分享很实用，感谢。'],
  },
  safeFakeWechatIds: [
    'wx_qa_notexist_001', 'wx_qa_notexist_002', 'wx_qa_notexist_003',
    'wx_qa_notexist_004', 'wx_qa_notexist_005',
  ],
  edgeInputs: ['', '   ', '!@#$%^&*()', '超长输入测试文本'.repeat(12)],
};

const XLSX_HEADERS = ['微信号/或手机号', '备注', '备注前缀'];

const WRITE_XLSX_PY = `import json, os, sys
from openpyxl import Workbook
p = json.loads(sys.stdin.buffer.read().decode("utf-8"))
wb = Workbook(); ws = wb.active; ws.title = "Sheet1"
for ri, row in enumerate([p["headers"], *p["rows"]], start=1):
    for ci, v in enumerate(row, start=1):
        c = ws.cell(row=ri, column=ci, value="" if v is None else str(v))
        c.data_type = "s"; c.number_format = "@"
os.makedirs(os.path.dirname(p["outPath"]), exist_ok=True)
tmp = p["outPath"] + ".tmp"
wb.save(tmp); wb.close(); os.replace(tmp, p["outPath"])`;

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const emptyPool = (): PoolState => ({
  wechatAccounts: [], wechatTargets: [], wechatGroups: [],
  socialLinks: {
    douyinAuthors: [], douyinWorks: [], xhsAuthors: [], xhsNotes: [], sphAuthors: [], sphWorks: [],
  },
  runtimeCache: {},
});

function normalizePool(raw: unknown): PoolState {
  if (!raw || typeof raw !== 'object') return emptyPool();
  const s = raw as Partial<PoolState>;
  const sl = s.socialLinks;
  const rawDb = s.defaultBrowsers;
  const isPlainDb = rawDb && typeof rawDb === 'object' && !Array.isArray(rawDb);
  const defaultBrowsers = isPlainDb
    ? Object.fromEntries(Object.entries(rawDb).filter(([, v]) => typeof v === 'string'))
    : undefined;
  return {
    wechatAccounts: arr(s.wechatAccounts),
    wechatTargets: arr(s.wechatTargets),
    wechatGroups: arr(s.wechatGroups),
    socialLinks: {
      douyinAuthors: arr(sl?.douyinAuthors), douyinWorks: arr(sl?.douyinWorks),
      xhsAuthors: arr(sl?.xhsAuthors), xhsNotes: arr(sl?.xhsNotes),
      sphAuthors: arr(sl?.sphAuthors), sphWorks: arr(sl?.sphWorks),
    },
    ...(defaultBrowsers ? { defaultBrowsers } : {}),
    runtimeCache: s.runtimeCache && typeof s.runtimeCache === 'object' ? s.runtimeCache : {},
  };
}

function readJson(path: string): Record<string, any> | null {
  try {
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

const poolFileOf = (root: string) => resolve(root, 'data/private/link-qa/pool.json');

export type ImportCaseEntry = {
  path: string;
  absPath: string;
  platform: 'douyin' | 'shipinhao' | 'wechat' | 'xiaohongshu';
  usage?: string;
  expected?: string;
  skills: string[];
  offlineOnly?: boolean;
  negative?: boolean;
};

const IMPORT_CASE_PLATFORMS: Record<string, ImportCaseEntry['platform']> = {
  douyin: 'douyin',
  dy: 'douyin',
  抖音: 'douyin',
  shipinhao: 'shipinhao',
  sph: 'shipinhao',
  视频号: 'shipinhao',
  wechat: 'wechat',
  wx: 'wechat',
  微信: 'wechat',
  xiaohongshu: 'xiaohongshu',
  xhs: 'xiaohongshu',
  小红书: 'xiaohongshu',
};

export function loadImportCases(root: string, platform?: string): ImportCaseEntry[] {
  const assetsRoot = resolveAssetsRoot(root);
  if (!assetsRoot) return [];
  const targets: ImportCaseEntry['platform'][] = platform
    ? (IMPORT_CASE_PLATFORMS[platform.toLowerCase()] ?? IMPORT_CASE_PLATFORMS[platform]
      ? [IMPORT_CASE_PLATFORMS[platform.toLowerCase()] ?? IMPORT_CASE_PLATFORMS[platform]]
      : [])
    : ['douyin', 'shipinhao', 'wechat', 'xiaohongshu'];
  const out: ImportCaseEntry[] = [];
  for (const plat of targets) {
    const dir = join(assetsRoot, plat, 'import-cases');
    const manifest = join(dir, 'cases.json');
    if (!existsSync(manifest)) continue;
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
      const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cases) ? parsed.cases : [];
      for (const row of rows) {
        if (!row || typeof row.path !== 'string' || !row.path.trim()) continue;
        const absPath = resolve(dir, row.path);
        if (!existsSync(absPath)) continue;
        out.push({
          path: row.path,
          absPath,
          platform: plat,
          usage: typeof row.usage === 'string' ? row.usage : undefined,
          expected: typeof row.expected === 'string' ? row.expected : undefined,
          skills: Array.isArray(row.skills) ? row.skills.map((s: unknown) => String(s).trim()).filter(Boolean) : [],
          offlineOnly: Boolean(row.offlineOnly),
          negative: typeof row.negative === 'boolean' ? row.negative : undefined,
        });
      }
    } catch {
      // 单个清单解析失败不阻断其余平台
    }
  }
  return out;
}

export function pickImportCaseFile(
  root: string,
  opts: {
    skillId: string;
    platform?: string;
    negative?: boolean;
    preferAuthor?: boolean;
    acceptExts?: string[];
  },
): ImportCaseEntry | undefined {
  const slug = opts.skillId.split('.').pop()?.toLowerCase() ?? opts.skillId.toLowerCase();
  const inferredPlat =
    opts.platform ??
    (slug.startsWith('dy-') ? 'douyin'
      : slug.startsWith('sph-') ? 'shipinhao'
        : slug.startsWith('xhs-') ? 'xiaohongshu'
          : slug.startsWith('wx') || slug.includes('wechat') ? 'wechat'
            : undefined);
  const all = loadImportCases(root, inferredPlat).filter(
    (c) => !c.offlineOnly && c.skills.some((s) => s.toLowerCase() === slug || s.toLowerCase() === opts.skillId.toLowerCase()),
  );
  if (!all.length) return undefined;

  const exts = (opts.acceptExts ?? []).map((e) => e.toLowerCase().replace(/^\./, '')).filter(Boolean);
  const byExt = exts.length
    ? all.filter((c) => exts.includes(c.path.split('.').pop()?.toLowerCase() ?? ''))
    : all;
  const pool = byExt.length ? byExt : all;

  const isNegCase = (c: ImportCaseEntry) =>
    typeof c.negative === 'boolean'
      ? c.negative
      : /^edge[/\\]/i.test(c.path) && /invalid|empty|missing|error|cross-platform/i.test(c.path);
  const candidates = opts.negative ? pool.filter(isNegCase) : pool.filter((c) => !isNegCase(c));
  const list = candidates.length ? candidates : (opts.negative ? [] : pool);
  if (!list.length) return undefined;

  if (opts.preferAuthor !== undefined && !opts.negative) {
    const preferred = list.find((c) => (opts.preferAuthor ? /author/i.test(c.path) : /work|note|video/i.test(c.path)));
    if (preferred) return preferred;
  }
  return list[0];
}

export function resolveAssetsRoot(root: string): string | undefined {
  const candidates = [
    process.env.WANXIANG_QA_ASSETS?.trim() || '',
    resolve(root, '../wanxiang-qa-assets'),
    resolve(root, 'data/private/wanxiang-qa-assets'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'catalog.json')) || existsSync(join(dir, 'common', 'copywriting.json'))) {
      return dir;
    }
  }
  return undefined;
}

function listMediaFiles(dir: string, exts: Set<string>): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((n) => exts.has(extname(n).toLowerCase()))
      .sort()
      .map((n) => resolve(dir, n));
  } catch {
    return [];
  }
}

function shuffleArr<T>(input: T[]): T[] {
  const out = [...input];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm']);

function toMomentItem(
  raw: Record<string, any> | string,
  assetsRoot: string,
): MomentItem {
  if (typeof raw === 'string') return { text: raw, media: [] };
  const text = typeof raw.text === 'string' ? raw.text : '';
  const media: MomentMediaItem[] = [];
  if (Array.isArray(raw.media)) {
    for (const m of raw.media) {
      if (!m || typeof m !== 'object') continue;
      const rel = String(m.path ?? '').trim();
      if (!rel) continue;
      media.push({ kind: m.kind === 'video' ? 'video' : 'image', path: resolve(assetsRoot, rel) });
    }
  } else if (Array.isArray(raw.images)) {
    for (const rel of raw.images) {
      if (typeof rel === 'string' && rel.trim()) {
        media.push({ kind: 'image', path: resolve(assetsRoot, rel.trim()) });
      }
    }
  }
  return { text, media };
}

export function composeMoments(
  root: string,
  opts?: ComposeMomentsOptions,
): {
  spec: string;
  items: MomentItem[];
  mediaFiles: string[];
  missingFiles: string[];
} {
  const assetsRoot = resolveAssetsRoot(root);
  const copywriting = assetsRoot ? (readJson(join(assetsRoot, 'common', 'copywriting.json')) ?? {}) : {};
  const mediaFiles = new Set<string>();
  const missingFiles = new Set<string>();
  const track = (item: MomentItem, checkExists = true): MomentItem => {
    if (checkExists) {
      for (const m of item.media) {
        if (existsSync(m.path)) mediaFiles.add(m.path);
        else missingFiles.add(m.path);
      }
    }
    return item;
  };

  const dailyImgs = assetsRoot ? listMediaFiles(join(assetsRoot, 'media', 'moments-daily'), IMAGE_EXTS) : [];
  const numberedImgs = assetsRoot ? listMediaFiles(join(assetsRoot, 'media', 'images'), IMAGE_EXTS) : [];
  const allImgs = [...dailyImgs, ...numberedImgs];
  const allVideos = assetsRoot ? listMediaFiles(join(assetsRoot, 'media', 'videos'), VIDEO_EXTS) : [];

  const textPool = arr<unknown>(copywriting.moments_text).map(String).filter((s) => s.trim());
  const galleryPool = assetsRoot ? arr<any>(copywriting.moments_gallery).map((r) => toMomentItem(r, assetsRoot)) : [];
  const mixPool = assetsRoot ? arr<any>(copywriting.moments_mix_55).map((r) => toMomentItem(r, assetsRoot)) : [];

  const imgGroupsByCount = (n: number): MomentItem[] => {
    const out: MomentItem[] = [];
    for (const g of [...galleryPool, ...mixPool]) {
      if (g.media.length === n && g.media.every((m) => m.kind === 'image')) out.push(g);
    }
    return out;
  };
  const videoPool: MomentItem[] = [
    ...mixPool.filter((g) => g.media.length === 1 && g.media[0].kind === 'video'),
    ...allVideos
      .filter((vp) => !mixPool.some((g) => g.media.some((m) => m.path === vp)))
      .map((vp, i) => ({ text: `测试视频动态 ${i + 1}`, media: [{ kind: 'video' as const, path: vp }] })),
  ];

  // 负向原子原语：直接交给客户端与技能做真实拒绝测试
  if (opts?.negative) {
    const kind = opts.negative;
    if (kind === 'empty') {
      return { spec: 'negative:empty', items: [{ text: '   ', media: [] }], mediaFiles: [], missingFiles: [] };
    }
    if (kind === 'missing-file') {
      const missingPath = resolve(root, 'data/private/link-qa/nonexistent-qa-media.png');
      return {
        spec: 'negative:missing-file',
        items: [{ text: '负向对照：缺失媒体路径应拦截。', media: [{ kind: 'image', path: missingPath }] }],
        mediaFiles: [],
        missingFiles: [],
      };
    }
    if (kind === 'img10') {
      const chosen = allImgs.slice(0, 10);
      while (chosen.length < 10 && allImgs.length) chosen.push(allImgs[chosen.length % allImgs.length]);
      if (chosen.length < 10) {
        for (let i = chosen.length + 1; i <= 10; i++) {
          const fp = resolve(root, `data/private/link-qa/missing-img-${i}.png`);
          chosen.push(fp);
        }
      }
      const item = track({
        text: '负向对照：十图超限应拦截。',
        media: chosen.map((p) => ({ kind: 'image', path: p })),
      });
      return { spec: 'negative:img10', items: [item], mediaFiles: [...mediaFiles], missingFiles: [...missingFiles] };
    }
    if (kind === 'video2') {
      const chosen = allVideos.slice(0, 2);
      const item = track({
        text: '负向对照：双视频超限应拦截。',
        media: chosen.map((p) => ({ kind: 'video', path: p })),
      });
      if (chosen.length < 2) missingFiles.add(resolve(assetsRoot ?? root, 'media/videos/missing-second.mp4'));
      return { spec: 'negative:video2', items: [item], mediaFiles: [...mediaFiles], missingFiles: [...missingFiles] };
    }
    if (kind === 'mix') {
      const media: MomentMediaItem[] = [];
      if (allImgs[0]) media.push({ kind: 'image', path: allImgs[0] });
      else missingFiles.add(resolve(assetsRoot ?? root, 'media/moments-daily/missing-1.png'));
      if (allVideos[0]) media.push({ kind: 'video', path: allVideos[0] });
      else missingFiles.add(resolve(assetsRoot ?? root, 'media/videos/missing-1.mp4'));
      const item = track({ text: '负向对照：同条图片与视频混排应拦截。', media });
      return { spec: 'negative:mix', items: [item], mediaFiles: [...mediaFiles], missingFiles: [...missingFiles] };
    }
  }

  // 解析自由拼料 spec，未传时根据 count 或默认 text:1,img1:1
  const fallbackTexts = ['今天天气不错，出门走走。', '午后喝杯手冲，记录一下。'];
  let effectiveSpec = (opts?.spec ?? '').trim();
  if (!effectiveSpec) {
    const n = opts?.count;
    if (n === 1) effectiveSpec = 'img1:1';
    else if (!n || n === 2) effectiveSpec = 'text:1,img1:1';
    else if (mixPool.length >= n) effectiveSpec = `mix:${n}`;
    else effectiveSpec = `text:1,img1:${Math.max(1, n - 1)}`;
  }

  const tokens = effectiveSpec.split(/[,，;；]+/).map((s) => s.trim()).filter(Boolean);
  const cursors = new Map<string, { list: MomentItem[]; index: number }>();
  const nextFrom = (key: string, pool: MomentItem[]): MomentItem | undefined => {
    if (!pool.length) return undefined;
    let cursor = cursors.get(key);
    if (!cursor) {
      cursor = { list: opts?.shuffle ? shuffleArr(pool) : pool, index: 0 };
      cursors.set(key, cursor);
    }
    return cursor.list[cursor.index++ % cursor.list.length];
  };
  const nextTextItem = (idx: number): MomentItem => {
    const basePool = textPool.length ? textPool : fallbackTexts;
    const raw = basePool[idx % basePool.length];
    return { text: idx < basePool.length ? raw : `${raw}（${idx + 1}）`, media: [] };
  };
  const numberedMap = new Map(numberedImgs.map((p) => [basename(p).toLowerCase(), p]));

  const items: MomentItem[] = [];
  const shortfall = new Map<MomentItem, string>();
  let textSeq = 0;
  for (const tok of tokens) {
    const [rawAtom, rawN] = tok.split(':').map((s) => s.trim());
    const atom = rawAtom.toLowerCase();
    const qty = rawN === undefined ? 1 : Number(rawN);
    const start = items.length;
    if (!Number.isInteger(qty) || qty < 1) {
      throw new Error(`无效的朋友圈拼料数量：${tok}`);
    }
    if (atom === 'text') {
      for (let i = 0; i < qty; i++) items.push(track(nextTextItem(textSeq++)));
    } else if (atom === 'blank') {
      const singles = imgGroupsByCount(1);
      for (let i = 0; i < qty; i++) {
        const src = nextFrom('blank', singles);
        const imgPath = src?.media[0]?.path ?? allImgs[i % Math.max(1, allImgs.length)];
        if (imgPath) items.push(track({ text: '', media: [{ kind: 'image', path: imgPath }] }));
        else items.push({ text: '', media: [] });
      }
    } else if (atom === 'order') {
      const seq = ['qa-img-03.png', 'qa-img-01.png', 'qa-img-02.png']
        .map((n) => numberedMap.get(n))
        .filter((p): p is string => Boolean(p));
      const media = (seq.length === 3 ? seq : allImgs.slice(0, 3))
        .map((p) => ({ kind: 'image' as const, path: p }));
      for (let i = 0; i < qty; i++) {
        items.push(track({
          text: qty === 1 ? '图序核对：按 03→01→02 依次展示。' : `图序核对 ${i + 1}：按 03→01→02 依次展示。`,
          media: media.map((m) => ({ ...m })),
        }));
      }
    } else if (atom === 'video') {
      for (let i = 0; i < qty; i++) {
        const picked = nextFrom('video', videoPool);
        if (picked) items.push(track({ text: picked.text, media: picked.media.map((m) => ({ ...m })) }));
        else items.push({ text: '', media: [] });
      }
    } else if (atom === 'mix') {
      const src = mixPool.length ? mixPool : [...galleryPool, ...videoPool];
      for (let i = 0; i < qty; i++) {
        const picked = nextFrom('mix', src);
        if (picked) items.push(track({ text: picked.text, media: picked.media.map((m) => ({ ...m })) }));
        else items.push({ text: '', media: [] });
      }
    } else if (/^img([1-9])$/.test(atom)) {
      const n = Number(atom.slice(3));
      const exactPool = imgGroupsByCount(n);
      for (let i = 0; i < qty; i++) {
        const picked = nextFrom(atom, exactPool);
        if (picked) {
          items.push(track({ text: picked.text, media: picked.media.map((m) => ({ ...m })) }));
        } else {
          const offset = (i * n) % Math.max(1, allImgs.length);
          const chosen: MomentMediaItem[] = [];
          for (let k = 0; k < n && k < allImgs.length; k++) {
            chosen.push({ kind: 'image', path: allImgs[(offset + k) % allImgs.length] });
          }
          const baseText = (textPool[i % Math.max(1, textPool.length)] ?? fallbackTexts[0]);
          items.push(track({ text: baseText, media: chosen }));
        }
      }
    } else {
      throw new Error(`不支持的朋友圈拼料原子：${atom}（支持 text、blank、order、img1..img9、video、mix）`);
    }
    const required = atom === 'text' ? 0 : atom === 'order' ? 3 :
      atom.startsWith('img') ? Number(atom.slice(3)) : 1;
    for (const item of items.slice(start)) {
      if (item.media.length < required) shortfall.set(item, atom);
    }
  }

  const finalItems = opts?.count !== undefined && opts.count > 0 && opts.spec && items.length > opts.count
    ? items.slice(0, opts.count)
    : items;
  if (finalItems.length !== items.length) {
    const active = new Set(finalItems.flatMap((it) => it.media.map((m) => m.path)));
    for (const f of [...mediaFiles]) if (!active.has(f)) mediaFiles.delete(f);
    for (const f of [...missingFiles]) if (!active.has(f)) missingFiles.delete(f);
  }

  for (const item of finalItems) {
    const absent = shortfall.get(item);
    if (absent) missingFiles.add(`缺少素材：${absent}`);
  }
  return {
    spec: effectiveSpec,
    items: finalItems,
    mediaFiles: [...mediaFiles],
    missingFiles: [...missingFiles],
  };
}

export function pickWechatMeta(
  root: string,
  accountIds?: string[],
): { labels: string[]; friends: string[] } {
  const assetsRoot = resolveAssetsRoot(root);
  const accDoc = assetsRoot ? readJson(join(assetsRoot, 'wechat', 'accounts.json')) : null;
  const selfSet = new Set((accountIds ?? []).map((x) => String(x).trim()).filter(Boolean));
  const labelSet = new Set<string>();
  const accounts = arr<any>(accDoc?.accounts);
  const matchedAccounts = selfSet.size
    ? accounts.filter((a) => selfSet.has(String(a?.wechatId ?? '')) || selfSet.has(String(a?.wxid ?? '')))
    : accounts;
  for (const a of (matchedAccounts.length ? matchedAccounts : accounts)) {
    for (const lb of arr<unknown>(a?.labels)) {
      const s = String(lb ?? '').trim();
      if (s) labelSet.add(s);
    }
  }
  const friendSet = new Set<string>();
  const { privatePool } = loadPool(root);
  const candidates = [
    ...arr<any>(accDoc?.targets).map((t) => String(t?.id ?? '').trim()),
    ...privatePool.wechatTargets.filter((t) => t.kind !== 'fake').map((t) => String(t.id ?? '').trim()),
  ];
  for (const id of candidates) {
    if (id && !selfSet.has(id)) friendSet.add(id);
  }
  return { labels: [...labelSet], friends: [...friendSet] };
}

export function loadPool(root: string): {
  generic: Record<string, any>; privatePool: PoolState; poolPath: string;
} {
  const assetDirs = [
    process.env.WANXIANG_QA_ASSETS?.trim() || '',
    resolve(root, '../wanxiang-qa-assets'),
  ].filter(Boolean);
  let generic = structuredClone(DEFAULT_GENERIC);
  for (const dir of assetDirs) {
    const loaded = readJson(join(dir, 'common', 'pool', 'generic.json'));
    if (loaded) { generic = { ...generic, ...loaded }; break; }
  }
  let sharedTargets: PoolState | null = null;
  for (const dir of assetDirs) {
    const loaded = readJson(join(dir, 'common', 'pool', 'targets.json'));
    if (loaded) { sharedTargets = normalizePool(loaded); break; }
  }
  const mergeShared = (cur: PoolState): PoolState => {
    if (!sharedTargets) return cur;
    return {
      ...cur,
      wechatAccounts: cur.wechatAccounts.length ? cur.wechatAccounts : sharedTargets.wechatAccounts.map((x) => ({ ...x })),
      wechatTargets: cur.wechatTargets.length ? cur.wechatTargets : sharedTargets.wechatTargets.map((x) => ({ ...x })),
      wechatGroups: cur.wechatGroups.length ? cur.wechatGroups : [...sharedTargets.wechatGroups],
      socialLinks: {
        douyinAuthors: cur.socialLinks.douyinAuthors.length ? cur.socialLinks.douyinAuthors : [...sharedTargets.socialLinks.douyinAuthors],
        douyinWorks: cur.socialLinks.douyinWorks.length ? cur.socialLinks.douyinWorks : [...sharedTargets.socialLinks.douyinWorks],
        xhsAuthors: cur.socialLinks.xhsAuthors.length ? cur.socialLinks.xhsAuthors : [...sharedTargets.socialLinks.xhsAuthors],
        xhsNotes: cur.socialLinks.xhsNotes.length ? cur.socialLinks.xhsNotes : [...sharedTargets.socialLinks.xhsNotes],
        sphAuthors: cur.socialLinks.sphAuthors.length ? cur.socialLinks.sphAuthors : [...sharedTargets.socialLinks.sphAuthors],
        sphWorks: cur.socialLinks.sphWorks.length ? cur.socialLinks.sphWorks : [...sharedTargets.socialLinks.sphWorks],
      },
    };
  };
  const poolPath = poolFileOf(root);
  if (!existsSync(poolPath)) {
    const initial = emptyPool();
    mkdirSync(dirname(poolPath), { recursive: true });
    writeFileSync(poolPath, JSON.stringify(initial, null, 2) + '\n', 'utf8');
    return { generic, privatePool: mergeShared(initial), poolPath };
  }
  return { generic, privatePool: mergeShared(normalizePool(readJson(poolPath))), poolPath };
}

export function savePool(root: string, pool: PoolState): string {
  const poolPath = poolFileOf(root);
  mkdirSync(dirname(poolPath), { recursive: true });
  const tmp = `${poolPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(normalizePool(pool), null, 2) + '\n', 'utf8');
  renameSync(tmp, poolPath);
  return poolPath;
}

export function isArtifactExpired(entry: RuntimeArtifactEntry | undefined, now: Date = new Date()): boolean {
  if (!entry?.expiresAt) return false;
  const ts = Date.parse(entry.expiresAt);
  if (!Number.isFinite(ts)) return false;
  return ts <= now.getTime();
}

export function recordArtifact(
  root: string, key: string, entry: RuntimeArtifactEntry,
): void {
  const { privatePool } = loadPool(root);
  const ttlHours = ARTIFACT_TTL_HOURS[entry.artifactType] ?? 72;
  const expiresAt = entry.expiresAt ?? new Date(Date.now() + ttlHours * 3600_000).toISOString();
  const consumers = entry.consumers ?? ARTIFACT_CONSUMERS[entry.artifactType];
  privatePool.runtimeCache[key] = {
    ...entry,
    schemaVersion: entry.schemaVersion ?? 1,
    expiresAt,
    ...(consumers?.length ? { consumers: [...consumers] } : {}),
  };
  savePool(root, privatePool);
}

export function readValidArtifacts(
  root: string,
  opts: {
    artifactType: ArtifactType;
    device?: string;
    environment?: string;
    accountId?: string;
    skillId?: string;
    consumerSkillId?: string;
    includeExpired?: boolean;
    now?: Date;
  },
): Array<{ key: string; entry: RuntimeArtifactEntry }> {
  const { privatePool } = loadPool(root);
  const now = opts.now ?? new Date();
  return Object.entries(privatePool.runtimeCache)
    .filter(([, e]) => {
      if (!e || e.artifactType !== opts.artifactType) return false;
      if (opts.device && e.device !== opts.device) return false;
      if (opts.environment && e.environment !== opts.environment) return false;
      if (opts.accountId && e.accountId !== opts.accountId) return false;
      if (opts.skillId && e.skillId !== opts.skillId) return false;
      if (opts.consumerSkillId && e.consumers?.length && !e.consumers.includes(opts.consumerSkillId)) return false;
      if (!opts.includeExpired && isArtifactExpired(e, now)) return false;
      return true;
    })
    .sort(([, a], [, b]) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
    .map(([key, entry]) => ({ key, entry }));
}

export function pruneExpiredArtifacts(root: string, now: Date = new Date()): number {
  const { privatePool } = loadPool(root);
  let removed = 0;
  for (const [key, entry] of Object.entries(privatePool.runtimeCache)) {
    if (isArtifactExpired(entry, now)) {
      delete privatePool.runtimeCache[key];
      removed++;
    }
  }
  if (removed > 0) savePool(root, privatePool);
  return removed;
}

export function pickWechatTargets(
  root: string,
  opts?: { count?: number; includeFake?: boolean; explicitTargets?: TargetEntry[] },
): TargetEntry[] {
  if (opts?.explicitTargets?.length) return opts.explicitTargets.map((item) => ({ ...item }));
  const { generic, privatePool } = loadPool(root);
  const reals = privatePool.wechatTargets.map((item) => ({ ...item }));
  const rawFakes = arr<unknown>(generic.safeFakeWechatIds).length
    ? arr<unknown>(generic.safeFakeWechatIds) : DEFAULT_GENERIC.safeFakeWechatIds;
  const fakes: TargetEntry[] = rawFakes.map((id: unknown) => ({ id: String(id), kind: 'fake' }));
  if (opts?.count === undefined) {
    if (!reals.length) return [fakes[0]];
    return opts?.includeFake ? [...reals, ...fakes] : reals;
  }
  const wanted = Math.max(0, Math.floor(opts.count));
  if (!wanted) return [];
  const pool = opts?.includeFake || reals.length < wanted ? [...reals, ...fakes] : reals;
  const src = pool.length ? pool : fakes;
  return Array.from({ length: wanted }, (_, i) => ({ ...src[i % src.length] }));
}

function writeXlsx(
  outPath: string, headers: string[], rows: string[][], errLabel: string,
): string {
  mkdirSync(dirname(outPath), { recursive: true });
  const res = spawnSync('python', ['-c', WRITE_XLSX_PY], {
    input: JSON.stringify({ outPath, headers, rows }),
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (res.error || res.status !== 0) {
    const reason = (res.stderr || res.error?.message || '未知错误').trim().slice(0, 120);
    throw new Error(`${errLabel}：${reason}`);
  }
  return outPath;
}

export function writeTempWorkbook(
  root: string, runId: string, headers: string[], rows: unknown[][], filename: string,
): string {
  const outPath = resolve(root, 'data/private/link-qa/runs', runId, filename);
  return writeXlsx(outPath, headers, rows, '生成测试表格失败');
}

export function readTemplateHeaders(root: string, templateUrl: string): string[] | undefined {
  const url = String(templateUrl ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return undefined;
  const hash = createHash('sha256').update(url).digest('hex').slice(0, 16);
  const cacheDir = resolve(root, 'data/private/link-qa/template-headers');
  const cacheFile = resolve(cacheDir, `${hash}.json`);
  try {
    if (existsSync(cacheFile)) {
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (Array.isArray(parsed?.headers) && parsed.headers.length) {
        return parsed.headers.map((h: unknown) => String(h ?? '').trim()).filter(Boolean);
      }
    }
  } catch {
    // 缓存损坏时重新拉取模板表头。
  }
  const py = `import json, sys, tempfile, urllib.request, os, openpyxl
url = sys.argv[1]
fd, tmp = tempfile.mkstemp(suffix=".xlsx"); os.close(fd)
try:
    urllib.request.urlretrieve(url, tmp)
    wb = openpyxl.load_workbook(tmp, read_only=True, data_only=True)
    ws = wb.active
    row = next(ws.iter_rows(min_row=1, max_row=1, values_only=True), ())
    wb.close()
    print(json.dumps(["" if c is None else str(c).strip() for c in row], ensure_ascii=False))
finally:
    if os.path.exists(tmp): os.unlink(tmp)`;
  try {
    const res = spawnSync('python', ['-c', py, url], { encoding: 'utf8', timeout: 10000, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (res.status !== 0 || !res.stdout?.trim()) return undefined;
    const headers = JSON.parse(res.stdout.trim().split(/\r?\n/).pop()!);
    if (!Array.isArray(headers)) return undefined;
    const clean = headers.map((h: unknown) => String(h ?? '').trim()).filter(Boolean);
    if (!clean.length) return undefined;
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify({ url, headers: clean, cachedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
    return clean;
  } catch {
    return undefined;
  }
}

export function buildRowsForTemplate(
  headers: string[],
  ctx: { account?: string; group?: string; targets: TargetEntry[]; message?: string; tag?: string },
): unknown[][] {
  return ctx.targets.map((t) =>
    headers.map((raw) => {
      const h = raw.trim();
      if (/好友微信号/.test(h)) return t.id ?? '';
      if (/群名|群聊/.test(h)) return ctx.group ?? '';
      if (/微信号/.test(h)) {
        return headers.some((x) => /好友微信号/.test(x)) ? (ctx.account ?? '') : (t.id ?? '');
      }
      if (/昵称/.test(h)) return t.id ?? '';
      if (/原备注/.test(h)) return '';
      if (/备注前缀|前缀/.test(h)) return t.prefix ?? '';
      if (/新备注|备注名|备注/.test(h)) return t.remark ?? '';
      if (/标签/.test(h)) return ctx.tag ?? '';
      if (/消息\s*1$|^消息$/.test(h)) return ctx.message ?? '你好，这是一条测试消息。';
      return '';
    }),
  );
}

export function writeTempTargetsWorkbook(
  root: string, runId: string, targets: TargetEntry[], filename = 'wechat-targets.xlsx',
): string {
  const outPath = resolve(root, 'data/private/link-qa/runs', runId, filename);
  const rows = targets.map((t) => [t.id ?? '', t.remark ?? '', t.prefix ?? '']);
  return writeXlsx(outPath, XLSX_HEADERS, rows, '生成微信目标表格失败');
}

export function writeTempLinksWorkbook(
  root: string, runId: string, links: string[], filename = 'links-import.xlsx',
): string {
  const outPath = resolve(root, 'data/private/link-qa/runs', runId, filename);
  const rows = links.map((link) => [String(link ?? '')]);
  return writeXlsx(outPath, ['链接'], rows, '生成链接导入表格失败');
}

const strOf = (v: unknown): string => (v == null ? '' : String(v).trim());
function firstMatch(row: Record<string, any>, keys: string[], re?: RegExp): string {
  for (const k of keys) {
    const val = strOf(row[k]);
    if (val && (!re || re.test(val))) return val;
  }
  return '';
}

export function xhsLinkId(value: unknown, author = false): string | undefined {
  const pattern = author
    ? /^https?:\/\/(?:www\.)?xiaohongshu\.com\/user\/profile\/([a-f0-9]{24})\/?(?:[?#]|$)/i
    : /^https?:\/\/(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?(?:[?#]|$)/i;
  return String(value ?? '').trim().match(pattern)?.[1].toLowerCase();
}

export function extractSocialArtifacts(
  rows: Record<string, any[]> | undefined,
  platform: 'douyin' | 'xhs' | 'sph',
  sourceSkillId?: string,
): Partial<Record<ArtifactType, string[]>> {
  const buckets = new Map<ArtifactType, Set<string>>();
  const add = (type: ArtifactType, val: string) => {
    const clean = val.trim();
    if (!clean) return;
    let set = buckets.get(type);
    if (!set) { set = new Set(); buckets.set(type, set); }
    set.add(clean);
  };
  for (const [kind, table] of Object.entries(rows ?? {})) {
    if (platform === 'xhs' && /comment|custom|action|duplicate/i.test(kind)) continue;
    if (!Array.isArray(table)) continue;
    for (const raw of table) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, any>;
      if (platform === 'douyin') {
        const workUrl = firstMatch(row, ['video_url', 'videoUrl', 'work_url', 'url'], /\/video\/|\/note\/|\/article\/|modal_id=/i);
        if (workUrl) add('douyin_work_url', workUrl);
        else {
          const vid = strOf(row.video_id);
          if (/^\d+$/.test(vid)) add('douyin_work_url', `https://www.douyin.com/video/${vid}`);
        }
        const authorUrl = firstMatch(row, ['author_url', 'authorUrl'], /\/user\//i);
        if (authorUrl) add('douyin_author_url', authorUrl);
        else {
          const secUid = firstMatch(row, ['sec_uid', 'author_sec_uid']);
          if (secUid) add('douyin_author_url', `https://www.douyin.com/user/${secUid}`);
        }
      } else if (platform === 'xhs') {
        const candidateNoteUrl = firstMatch(row, ['note_url', 'video_url', 'work_url', 'url']);
        const linkId = xhsLinkId(candidateNoteUrl);
        const nid = firstMatch(row, ['video_id', 'note_id'], /^[a-f0-9]{24}$/i)?.toLowerCase();
        if (linkId && nid && linkId !== nid) continue;
        if (linkId || nid) add('xhs_note_url', 'https://www.xiaohongshu.com/explore/' + (linkId || nid));
        const authorUrl = firstMatch(row, ['author_url', 'user_url', 'authorUrl'], /\/user\/profile\//i);
        const authorId = xhsLinkId(authorUrl, true);
        if (authorId) add('xhs_author_url', 'https://www.xiaohongshu.com/user/profile/' + authorId);
        else if (sourceSkillId === ARTIFACT_PRODUCERS.xhs_author_url?.skillId) {
          const aid = firstMatch(row, ['author_id', 'user_id'], /^[a-f0-9]{24}$/i);
          if (aid) add('xhs_author_url', `https://www.xiaohongshu.com/user/profile/${aid}`);
        }
      } else {
        const workUrl = firstMatch(row, ['video_url', 'work_url']);
        if (workUrl) add('sph_work_url', workUrl);
        const authorUrl = firstMatch(row, ['author_url']);
        if (authorUrl && sourceSkillId === ARTIFACT_PRODUCERS.sph_author_url?.skillId) add('sph_author_url', authorUrl);
      }
    }
  }
  const out: Partial<Record<ArtifactType, string[]>> = {};
  for (const [k, set] of buckets) {
    if (set.size > 0) out[k] = [...set];
  }
  return out;
}

const MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.mp4', '.mov', '.avi', '.mkv', '.webm']);
const SCP_SIZE_THRESHOLD = 512 * 1024;

function shouldUseScpCache(localPath: string, opts?: { mode?: 'auto' | 'inline' | 'scp'; runner?: typeof spawnSync }): boolean {
  if (opts?.mode === 'inline') return false;
  if (opts?.mode === 'scp') return true;
  if (opts?.runner) return false;
  if (MEDIA_EXTS.has(extname(localPath).toLowerCase())) return true;
  try {
    return statSync(localPath).size > SCP_SIZE_THRESHOLD;
  } catch {
    return false;
  }
}

function fileSha256(localPath: string): string {
  return createHash('sha256').update(readFileSync(localPath)).digest('hex');
}

function runRemotePsEncoded(
  sshHost: string,
  psScript: string,
  runner: typeof spawnSync,
  opts?: { input?: string; timeout?: number },
) {
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  return runner(
    'ssh',
    [sshHost, 'powershell', '-NoProfile', '-EncodedCommand', encoded],
    { input: opts?.input, encoding: 'utf8', timeout: opts?.timeout ?? 20000 },
  );
}

export function stageFileForDevice(
  device: 'local' | 'test-pc',
  localPath: string,
  runId: string,
  opts?: { sshHost?: string; runner?: typeof spawnSync; mode?: 'auto' | 'inline' | 'scp' },
): string {
  if (device === 'local') return localPath;
  const sshHost = opts?.sshHost ?? 'test-pc';
  const runner = opts?.runner ?? spawnSync;
  const safeFile = basename(localPath).replace(/[^a-zA-Z0-9_.-]/g, '_');

  if (shouldUseScpCache(localPath, opts)) {
    const sha = fileSha256(localPath);
    const cacheName = `${sha.slice(0, 16)}-${safeFile}`;
    const checkScript = [
      "$ErrorActionPreference = 'Stop'",
      "$dir = Join-Path $env:TEMP 'wanxiang-link-qa-media'",
      'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
      `$dst = Join-Path $dir '${cacheName}'`,
      'if (Test-Path -LiteralPath $dst -PathType Leaf) {',
      '  $h = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLowerInvariant()',
      `  if ($h -eq '${sha}') { Write-Output ('HIT|' + $dst); exit 0 }`,
      '}',
      "Write-Output ('MISS|' + $dir)",
    ].join('; ');
    const checkRes = runRemotePsEncoded(sshHost, checkScript, runner, { timeout: 20000 });
    if (checkRes.error || checkRes.status !== 0 || !checkRes.stdout?.trim()) {
      const reason = checkRes.error?.message || checkRes.stderr?.trim().split(/\r?\n/)[0] || '远端缓存检查失败';
      throw new Error('检查测试机媒体缓存失败：' + reason);
    }
    const checkLine = checkRes.stdout.trim().split(/\r?\n/).pop()!;
    if (checkLine.startsWith('HIT|')) return checkLine.slice(4);
    const remoteDir = checkLine.startsWith('MISS|') ? checkLine.slice(5) : '';
    if (!remoteDir) throw new Error('未能解析测试机媒体缓存目录');

    const tmpName = `${cacheName}.tmp-${process.pid}-${Date.now()}`;
    const remoteTmp = `${remoteDir.replace(/\\/g, '/')}/${tmpName}`;
    const scpRes = runner(
      'scp',
      ['-B', '-q', '-oBatchMode=yes', '-oConnectTimeout=10', resolve(localPath), `${sshHost}:${remoteTmp}`],
      { encoding: 'utf8', timeout: 120000 },
    );
    if (scpRes.error || scpRes.status !== 0) {
      const reason = scpRes.error?.message || scpRes.stderr?.trim().split(/\r?\n/)[0] || 'SCP 传输失败';
      throw new Error(`上传媒体文件失败（${safeFile}）：${reason}`);
    }

    const commitScript = [
      "$ErrorActionPreference = 'Stop'",
      `$dir = Join-Path $env:TEMP 'wanxiang-link-qa-media'`,
      `$tmp = Join-Path $dir '${tmpName}'`,
      `$dst = Join-Path $dir '${cacheName}'`,
      'if (!(Test-Path -LiteralPath $tmp -PathType Leaf)) { throw "临时文件缺失" }',
      '$h = (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash.ToLowerInvariant()',
      `if ($h -ne '${sha}') { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; throw "远端哈希校验失败" }`,
      'Move-Item -LiteralPath $tmp -Destination $dst -Force',
      'Write-Output $dst',
    ].join('; ');
    const commitRes = runRemotePsEncoded(sshHost, commitScript, runner, { timeout: 30000 });
    if (commitRes.error || commitRes.status !== 0 || !commitRes.stdout?.trim()) {
      const reason = commitRes.error?.message || commitRes.stderr?.trim().split(/\r?\n/)[0] || '远端落盘失败';
      throw new Error(`校验并落盘媒体失败（${safeFile}）：${reason}`);
    }
    return commitRes.stdout.trim().split(/\r?\n/).pop()!;
  }

  const safeRunId = runId.replace(/[^a-zA-Z0-9_-]/g, '');
  const mkdirScript = [
    "$ErrorActionPreference = 'Stop'",
    "$dir = Join-Path $env:TEMP 'wanxiang-link-qa-runs\\" + safeRunId + "'",
    'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
    'Write-Output $dir',
  ].join('; ');
  const dirRes = runRemotePsEncoded(sshHost, mkdirScript, runner, { timeout: 20000 });
  if (dirRes.error || dirRes.status !== 0 || !dirRes.stdout?.trim()) {
    const reason = dirRes.error?.message || dirRes.stderr?.trim().split(/\r?\n/)[0] || '创建远端目录失败';
    throw new Error('上传临时文件到测试机失败：' + reason);
  }
  const remoteDir = dirRes.stdout.trim().split(/\r?\n/).pop()!;
  const remoteFile = `${remoteDir}\\${safeFile}`;
  const scpTarget = `${remoteDir.replace(/\\/g, '/')}/${safeFile}`;
  const scpRes = runner(
    'scp',
    ['-B', '-q', '-oBatchMode=yes', '-oConnectTimeout=10', resolve(localPath), `${sshHost}:${scpTarget}`],
    { encoding: 'utf8', timeout: 45000 },
  );
  if (scpRes.error || scpRes.status !== 0) {
    const reason = scpRes.error?.message || scpRes.stderr?.trim().split(/\r?\n/)[0] || 'SCP 传输失败';
    throw new Error('上传临时文件到测试机失败：' + reason);
  }
  return remoteFile;
}

function groupByUniqueBasename<T extends { localPath: string }>(items: T[]): T[][] {
  const batches: T[][] = [];
  for (const item of items) {
    const name = basename(item.localPath).toLowerCase();
    const target = batches.find((b) => !b.some((x) => basename(x.localPath).toLowerCase() === name));
    if (target) target.push(item);
    else batches.push([item]);
  }
  return batches;
}

export function stageFilesForDevice(
  device: 'local' | 'test-pc',
  localPaths: string[],
  runId: string,
  opts?: {
    sshHost?: string;
    runner?: typeof spawnSync;
    batchRunner?: typeof spawnSync;
    stageSingle?: typeof stageFileForDevice;
    mode?: 'auto' | 'inline' | 'scp';
  },
): Map<string, string> {
  const unique = [...new Set(localPaths.filter(Boolean))];
  const out = new Map<string, string>();
  if (device === 'local' || !unique.length) {
    for (const p of unique) out.set(p, p);
    return out;
  }
  // 兼容仅注入单文件 mock 的既有单测
  if (opts?.stageSingle && !opts?.batchRunner) {
    for (const p of unique) out.set(p, opts.stageSingle(device, p, runId, opts));
    return out;
  }

  const sshHost = opts?.sshHost ?? 'test-pc';
  const runner = opts?.batchRunner ?? opts?.runner ?? spawnSync;
  const cacheItems: Array<{ idx: number; localPath: string; safeFile: string; sha: string; cacheName: string }> = [];
  const inlinePaths: string[] = [];

  for (const p of unique) {
    const useScp = opts?.mode === 'scp'
      || (opts?.mode !== 'inline' && (Boolean(opts?.batchRunner) || shouldUseScpCache(p, opts)));
    if (useScp) {
      const safeFile = basename(p).replace(/[^a-zA-Z0-9_.-]/g, '_');
      const sha = fileSha256(p);
      cacheItems.push({
        idx: cacheItems.length,
        localPath: p,
        safeFile,
        sha,
        cacheName: `${sha.slice(0, 16)}-${safeFile}`,
      });
    } else {
      inlinePaths.push(p);
    }
  }

  for (const p of inlinePaths) {
    out.set(p, stageFileForDevice(device, p, runId, { sshHost, runner, mode: 'inline' }));
  }

  if (cacheItems.length) {
    const tmpSub = `incoming-${process.pid}-${Date.now()}`;
    const manifestB64 = Buffer.from(
      JSON.stringify(cacheItems.map((it) => ({ idx: it.idx, sha: it.sha, cacheName: it.cacheName }))),
      'utf8',
    ).toString('base64');

    // 步骤 1：仅 1 次 SSH 批量检查 SHA-256 缓存；存在未命中时顺手创建临时目录
    const checkScript = [
      "$ErrorActionPreference = 'Stop'",
      "$dir = Join-Path $env:TEMP 'wanxiang-link-qa-media'",
      'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
      `$items = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${manifestB64}')) | ConvertFrom-Json`,
      '$hasMiss = $false',
      'foreach ($it in $items) {',
      '  $dst = Join-Path $dir $it.cacheName',
      '  if (Test-Path -LiteralPath $dst -PathType Leaf) {',
      '    $h = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLowerInvariant()',
      "    if ($h -eq $it.sha) { Write-Output ('HIT|' + $it.idx + '|' + $dst); continue }",
      '  }',
      '  $hasMiss = $true',
      "  Write-Output ('MISS|' + $it.idx)",
      '}',
      'if ($hasMiss) {',
      `  $tmp = Join-Path $dir '${tmpSub}'`,
      '  New-Item -ItemType Directory -Force -Path $tmp | Out-Null',
      "  Write-Output ('TMP|' + $tmp)",
      '}',
    ].join('; ');

    const checkRes = runRemotePsEncoded(sshHost, checkScript, runner, { timeout: 30000 });
    if (checkRes.error || checkRes.status !== 0 || !checkRes.stdout?.trim()) {
      const reason = checkRes.error?.message || checkRes.stderr?.trim().split(/\r?\n/)[0] || '远端缓存检查失败';
      throw new Error('批量检查测试机媒体缓存失败：' + reason);
    }

    const misses: Array<{ idx: number; localPath: string; safeFile: string; sha: string; cacheName: string; srcName: string }> = [];
    let remoteTmp = '';
    for (const rawLine of checkRes.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('HIT|')) {
        const parts = line.split('|');
        const idx = Number(parts[1]);
        const item = cacheItems[idx];
        const path = parts.slice(2).join('|');
        if (item && path) out.set(item.localPath, path);
      } else if (line.startsWith('MISS|')) {
        const idx = Number(line.slice(5));
        const item = cacheItems[idx];
        if (item) misses.push({ ...item, srcName: basename(item.localPath) });
      } else if (line.startsWith('TMP|')) {
        remoteTmp = line.slice(4);
      }
    }

    if (misses.length) {
      if (!remoteTmp) throw new Error('未能解析测试机媒体临时上传目录');
      const scpDestDir = remoteTmp.replace(/\\/g, '/');
      // 步骤 2：无同名冲突时仅 1 次批量 SCP 传完所有未命中文件
      for (const batch of groupByUniqueBasename(misses)) {
        const scpRes = runner(
          'scp',
          ['-B', '-q', '-oBatchMode=yes', '-oConnectTimeout=10', ...batch.map((m) => resolve(m.localPath)), `${sshHost}:${scpDestDir}/`],
          { encoding: 'utf8', timeout: 180000 },
        );
        if (scpRes.error || scpRes.status !== 0) {
          const reason = scpRes.error?.message || scpRes.stderr?.trim().split(/\r?\n/)[0] || 'SCP 传输失败';
          throw new Error(`批量上传媒体文件失败（${batch.length} 个）：${reason}`);
        }
      }

      // 步骤 3：仅 1 次 SSH 批量校验 SHA-256、原子落盘并清理临时目录
      const commitB64 = Buffer.from(
        JSON.stringify(misses.map((m) => ({ idx: m.idx, sha: m.sha, srcName: m.srcName, cacheName: m.cacheName }))),
        'utf8',
      ).toString('base64');
      const commitScript = [
        "$ErrorActionPreference = 'Stop'",
        "$dir = Join-Path $env:TEMP 'wanxiang-link-qa-media'",
        `$tmp = Join-Path $dir '${tmpSub}'`,
        `$items = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${commitB64}')) | ConvertFrom-Json`,
        'try {',
        '  foreach ($it in $items) {',
        '    $src = Join-Path $tmp $it.srcName',
        '    $dst = Join-Path $dir $it.cacheName',
        '    if (!(Test-Path -LiteralPath $src -PathType Leaf)) { throw ("临时文件缺失: " + $it.srcName) }',
        '    $h = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash.ToLowerInvariant()',
        '    if ($h -ne $it.sha) { throw ("远端哈希校验失败: " + $it.srcName) }',
        '    Move-Item -LiteralPath $src -Destination $dst -Force',
        "    Write-Output ('OK|' + $it.idx + '|' + $dst)",
        '  }',
        '} finally {',
        '  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue',
        '}',
      ].join('; ');
      const commitRes = runRemotePsEncoded(sshHost, commitScript, runner, { timeout: 60000 });
      if (commitRes.error || commitRes.status !== 0 || !commitRes.stdout?.trim()) {
        const reason = commitRes.error?.message || commitRes.stderr?.trim().split(/\r?\n/)[0] || '远端批量落盘失败';
        throw new Error('批量校验并落盘媒体失败：' + reason);
      }
      for (const rawLine of commitRes.stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith('OK|')) continue;
        const parts = line.split('|');
        const idx = Number(parts[1]);
        const item = cacheItems[idx];
        const finalPath = parts.slice(2).join('|');
        if (item && finalPath) out.set(item.localPath, finalPath);
      }
      for (const m of misses) {
        if (!out.has(m.localPath)) throw new Error(`媒体文件未返回落盘路径：${m.safeFile}`);
      }
    }
  }

  return out;
}

export function pickCompletedTask(
  root: string,
  opts: { device: string; environment: string; skillIds?: string[]; taskUid?: string; now?: Date },
): { taskUid: string; skillId?: string; taskName?: string } | undefined {
  const { privatePool } = loadPool(root);
  const now = opts.now ?? new Date();
  const allow = opts.skillIds?.length ? new Set(opts.skillIds.map(String)) : null;
  const entries = Object.values(privatePool.runtimeCache)
    .filter(
      (e) =>
        e &&
        e.artifactType === 'task_result' &&
        e.device === opts.device &&
        e.environment === opts.environment &&
        !isArtifactExpired(e, now),
    )
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  for (const entry of entries) {
    const first = Array.isArray(entry.items) ? entry.items[0] : undefined;
    const obj = first && typeof first === 'object' ? (first as Record<string, unknown>) : undefined;
    const taskUid = strOf(entry.taskUid ?? (typeof first === 'string' ? first : obj?.taskUid));
    if (!taskUid || (opts.taskUid && taskUid !== opts.taskUid)) continue;
    const skillId = strOf(entry.skillId ?? obj?.skillId) || undefined;
    if (allow && (!skillId || !allow.has(skillId))) continue;
    const taskName = strOf(entry.taskName ?? obj?.taskName) || undefined;
    return {
      taskUid,
      ...(skillId ? { skillId } : {}),
      ...(taskName ? { taskName } : {}),
    };
  }
  return undefined;
}
