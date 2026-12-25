// 业务清单只锁定已复核的市场版本。每项独立绑定设备、参数、表名、摘要文件和判据。
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { validVersion } from '../_support/link-qa/runtime.ts';
import { spawnSync } from 'node:child_process';
import type { Profile, Check } from '../_support/link-qa/report.ts';
import { samples, active } from './samples.ts';
export type Field = {
  key: string;
  type: string;
  required?: boolean;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  columnTypes?: Record<string, string>;
  options?: unknown[];
  when?: { key: string; value: unknown }[];
};
export type Entry = {
  id: string;
  name: string;
  version: string;
  driver: string;
  manifest: string;
  hash: string;
  inputs: Field[];
  tables: Record<string, string[]>;
  documents: boolean;
};
export type Scenario = {
  assets?: string;
  risk: string;
  field: string;
  input: string;
  goal: string;
  checks: string[];
};
const read = (file: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, file), 'utf8'));
export const catalog: Record<string, Entry> = read('catalog.json');
export const scenarios: Record<string, Scenario> = read('scenarios.json');
const fail = (reason: string): Check => ({ status: 'FAIL', reason });
// 只比较已锁定的输入契约。尤其注意父级控制的必填字段和可能产生外发的开关。
export function wechatFieldChanges(slug: string, nodes: any[]) {
  const entry = catalog[slug];
  if (!entry?.manifest?.includes('/wechat/')) return [];
  const locked = new Map(entry.inputs.map(f => [f.key, f]));
  const changed = new Set<string>();
  // 与客户端 isVisibleWhenSatisfied 一致，布尔 true 与字符串 "true" 表示同一条件。
  const gates = (rules: Field['when']) => (rules ?? []).map(({ key, value }) =>
    [key, [...new Set([value].flat().map(String))].sort()]);
  function visit(rows: any[], inherited: NonNullable<Field['when']>) {
    for (const field of rows) {
      if (!field || typeof field !== 'object') continue;
      const when = field.visibleWhen ? [...inherited, field.visibleWhen] : inherited;
      const key = field.bindKey || field.key;
      if (key) {
        const old = locked.get(key);
        if (!old || ['type', 'min', 'max', 'minItems', 'maxItems', 'maxLength', 'columnTypes']
          .some(k => !isDeepStrictEqual(field[k], old[k as keyof Field])) ||
          !!field.required !== !!old.required || !isDeepStrictEqual(gates(when), gates(old.when)) ||
          (field.type === 'switch' && field.defaultValue !== old.defaultValue))
          changed.add(/^[a-zA-Z_][\w-]{0,79}$/.test(key) ? key : '未识别列');
        locked.delete(key);
      }
      for (const child of Array.isArray(field.children) ? field.children : [])
        visit([child], key && field.type === 'tabs' ? [...when, { key, value: child?.value }] : when);
    }
  }
  visit(nodes, []);
  return [...new Set([...changed, ...locked.keys()])];
}
function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const date = new Date(v + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === v;
}
export function issues(m: Entry, params: Record<string, any>) {
  const problems: string[] = [];
  for (const f of m.inputs) {
    if (f.type === 'browser-picker' || f.type === 'hidden') continue;
    const v = params[f.key];
    if (!active(f, params)) {
      if (v !== undefined) problems.push(f.key);
      continue;
    }
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) {
      if (f.required || v === null) problems.push(f.key);
      continue;
    }
    if (f.type === 'wechat-name-shortcut') {
      if (!Array.isArray(v) || v.some((row) =>
        typeof row?.wechat !== 'string' || !row.wechat.trim() ||
        typeof row.shortcut !== 'string' || !row.shortcut.trim()))
        problems.push(f.key);
    } else if (f.type === 'user-activity-time') {
      if (
        !f.options?.includes(String(v.active)) ||
        (String(v.active) !== '0' &&
          (!Number.isInteger(Number(v.active_num)) || Number(v.active_num) < 1))
      )
        problems.push(f.key);
    } else if (f.options && !Array.isArray(v) && !f.options.some((o) => String(o) === String(v)))
      problems.push(f.key);
    if (
      typeof v === 'number' &&
      ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max))
    )
      problems.push(f.key);
    if (f.maxLength && typeof v === 'string' && v.length > f.maxLength) problems.push(f.key);
    if (f.maxItems && Array.isArray(v) && v.length > f.maxItems) problems.push(f.key);
    if (f.minItems && (!Array.isArray(v) || v.length < f.minItems)) problems.push(f.key);
    if (f.columnTypes?.date_range === 'date-range' &&
        (!Array.isArray(v) || v.some(row => {
          const dates = row?.date_range;
          return !Array.isArray(dates) || dates.length !== 2 || !dates.every(isDay) || dates[0] > dates[1];
        }))) problems.push(f.key);
    if (m.id === 'com.wanfan.wx-overlap-detect' && f.key === 'accounts' &&
        (!Array.isArray(v) || v.some(a => typeof a !== 'string' || !a.trim()) ||
          new Set(v.map(a => a.trim())).size !== v.length)) problems.push(f.key);
  }
  return [...new Set(problems)];
}
export function selfCheck(slug: string): Check {
  const m = catalog[slug],
    r = scenarios[slug],
    data = samples(slug, m, r);
  const err = issues(m, data.params);
  if (err.length) return fail('需复核样本字段 ' + err.join('、'));
  const bad = issues(m, data.negative.params);
  if (!bad.includes(data.negative.field)) return fail('异常样本没有触发指定字段检查');
  return { status: 'PASS', checks: 2, reason: '仅核对离线样本结构，未执行产品' };
}
export function offline(root: string, slug: string) {
  const m = catalog[slug];
  const source = readFileSync(resolve(root, '../worker3-app-skills', m.manifest), 'utf8').replace(
    /\r\n/g,
    '\n',
  );
  const current = JSON.parse(source.replace(/^\uFEFF/, ''));
  const flat = (rows: any[]): any[] =>
    rows.flatMap((r) => [...(r.key || r.bindKey ? [r] : []), ...flat(r.children ?? [])]);
  const fields = flat(current.input_schema ?? []);
  const changes = wechatFieldChanges(slug, current.input_schema ?? []);
  if (changes.length)
    return { status: 'BLOCKED' as const, reason: '请复核微信表单变更 ' + changes.join('、') };
  if (
    current.id !== m.id ||
    !validVersion(current.version) ||
    current.execution?.protocolVersion !== 2 ||
    current.execution.driver !== m.driver ||
    m.inputs.some(
      (i) => !fields.some((f) => (f.bindKey ?? f.key) === i.key && f.type === i.type),
    ) ||
    fields.some(
      (f) => f.required && !m.inputs.some((i) => i.key === (f.bindKey ?? f.key) && i.required),
    ) ||
    Object.entries(m.tables).some(
      ([kind, cols]) =>
        !current.output_schema?.some(
          (r: any) => r.key === kind && cols.every((c) => r.columns?.some((v: any) => v.key === c)),
        ),
    )
  )
    return {
      status: 'BLOCKED' as const,
      reason: '业务依赖的字段、必填约束、执行协议或结果列不兼容',
    };
  const check = selfCheck(slug);
  return {
    ...check,
    version: current.version,
    reason:
      check.status === 'PASS' ? '已核对本地清单和离线参数，未验证客户端和实际业务' : check.reason,
  };
}
function prepare(
  root: string | undefined,
  slug: string,
  m: Entry,
  r: Scenario,
): { data: unknown; check: Check } {
  const data = samples(slug, m, r);
  if (data.book && root) {
    const result = spawnSync('python', ['-B', resolve(import.meta.dirname, 'workbooks.py'), slug], {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      input: JSON.stringify(data.book),
      timeout: 20000,
    });
    if (result.status !== 0)
      return { data, check: { status: 'BLOCKED', reason: '表格未生成或回读不一致，保留合成行' } };
    const files = JSON.parse(result.stdout);
    return {
      data: { ...data, files },
      check: {
        status: 'PASS',
        files: files.length,
        reason: '已核对合成、空表、重复和错误表头，仅供离线',
      },
    };
  }
  return {
    data,
    check: {
      status: 'PASS',
      reason: data.book
        ? '仅生成行数据，未定位测试仓，未写入文件'
        : '仅生成离线样本与边界条件，资源待现场确认',
    },
  };
}
export const market: Record<string, Profile> = {};
for (const [slug, m] of Object.entries(catalog)) {
  const r = scenarios[slug];
  const resource =
    m.driver === 'browser'
      ? 'browser'
      : m.driver === 'video'
        ? 'video'
        : m.driver === 'node'
          ? 'local'
          : 'wechat';
  market[slug + '-qa'] = {
    name: m.name,
    platform:
      m.name.match(/^(抖音|小红书|视频号)/)?.[1] ??
      (m.manifest.includes('/wechat/') ? '微信' : m.manifest.split('/')[2]),
    category: r.risk,
    aliases: slug === 'dy-keyword' ? ['抖音行业作品意向匹配'] : [],
    slug,
    skillId: m.id,
    versions: [m.version],
    resource,
    tests: [],
    tables: Object.keys(m.tables),
    scenario: r,
    selfCheck: () => selfCheck(slug),
    offline: (root) => offline(root, slug),
    prepare: (root) => prepare(root, slug, m, r),
  };
}
