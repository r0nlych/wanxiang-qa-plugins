// 两个业务只认这一个公共入口。工作区与缓存的目录层级相差一级。
import { resolve, basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const skill = dirname(import.meta.dirname);
const base = resolve(skill, '../..');
const root = basename(base) === '.agents' ? dirname(base) : base;
const { start } = await import(
  pathToFileURL(resolve(root, 'tests/e2e/_support/link-qa/run.ts')).href
);
await start(basename(skill), process.argv.slice(2));
