// 两个业务只认这一个公共入口。工作区与缓存的目录层级相差一级。
import { resolve, basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const skill = dirname(import.meta.dirname);
const base = resolve(skill, '../..');
const root = basename(base) === '.agents' ? dirname(base) : base;
const { start } = await import(
  pathToFileURL(resolve(root, 'tests/e2e/_support/link-qa/run.ts')).href
);
if (process.argv[2] === '--wx-add') {
  // 同一命令直接复用统一调度和验收，禁止专项入口自行重发。
  const {main} = await import(pathToFileURL(resolve(root,'tests/e2e/_support/link-qa/dispatch.ts')).href);
  try { console.log(JSON.stringify(await main(process.argv.slice(2)),null,2)); }
  catch { console.log(JSON.stringify({status:'BLOCKED',reason:'执行异常，核对已有批次，勿重发'})); process.exitCode=2; }
} else await start(basename(skill), process.argv.slice(2));
