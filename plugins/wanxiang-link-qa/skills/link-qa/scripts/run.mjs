// 插件入口与仓内维护入口共用同一调度器，不启动任何额外会话。
import { resolve, basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
const source = basename(dirname(import.meta.dirname)) === 'entry';
const root = resolve(import.meta.dirname, source ? '../../../..' : '../../..');
const { main } = await import(
  pathToFileURL(resolve(root, 'tests/e2e/_support/link-qa/dispatch.ts')).href
);
try {
  const result = await main(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  const raw = e instanceof Error ? e.message : String(e ?? '');
  const cleaned =
    raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && !/^at\s+/.test(s))
      ?.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
      .replace(/(token|cookie|password|secret|authorization)\s*[:=]\s*\S+/gi, '$1=***')
      .slice(0, 240) || '';
  const message = cleaned || '调度受阻，保留已有记录，请核对范围和批次，勿重发';
  console.log(JSON.stringify({ status: 'BLOCKED', message }));
  process.exitCode = 2;
}
