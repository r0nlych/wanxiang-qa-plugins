// 只读清点本地源码和可复用入口。无需启动客户端，不读私有配置、客户数据或历史报告。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

type Candidate = { scope: string; meta: any; path: string };
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
function testsRoot() {
  const isRoot = (dir: string) =>
    existsSync(resolve(dir, 'plugins/wanxiang-link-qa/build.py')) &&
    existsSync(resolve(dir, 'package.json')) &&
    json(resolve(dir, 'package.json')).name === 'worker3-tests';
  if (process.env.WANXIANG_QA_ROOT) {
    const p = process.env.WANXIANG_QA_ROOT;
    if (isAbsolute(p) && isRoot(p)) return realpathSync(p);
    throw Error('WANXIANG_QA_ROOT 未指向测试仓根目录');
  }
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    for (const p of [dir, resolve(dir, 'worker3-tests')]) if (isRoot(p)) return realpathSync(p);
    if (dirname(dir) === dir) break;
  }
  throw Error('请从 worker3 或 worker3-tests 工作区运行，或设置 WANXIANG_QA_ROOT');
}

export function select(rows: Candidate[], name: string, scope: string) {
  const hits = rows.filter(
    (r) => r.scope === scope && (r.meta.id === name || r.meta.name === name),
  );
  if (hits.length !== 1)
    throw Error(
      hits.length
        ? '匹配多个清单，请指定准确 ID 并复核来源'
        : '该来源下没有精确匹配，请核对中文名称、ID、版本或 --role',
    );
  return hits[0];
}

// 数据来源是备数建议，不代表真机已具备该资源或已获得授权。
function preparation(type: string, hidden: boolean) {
  if (hidden) return '内部字段，核对默认行为';
  if (/^(browser-picker|wechat-|kb-|task-|knowledge-|resume-picker|hotkey)/.test(type))
    return '现场获取并核验';
  if (/^(file-|image-|media-|office-|folder-|input-list-file)/.test(type))
    return '准备样本并核对设备路径';
  if (/^(keywords|text|textarea|text-list|input-list)$/.test(type)) return '合成文本与异常样本';
  if (/^(number|slider|slider-range|select-num)$/.test(type)) return '按范围构造边界值';
  if (/^(tabs|switch|boolean|radio|radio-group|select|checkbox|multiselect)$/.test(type))
    return '按声明选择并切换分支';
  return '核对具体格式和来源';
}

export function describe(meta: any) {
  const inputs: any[] = [];
  function visit(rows: any[], when: string[] = [], hidden = false) {
    for (const field of rows) {
      const key = field.bindKey || field.key;
      const hide = hidden || field.type === 'hidden' || field.hidden === true;
      const condition = field.visibleWhen;
      const active = condition?.key
        ? [...when, condition.key + '=' + JSON.stringify(condition.value)]
        : when;
      if (key) {
        const {
          label,
          type,
          min,
          max,
          step,
          maxLength,
          maxItems,
          engines,
          extensions,
          options,
          defaultValue: v,
        } = field;
        const sensitive = /token|passw|secret|cookie|account|auth|phone|wxid|api.?key/i.test(key);
        const choices = field.type === 'tabs' ? field.children : options;
        // 只取声明约束；不复制自由文本、账号对象或密钥的默认内容。
        const safeValue = sensitive
          ? undefined
          : typeof v === 'boolean' ||
              typeof v === 'number' ||
              v === null ||
              (typeof v === 'string' && /^[a-zA-Z0-9_-]{1,10}$/.test(v)) ||
              (Array.isArray(v) && v.every(Number.isFinite))
            ? v
            : v === undefined
              ? undefined
              : '需核对原清单';
        inputs.push({
          key,
          label,
          type,
          required: field.required === true,
          hidden: hide,
          when: active,
          prepare: preparation(type, hide),
          ...(field.visibleWhen ? { conditional: true } : {}),
          defaultValue: safeValue,
          min,
          max,
          step,
          maxLength,
          maxItems,
          engines,
          extensions,
          choices:
            !sensitive && Array.isArray(choices)
              ? choices.map((c) =>
                  c && typeof c === 'object' ? { label: c.label, value: c.value } : c,
                )
              : undefined,
        });
      }
      for (const child of field.children ?? []) {
        const branch =
          field.type === 'tabs' && key && child.value !== undefined
            ? [...active, key + '=' + child.value]
            : active;
        visit([child], branch, hide);
      }
    }
  }
  const rawInputs = meta.input_schema ?? meta.inputSchema ?? meta.params;
  const rawOutputs = meta.output_schema ?? meta.outputSchema ?? meta.tables;
  visit(Array.isArray(rawInputs) ? rawInputs : []);
  const outputs = (Array.isArray(rawOutputs) ? rawOutputs : []).map((t: any) => ({
    key: t.key ?? t.table ?? t.path,
    name: t.name ?? t.label,
    type: t.type,
    hidden: t.hidden === true,
    visible: (t.columns ?? []).filter((c: any) => !c.hidden).map((c: any) => c.key ?? c.name),
    hiddenCount: (t.columns ?? []).filter((c: any) => c.hidden).length,
  }));
  const e = meta.execution ?? {},
    p = meta.progress ?? {};
  return {
    id: meta.id,
    name: meta.name,
    version: meta.version,
    protocol: e.protocolVersion ?? '未声明',
    driver: e.driver ?? meta.runtime,
    resources: e.resources,
    pause: e.supportsPause ?? meta.supportsPause,
    checkpoint: e.supportsCheckpoint,
    schedule: meta.supportSchedule,
    progress: { type: p.type, source: p.source, metric: p.metric, label: p.label, unit: p.unit },
    inputs,
    outputs,
    missing: [
      ...(!Array.isArray(rawInputs) ? ['输入定义'] : []),
      ...(!Array.isArray(rawOutputs) ? ['输出定义'] : []),
    ],
  };
}

function children(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((x) => x.isDirectory() && !x.name.startsWith('_'))
    .map((x) => x.name);
}

export function inspect(name: string, scope = 'market') {
  const tests = testsRoot();
  const repo = resolve(tests, '../worker3-app-skills');
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    });
  const paths = git(
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'skills/**/skill.json',
    'role_skills/**/skill.json',
  )
    .split('\0')
    .filter(Boolean);
  const candidates: Candidate[] = [];
  const unreadable: string[] = [];
  for (const path of paths) {
    try {
      const file = realpathSync(resolve(repo, path));
      const rel = relative(realpathSync(repo), file);
      if (rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error();
      candidates.push({
        scope: path.startsWith('role_skills/') ? 'role' : 'market',
        meta: json(file),
        path,
      });
    } catch {
      unreadable.push(path);
    }
  }
  const hit = select(candidates, name, scope);
  const { meta } = hit;
  const same = candidates.filter(
    (r) => r.path !== hit.path && (r.meta.id === meta.id || r.meta.name === meta.name),
  );
  // 只检查测试代码是否引用同一技能，不从相似文件名推断已覆盖。
  function references(folder: string, skill: boolean) {
    return children(resolve(tests, folder))
      .filter((dir) => {
        const root = resolve(tests, folder, dir);
        return readdirSync(root, { withFileTypes: true }).some((f) => {
          if (!f.isFile() || !(skill ? f.name === 'SKILL.md' : /\.(ts|mjs|py|json)$/.test(f.name)))
            return false;
          const text = readFileSync(resolve(root, f.name), 'utf8');
          return text.includes(meta.id) || text.includes(meta.name);
        });
      })
      .map((dir) => folder + '/' + dir);
  }
  const locked = json(resolve(tests, 'tests/e2e/market-v2/catalog.json'));
  const generated =
    scope === 'market'
      ? Object.keys(locked).find((slug) => locked[slug].id === meta.id)
      : undefined;
  const scenarios = generated
    ? ['tests/e2e/market-v2']
    : references('tests/e2e', false).filter((s) => !s.endsWith('/market-v2'));
  // 只提示已有测试明确声明的版本，不导入业务代码，也不把版本相同当成通过。
  const versionHints = scenarios.flatMap((dir) =>
    (existsSync(resolve(tests, dir, 'contract.ts')) ? ['contract.ts'] : ['policy.ts']).flatMap(
      (file) => {
        const path = dir + '/' + file;
        const full = resolve(tests, path);
        if (!existsSync(full)) return [];
        const version = readFileSync(full, 'utf8').match(
          /^export\s+const\s+version\s*=\s*['"]([^'"\r\n]+)['"]/m,
        )?.[1];
        return version
          ? [{ path, version, review: version !== meta.version || scope !== 'market' }]
          : [];
      },
    ),
  );
  const plugins = json(resolve(tests, 'plugins/wanxiang-link-qa/.codex-plugin/plugin.json'));
  if (generated)
    versionHints.push({
      path: 'tests/e2e/market-v2/catalog.json',
      version: locked[generated].version,
      review: meta.version !== locked[generated].version,
    });
  const business = generated
    ? ['plugins/dist/wanxiang-qa-local/plugins/wanxiang-link-qa/skills/' + generated + '-qa']
    : references('.agents/skills', true).filter((s) => !s.endsWith('/qa-skill-builder'));
  return {
    verification: '未执行',
    plugin: {
      name: plugins.name,
      version: plugins.version,
      policy: '仅新版 MCP，按执行规范报告，不排查',
      entries: business.map((path) => ({
        path,
        shared:
          existsSync(resolve(tests, path, 'scripts/run.mjs')) &&
          readFileSync(resolve(tests, path, 'scripts/run.mjs'), 'utf8').includes(
            '_support/link-qa/run.ts',
          ) &&
          readFileSync(resolve(tests, path, 'SKILL.md'), 'utf8').includes('execution.md'),
      })),
    },
    scope,
    manifest: hit.path,
    branch: git('branch', '--show-current').trim(),
    revision: git('rev-parse', '--short', 'HEAD').trim(),
    localEdits: !!git('status', '--porcelain', '--', dirname(hit.path)).trim(),
    ...describe(meta),
    otherSources: same.map((r) => ({ path: r.path, version: r.meta.version, id: r.meta.id })),
    unreadable,
    assets: {
      scenarios,
      versionHints,
      skills: business,
      // 旧 tests/worker3-app-skills 冒烟目录已于 2026-12 归档清理。
      smoke: null,
    },
  };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    const [name, flag, ...extra] = process.argv.slice(2);
    if (!name?.trim() || extra.length || (flag && flag !== '--role'))
      throw Error('用法：node inspect.ts "业务技能中文名或 ID" [--role]');
    console.log(JSON.stringify(inspect(name.trim(), flag ? 'role' : 'market')));
  } catch (e) {
    console.error(e instanceof Error ? e.message : '盘点失败');
    process.exitCode = 2;
  }
}
