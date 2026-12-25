// 只消费场景、现场表单和已解析的备数，不推断真人或业务授权。
import type { ParamGenContract } from '../../scenarios/types.ts';
import type { DataPrepResult } from '../../data-prep/types.ts';
type Dict = Record<string, any>;
export type LiveForm = {
  skillId: string;
  version: string;
  form: Dict[];
  changedFields?: unknown;
};
export function fieldsOf(form: Dict[], parent: Dict[] = []): Dict[] {
  return form.flatMap((f) => {
    const when = parent.concat(f.when ?? f.visibleWhen ?? []);
    // 标签页本身和选中页的子字段都参与表单校验。
    const key = f.bindKey || f.key;
    const children = f.children ?? f.fields ?? f.items;
    const nested = Array.isArray(children) ? children.flatMap(child =>
      fieldsOf([child], key && f.type === 'tabs' && child.value !== undefined
        ? [...when, { key, value: child.value }] : when)) : [];
    return key ? [{ ...f, key, when }, ...nested] : nested;
  });
}
const empty = (v: unknown) =>
  v == null || v === '' || (Array.isArray(v) && !v.length);
export function generateParameters(
  spec: ParamGenContract,
  live: LiveForm,
  prep: DataPrepResult,
  baseline: Dict[] = [],
) {
  const errors: string[] = [],
    changes: string[] = [],
    sources: Record<string, string> = {};
  if (
    spec.skillId !== live.skillId ||
    prep.skillId !== spec.skillId ||
    prep.scenarioId !== spec.scenarioId ||
    !live.version
  )
    errors.push('场景、技能或版本不匹配');
  if (prep.status !== 'READY')
    errors.push('备数未完成', ...prep.missing.map((x) => x.code));
  const negative = spec.intent === 'negative' || spec.kind === 'negative';
  const values: Dict = Object.create(null);
  const fields = fieldsOf(live.form);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const omitted = new Set(spec.omittedKeys);
  for (const f of fieldsOf(baseline)) {
    const current = byKey.get(f.key);
    if (!current) changes.push(f.key + ' 已删除');
    else
      for (const prop of [
        'type',
        'options',
        'defaultValue',
        'required',
        'min',
        'max',
        'when',
      ]) {
        if (JSON.stringify(current[prop]) !== JSON.stringify(f[prop])) {
          changes.push(f.key + ' ' + prop + ' 变化');
          if (prop === 'type' && Object.hasOwn(spec.assignments, f.key))
            errors.push(f.key + ' 类型变化');
        }
      }
  }
  const old = new Set(fieldsOf(baseline).map((f) => f.key));
  if (old.size)
    for (const f of fields) if (!old.has(f.key)) changes.push(f.key + ' 新增');
  function resolve(v: any, path: string): any {
    if (Array.isArray(v))
      return v.map((x, i) => resolve(x, path + '[' + i + ']'));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, resolve(x, path + '.' + k)]),
      );
    if (typeof v !== 'string' || !v.includes('{$')) return v;
    function bind(token: string) {
      const b = prep.bindings[token];
      if (!b || b.status !== 'resolved' || b.value == null) {
        errors.push(path + ' 缺少 ' + token);
        return null;
      }
      sources[path] = token;
      // 同账号重复负例需要一个标识，不能把账号列表拼成字符串。
      if (negative && spec.slug === 'wx-overlap-detect' && b.kind === 'wechat-account' && Array.isArray(b.value)) {
        const id = b.value[0]?.wechatId;
        if (!id) errors.push(path + ' 缺少微信号');
        return id;
      }
      if (
        b.kind === 'wechat-account' &&
        typeof b.value === 'object' &&
        !Array.isArray(b.value)
      ) {
        const id = (b.value as Dict).wechatId;
        if (!id) errors.push(path + ' 缺少微信号');
        return id;
      }
      return structuredClone(b.value);
    }
    if (/^\{\$[^{}]+\}$/.test(v)) return bind(v);
    return v.replace(/\{\$[^{}]+\}/g, (t) => {
      const x = bind(t);
      if (typeof x === 'object') errors.push(path + ' 不可拼接对象');
      return String(x);
    });
  }
  for (const [k, v] of Object.entries(spec.assignments)) {
    if (omitted.has(k)) continue;
    if (
      !byKey.has(k) &&
      !(negative && spec.expectedValidation?.targetField === k)
    )
      errors.push(k + ' 非现场字段');
    sources[k] = '场景';
    values[k] = resolve(v, k);
  }
  const effective = (key: string) =>
    Object.hasOwn(values, key) ? values[key] : byKey.get(key)?.defaultValue;
  const matches = (key: string, choices: any[]) =>
    choices.some((x) => String(x) === String(effective(key)));
  for (const f of fields) {
    const k = f.key;
    if (f.type === 'browser-picker') continue;
    const active = [f.when ?? f.visibleWhen ?? []]
      .flat()
      .every((w: any) =>
        // 文件派生状态由客户端预检确认，禁止据此跳过 ignoredKeys 检查。
        (values.xlsx && ['xlsx_missing_msg_col', 'xlsx_match_state'].includes(w.key) && effective(w.key) == null)
        || matches(w.key ?? w.field, [w.value ?? w.values].flat()),
      );
    if (!active) {
      if (!negative && Object.hasOwn(values, k)) errors.push(k + ' 条件未启用');
      continue;
    }
    if (negative) continue;
    if (
      !Object.hasOwn(values, k) &&
      !omitted.has(k) &&
      f.required &&
      !empty(f.defaultValue)
    ) {
      if (
        f.defaultValue === true ||
        /paid|greeting|auto_reply|publish|delete/.test(k)
      )
        errors.push(k + ' 需显式声明开关');
      else {
        values[k] = structuredClone(f.defaultValue);
        sources[k] = '表单默认值';
      }
    }
    let v = values[k];
    if (empty(v)) {
      if (f.required) errors.push(k + ' 必填');
      continue;
    }
    if (['number', 'integer', 'timestamp'].includes(f.type)) {
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v))
        values[k] = v = Number(v);
      if (
        !Number.isFinite(v) ||
        (f.type === 'integer' && !Number.isInteger(v)) ||
        v < f.min ||
        v > f.max
      )
        errors.push(k + ' 数值或范围错误');
    }
    if (['switch', 'boolean'].includes(f.type)) {
      if (v === 'true' || v === 'false') values[k] = v = v === 'true';
      if (typeof v !== 'boolean') errors.push(k + ' 非布尔值');
    }
    if (
      typeof v === 'string' &&
      (v.length > f.maxLength || v.length < f.minLength)
    )
      errors.push(k + ' 长度错误');
    if (
      ['select', 'radio', 'multi-select'].includes(f.type) &&
      f.options?.length
    )
      for (const item of [v].flat())
        if (!f.options.some((o: any) => (o.value ?? o) === item))
          errors.push(k + ' 选项无效');
    if (Array.isArray(v) && v.some((x) => x && typeof x === 'object'))
      for (const row of v)
        for (const col of f.options ?? [])
          if (col.required && empty(row?.[col.value]))
            errors.push(k + '.' + col.value + ' 分组必填');
  }
  if (!negative)
    for (const rule of spec.linkageRules) {
      const hit =
        !rule.whenField || matches(rule.whenField, rule.whenValues ?? [true]);
      if (hit)
        for (const k of rule.forbiddenFields ?? [])
          if (Object.hasOwn(values, k)) errors.push(k + ' 禁止同时传入');
      if (
        hit &&
        rule.ruleType === 'mutually-exclusive' &&
        rule.targetFields.filter(
          (k) => !empty(values[k]) && values[k] !== false,
        ).length > 1
      )
        errors.push('互斥字段冲突');
    }
  if (
    !negative &&
    values.watch_mode === true &&
    (values.checks !== 1 || !values.since || values.reply != null)
  )
    errors.push('持续值守起点、轮次或回复冲突');
  const resourceId = fields.find((f) => f.type === 'browser-picker')?.key;
  const request = {
    version: live.version,
    params: values,
    scenario: spec.kind,
    offlineOnly:
      prep.offlineOnly ||
      prep.mode === 'offline' ||
      spec.intent === 'preflight',
    ...(resourceId && typeof values[resourceId] === 'string'
      ? { resourceId: values[resourceId] }
      : {}),
  };
  return { ok: !errors.length, errors, changes, sources, request };
}
