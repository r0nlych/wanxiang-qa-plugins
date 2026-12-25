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
  const message =
    e instanceof Error &&
    /^(请指定|请单独使用|不自动|此范围|请说明|未找到测试|不能从|同名|指令中|当前没有|无法唯一|批次|本对话|请求目标|模拟与实际|目标与批次|仅支持|无效批次|已有批次|缺少受控|--desktop 仅支持)/.test(
      e.message,
    )
      ? e.message
      : '调度受阻，保留已有记录，请核对范围和批次，勿重发';
  console.log(JSON.stringify({ status: 'BLOCKED', message }));
  process.exitCode = 2;
}
