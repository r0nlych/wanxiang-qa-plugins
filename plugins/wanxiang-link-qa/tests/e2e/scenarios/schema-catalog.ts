// 技能字段、结果表与运行能力目录（优先读取测试仓本地清单，不写死版本，支持显式外部技能仓核对）
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Platform, SkillDriver } from './types.ts';

export type SchemaInputField = {
  key: string;
  type: string;
  required?: boolean;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  options?: unknown[];
  when?: { key: string; value: unknown }[];
};

export type SkillSchemaInfo = {
  slug: string;
  skillId: string;
  qaSkillName: string;
  name: string;
  platform: Platform;
  driver: SkillDriver;
  manifestRelPath: string;
  inputs: SchemaInputField[];
  virtualConditionKeys: string[];
  tables: Record<string, string[]>;
  documents: boolean;
  supportSchedule: boolean;
  supportsPause: boolean;
  supportsCheckpoint: boolean;
  requiresConfirmation: boolean;
  supportsWatch: boolean;
  marketScenarioRef?: {
    risk: string;
    field: string;
    checks: string[];
  };
};

// 平台与 42 技能基线名录（严格对齐 微信 18、抖音 9、小红书 8、视频号 7）
export const EXPECTED_PLATFORM_COUNTS: Record<Platform, number> = {
  wechat: 18,
  dy: 9,
  xhs: 8,
  sph: 7,
};

export const EXPECTED_TOTAL_SKILLS = 42;

const SCHEDULE_SUPPORTED_SLUGS = new Set([
  'dy-action',
  'dy-author',
  'dy-keyword-author',
  'dy-keyword-user',
  'dy-keyword',
  'dy-video-comment',
  'dy-video',
  'xhs-author',
  'xhs-keyword-author',
  'xhs-monitor-user',
  'xhs-monitor-video',
  'xhs-video',
  'xhs-keyword',
  'sph-monitor',
]);

const PAUSE_UNSUPPORTED_SLUGS = new Set([
  'wechat-multi-launch',
  'wx-customer-intent',
  'wx-delete-moments',
  'wx-kefu',
  'wx-moments-activate',
  'wx-overlap-detect',
  'wx-reply-status',
  'wxcontacts-db',
  'wxsubmit',
]);

const CONFIRMATION_REQUIRED_SLUGS = new Set([
  'xhs-action',
  'xhs-keyword-comment',
  'xhs-monitor-user',
  'xhs-monitor-video',
  'wx-batch-contact-tags',
  'wx-batch-remark-edit',
  'wx-batch-timeline',
  'wx-customer-intent',
  'wx-delete-moments',
  'wx-follow-timeline',
  'wx-friend-check',
  'wx-invite-to-group',
  'wx-kefu',
  'wx-moments-activate-new',
  'wx-moments-activate',
  'wx-overlap-detect',
  'wxcontacts-db-msg',
  'wxcontacts-db',
  'wxsubmit',
  'wxauto-add',
]);

// 表单/适配器中使用到的派生条件键或兼容输入键（不在主表单叶子 key 中，但属于产品已声明的联动键）
const VIRTUAL_CONDITION_KEYS: Record<string, string[]> = {
  'wx-friend-check': ['xlsx_match_state'],
  'wxcontacts-db-msg': ['xlsx_missing_msg_col', 'xlsx_path'],
};

// 两个未录入 market-v2/catalog.json 的专项市场技能本地契约补充（与 tests/e2e/wechat-auto-add/contract.ts、xhs-keyword/contract.ts 一致）
const EXTRA_TWO_SKILLS: Record<string, Omit<SkillSchemaInfo, 'marketScenarioRef'>> = {
  'wxauto-add': {
    slug: 'wxauto-add',
    skillId: 'com.wanfan.wxauto-add',
    qaSkillName: 'wechat-auto-add-qa',
    name: '精准客资自动添加',
    platform: 'wechat',
    driver: 'desktop',
    manifestRelPath: 'skills/python/wechat/wxauto-add/skill.json',
    inputs: [
      { key: 'sourceFile', type: 'file-picker' },
      { key: 'wakeupHotkey', type: 'form-group', required: true, maxItems: 1 },
      { key: 'hello', type: 'text-list', required: true, maxLength: 100 },
      { key: 'intervalSec', type: 'slider-range', min: 30, max: 1800, defaultValue: [180, 300] },
      { key: 'idleGate', type: 'slider', min: 0, max: 60, defaultValue: 8 },
      { key: 'mode', type: 'hidden', defaultValue: 'friend' },
      { key: 'wechat', type: 'text' },
      { key: 'remark', type: 'text' },
      { key: 'targets', type: 'json' },
    ],
    virtualConditionKeys: [],
    tables: {
      results: ['kind', 'status', 'count', 'summary', 'account', 'wechat'],
      application: ['index', 'account', 'wechat', 'remark', 'status', 'message'],
      summary: ['status', 'count', 'summary'],
    },
    documents: false,
    supportSchedule: false,
    supportsPause: true,
    supportsCheckpoint: true,
    requiresConfirmation: true,
    supportsWatch: false,
  },
  'xhs-keyword': {
    slug: 'xhs-keyword',
    skillId: 'com.worker3.xhs-keyword',
    qaSkillName: 'xhs-keyword-qa',
    name: '小红书行业作品意向匹配',
    platform: 'xhs',
    driver: 'browser',
    manifestRelPath: 'skills/browser/xhs/xhs-keyword/skill.json',
    inputs: [
      { key: 'browser', type: 'browser-picker', required: true },
      { key: 'keywords', type: 'keywords', required: true },
      { key: 'triggerWords', type: 'keywords', defaultValue: [] },
      { key: 'targetCount', type: 'number', min: 1, max: 5000, defaultValue: 20 },
      { key: 'kws_no_type', type: 'tabs', options: ['1', '2'], defaultValue: '1' },
      { key: 'kws_no', type: 'keywords', when: [{ key: 'kws_no_type', value: '1' }] },
      { key: 'kws_no_comment', type: 'keywords', when: [{ key: 'kws_no_type', value: '2' }] },
      { key: 'kws_no_name', type: 'keywords', when: [{ key: 'kws_no_type', value: '2' }] },
      { key: 'videoType', type: 'radio', options: ['0', '1', '2'], defaultValue: '0' },
      { key: 'publishFilter', type: 'radio', options: ['0', '1', '2', '3'], defaultValue: '0' },
      { key: 'filterView', type: 'radio', options: ['0', '1', '2', '3'], defaultValue: '0' },
      { key: 'sortOrder', type: 'radio', options: ['0', '1', '2', '3', '4'], defaultValue: '0' },
      { key: 'ip_list', type: 'multiselect', defaultValue: [] },
      { key: 'is_average', type: 'switch', defaultValue: false },
      { key: 'platform', type: 'radio', options: ['2', '1'], defaultValue: '2' },
      {
        key: 'user_activity_time',
        type: 'user-activity-time',
        options: ['0', '1', '2', '3'],
        defaultValue: { active: '0', active_num: '0' },
      },
      { key: 'isRepeat', type: 'switch', defaultValue: true },
    ],
    virtualConditionKeys: [],
    tables: {
      video: [
        'kw_text',
        'nick_name',
        'video_id',
        'video_type',
        'video_type_text',
        'title',
        'desc',
        'ip_label',
        'avatar_url',
        'cover',
        'user_id',
        'uid',
        'author_url',
        'video_url',
        'duration',
        'digg',
        'comment',
        'collect',
        'forward',
        'topics',
        'publish_time',
      ],
      custom: [
        'kw_text',
        'uid',
        'nick_name',
        'avatar_url',
        'trigger_text',
        'comment',
        'comment_time',
        'ip_label',
        'author_url',
        'signature',
        'gender',
        'gender_text',
        'age',
        'follow_num',
        'fans_num',
        'digg_num',
        'comment_count',
        'wechat',
        'mobile',
        'video_id',
        'video_url',
        'user_id',
        'sec_uid',
      ],
      summary: ['note_count', 'match_count'],
    },
    documents: false,
    supportSchedule: true,
    supportsPause: true,
    supportsCheckpoint: true,
    requiresConfirmation: false,
    supportsWatch: false,
  },
};

function detectPlatform(slug: string, manifestPath: string): Platform {
  if (slug.startsWith('dy-')) return 'dy';
  if (slug.startsWith('xhs-')) return 'xhs';
  if (slug.startsWith('sph-')) return 'sph';
  if (manifestPath.includes('/wechat/') || slug.startsWith('wx') || slug.includes('wechat')) {
    return 'wechat';
  }
  throw new Error(`无法判定技能所属平台: ${slug} (${manifestPath})`);
}

function flattenManifestInputs(rows: any[], inherited: { key: string; value: unknown }[] = []): SchemaInputField[] {
  const result: SchemaInputField[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue;
    const when = row.visibleWhen ? [...inherited, row.visibleWhen] : inherited;
    const key = row.bindKey || row.key;
    if (key) {
      result.push({
        key,
        type: row.type ?? 'unknown',
        required: !!row.required,
        defaultValue: row.defaultValue,
        min: row.min,
        max: row.max,
        maxLength: row.maxLength,
        minItems: row.minItems,
        maxItems: row.maxItems,
        options: Array.isArray(row.options)
          ? row.options.map((o: any) => (o && typeof o === 'object' ? o.value : o))
          : Array.isArray(row.children) && row.type === 'tabs'
            ? row.children.map((c: any) => c?.value).filter((v: unknown) => v !== undefined)
            : undefined,
        when: when.length ? when : undefined,
      });
    }
    if (Array.isArray(row.children)) {
      for (const child of row.children) {
        const nextWhen =
          key && row.type === 'tabs' && child?.value !== undefined
            ? [...when, { key, value: child.value }]
            : when;
        result.push(...flattenManifestInputs([child], nextWhen));
      }
    }
  }
  return result;
}

export function getTestsRepoRoot(): string {
  return resolve(import.meta.dirname, '../../..');
}

export function loadSkillSchemaCatalog(options?: {
  testsRoot?: string;
  skillsRoot?: string;
}): Map<string, SkillSchemaInfo> {
  const testsRoot = options?.testsRoot ?? getTestsRepoRoot();
  const catalogPath = resolve(testsRoot, 'tests/e2e/market-v2/catalog.json');
  const marketScenariosPath = resolve(testsRoot, 'tests/e2e/market-v2/scenarios.json');

  const rawCatalog = JSON.parse(readFileSync(catalogPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, any>;
  const rawMarketScenarios = JSON.parse(
    readFileSync(marketScenariosPath, 'utf8').replace(/^\uFEFF/, ''),
  ) as Record<string, { risk: string; field: string; checks: string[] }>;

  const map = new Map<string, SkillSchemaInfo>();

  for (const [slug, entry] of Object.entries(rawCatalog)) {
    const platform = detectPlatform(slug, entry.manifest);
    const info: SkillSchemaInfo = {
      slug,
      skillId: entry.id,
      qaSkillName: `${slug}-qa`,
      name: entry.name,
      platform,
      driver: entry.driver as SkillDriver,
      manifestRelPath: entry.manifest,
      inputs: (entry.inputs ?? []) as SchemaInputField[],
      virtualConditionKeys: VIRTUAL_CONDITION_KEYS[slug] ?? [],
      tables: (entry.tables ?? {}) as Record<string, string[]>,
      documents: !!entry.documents,
      supportSchedule: SCHEDULE_SUPPORTED_SLUGS.has(slug),
      supportsPause: !PAUSE_UNSUPPORTED_SLUGS.has(slug),
      supportsCheckpoint: !PAUSE_UNSUPPORTED_SLUGS.has(slug),
      requiresConfirmation: CONFIRMATION_REQUIRED_SLUGS.has(slug),
      supportsWatch: slug === 'wx-kefu',
      marketScenarioRef: rawMarketScenarios[slug],
    };
    map.set(slug, info);
  }

  for (const [slug, extra] of Object.entries(EXTRA_TWO_SKILLS)) {
    map.set(slug, { ...extra });
  }

  // 若显式传入 skillsRoot（如通过 CLI --skills-root 或环境变量），则以真实 skill.json 动态刷新字段/输出表与运行能力
  const skillsRoot = options?.skillsRoot ?? process.env.WANXIANG_SKILLS_ROOT;
  if (skillsRoot) {
    for (const [slug, info] of map.entries()) {
      const mfPath = resolve(skillsRoot, info.manifestRelPath);
      if (!existsSync(mfPath)) throw new Error(`缺少指定源码清单 ${mfPath}`);
      const mf = JSON.parse(readFileSync(mfPath, 'utf8').replace(/^\uFEFF/, ''));
      const tables: Record<string, string[]> = {};
      let hasDocs = false;
      for (const out of mf.output_schema ?? []) {
        if (out.type === 'documents') {
          hasDocs = true;
          continue;
        }
        if (out.key) {
          tables[out.key] = (out.columns ?? []).map((c: any) => c.key).filter(Boolean);
        }
      }
      // 保留 xhs-keyword 历史兼容 summary 表以便跨版本验证
      if (slug === 'xhs-keyword' && !tables.summary) {
        tables.summary = ['note_count', 'match_count'];
      }
      info.inputs = flattenManifestInputs(mf.input_schema ?? []);
      info.tables = tables;
      info.documents = hasDocs;
      info.supportSchedule = !!(mf.supportSchedule || mf.execution?.supportSchedule);
      info.supportsPause = !!mf.execution?.supportsPause;
      info.supportsCheckpoint = !!mf.execution?.supportsCheckpoint;
      info.requiresConfirmation = !!mf.requiresConfirmation;
    }
  }

  return map;
}
