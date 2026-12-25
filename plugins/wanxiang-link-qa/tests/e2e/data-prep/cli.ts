// 自动备数模块命令行入口：无大模型依赖，支持 JSON 机器输出。
// 用法：
//   node tests/e2e/data-prep/cli.ts wxauto-add [--json]
//   node tests/e2e/data-prep/cli.ts coverage [--skill <slug>] [--json]
//   node tests/e2e/data-prep/cli.ts validate-materials [--assets-root <dir>] [--json]
//   node tests/e2e/data-prep/cli.ts prepare --request <request.json> [--json]
//   node tests/e2e/data-prep/cli.ts example <slug> [--kind normal|negative|boundary] [--out <dir>] [--json]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { computeCoverage, prepareData, validateCatalog, WORKBOOK_TEMPLATES } from './prepare.ts';
import { makeOfflineRequest, SYNTHETIC_NOW, SYNTHETIC_RUN_ID } from './fixtures.ts';
import { loadSharedCatalog, resolveRoots } from './materials.ts';
import { readWorkbook, resolvePython, validateTemplateHeader } from './workbooks.ts';
import { validateFile } from './files.ts';
import { getRecipe, listRecipes } from './catalog.ts';

function parseFlags(args: string[]) {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i += 1;
      }
    } else positional.push(a);
  }
  return { flags, positional };
}

async function validateMaterials(assetsRoot?: string): Promise<{ ok: boolean; errors: string[]; checked: number; templates: number }> {
  const roots = resolveRoots({ privateRoot: resolve(tmpdir(), 'qa-data-prep-validate'), assetsRoot });
  const errors: string[] = [];
  if (!roots.assetsAvailable) {
    return { ok: false, errors: ['共享素材仓不可用: ' + roots.assetsRoot], checked: 0, templates: 0 };
  }
  const cat = loadSharedCatalog(roots.assetsRoot);
  if (!cat.ok || !cat.catalog) {
    return { ok: false, errors: [cat.missing?.message || '共享素材清单缺失'], checked: 0, templates: 0 };
  }
  let checked = 0;
  for (const entry of cat.catalog.assets) {
    checked += 1;
    const abs = resolve(roots.assetsRoot, entry.path);
    const v = validateFile(abs, { expectedSha256: entry.sha256 });
    if (!v.ok) {
      if (entry.intentionalInvalid && v.issues.every((i) => ['FORMAT_MISMATCH'].includes(i.code))) continue;
      errors.push(entry.path + ': ' + v.issues.map((i) => i.code + ':' + i.message).join('; '));
    }
  }
  const py = await resolvePython();
  let templates = 0;
  if (!py.ok) {
    errors.push(py.missing.message);
  } else {
    for (const [id, tpl] of Object.entries(WORKBOOK_TEMPLATES)) {
      const abs = resolve(roots.assetsRoot, tpl.templatePath);
      if (!existsSync(abs)) {
        errors.push('模板缺失: ' + tpl.templatePath);
        continue;
      }
      const read = await readWorkbook(py.python, abs);
      if (!read.ok) {
        errors.push('模板无法读取 ' + id + ': ' + read.message);
        continue;
      }
      const check = validateTemplateHeader(read.sheets[0]?.rows[0] || [], tpl.headers, { templateId: id });
      if (!check.ok) errors.push('模板表头不匹配 ' + id + ': ' + check.message);
      else templates += 1;
    }
  }
  return { ok: errors.length === 0, errors, checked, templates };
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  const asJson = Boolean(flags.json);
  if (cmd === 'wxauto-add') {
    // 管理入口只查看名单数量，不展示个人标识。
    const {addCatalog} = await import('./wechat.ts');
    const {project} = await import('../_support/link-qa/report.ts');
    const root = project();
    const data = await addCatalog(root,resolve(root,'data/private/link-qa'));
    let rows:number|null=null;
    if (data.poolExists) {
      const python = await resolvePython();
      if (python.ok) {
        const book = await readWorkbook(python.python,data.pool);
        if (book.ok) rows = book.sheets[0].rows.slice(1).filter(r=>String(r[0]??'').trim()).length;
      }
    }
    const index = {...data, candidateRows:rows};
    mkdirSync(data.dir,{recursive:true});
    writeFileSync(resolve(data.dir,'index.json'),JSON.stringify(index,null,2));
    console.log(asJson ? JSON.stringify(index) :
      ['候选名单 '+data.pool,'名单行数 '+(rows??'无法读取'),'历史登记（不限制复用） '+data.usedCount,
       '离线样本 '+data.batch.files,...data.cases.map(x=>x.file)].join('\n'));
    return;
  }
  if (cmd === 'coverage') {
    const slug = typeof flags.skill === 'string' ? flags.skill : undefined;
    if (slug && !getRecipe(slug)) {
      console.error('未登记技能: ' + slug);
      process.exit(1);
    }
    const cov = computeCoverage(slug);
    if (asJson) {
      console.log(JSON.stringify(cov, null, 2));
    } else {
      console.log((cov.valid ? 'PASS' : 'FAIL') + ' 42 技能备数覆盖: ' + JSON.stringify(cov.counts));
      for (const item of cov.items) {
        console.log((item.noPrep ? '[无需备数] ' : '[备数] ') + item.slug + ' | ' + item.platform + ' | ' + item.name);
        if (item.noPrep) console.log('    ' + (item.noPrepReason || ''));
        else console.log('    ' + item.acquisition.join('；'));
      }
    }
    process.exit(cov.valid ? 0 : 1);
  }
  if (cmd === 'validate-materials') {
    const assetsRoot = typeof flags['assets-root'] === 'string' ? flags['assets-root'] : undefined;
    const r = await validateMaterials(assetsRoot);
    if (asJson) console.log(JSON.stringify(r, null, 2));
    else {
      console.log((r.ok ? 'PASS' : 'FAIL') + ': 校验共享素材 ' + r.checked + ' 项，模板 ' + r.templates + ' 份');
      for (const e of r.errors) console.error('  [ERR] ' + e);
    }
    process.exit(r.ok ? 0 : 1);
  }
  if (cmd === 'prepare') {
    const file = typeof flags.request === 'string' ? flags.request : '';
    if (!file) {
      console.error('用法: prepare --request <request.json>');
      process.exit(1);
    }
    const req = JSON.parse(readFileSync(resolve(file), 'utf8').replace(/^\uFEFF/, ''));
    const result = await prepareData(req);
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(result.status + ' | ' + result.slug + ' | ' + result.mode + ' | ' + result.verification.scope);
      console.log('  文件 ' + result.files.length + '，来源 ' + result.sources.length + '，快照 ' + result.snapshots.length + '，缺失 ' + result.missing.length);
      for (const m of result.missing) console.log('  [缺失] ' + m.code + (m.blocking ? '（阻塞）' : '') + ' ' + m.message);
    }
    process.exit(result.status === 'READY' ? 0 : 2);
  }
  if (cmd === 'example') {
    const slug = positional[0];
    if (!slug || !getRecipe(slug)) {
      console.error('用法: example <slug> [--kind normal|negative|boundary] [--out <dir>] [--json]');
      process.exit(1);
    }
    const kind = flags.kind === 'negative' || flags.kind === 'boundary' ? flags.kind : 'normal';
    const outDir = typeof flags.out === 'string' ? resolve(flags.out) : mkdtempSync(resolve(tmpdir(), 'qa-data-prep-example-'));
    mkdirSync(outDir, { recursive: true });
    const req = makeOfflineRequest(slug, { privateRoot: outDir, now: SYNTHETIC_NOW, runId: SYNTHETIC_RUN_ID, kind });
    const reqPath = resolve(outDir, 'request.json');
    writeFileSync(reqPath, JSON.stringify(req, null, 2) + '\n', 'utf8');
    const result = await prepareData(req);
    if (asJson) console.log(JSON.stringify({ requestFile: reqPath, request: req, result }, null, 2));
    else {
      console.log('示例请求: ' + reqPath);
      console.log('结果: ' + result.status + ' | ' + result.slug + ' | 来源 ' + result.sources.length + ' | 缺失 ' + result.missing.length);
    }
    process.exit(result.status === 'READY' ? 0 : 2);
  }
  console.log([
    '万象 Link 自动备数模块 CLI',
    '命令:',
    '  coverage [--skill <slug>] [--json]',
    '  validate-materials [--assets-root <dir>] [--json]',
    '  prepare --request <request.json> [--json]',
    '  example <slug> [--kind normal|negative|boundary] [--out <dir>] [--json]',
  ].join('\n'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
