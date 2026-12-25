// 用当前文件充当根路径，其下不可能存在测试机配置。回归时也不会打开连接。
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectWechat } from '../plugins/wanxiang-link-qa/tests/e2e/_support/link-qa/dispatch.ts';

const root = import.meta.filename;
for (const desktop of ['host', 'shadow'] as const) {
  for (const mode of ['contacts', 'chatrooms'] as const) {
    test(`${mode} 拒绝忽略 ${desktop}，在解析测试机绑定前停止`, async () => {
      for (const refresh of [false, true]) {
        await assert.rejects(
          inspectWechat(root, 'test-pc', 'dev', { desktop, [mode]: 'fixture', refresh }),
          /无法限定桌面/,
        );
      }
    });
  }
}

test('未限定桌面的盘点和允许指定桌面的账号查询仍进入绑定检查', async () => {
  for (const options of [
    { contacts: 'fixture' },
    { chatrooms: 'fixture' },
    { desktop: 'host' },
    { desktop: 'shadow', status: 'fixture' },
  ] as const) {
    await assert.rejects(inspectWechat(root, 'test-pc', 'dev', options), /未找到测试机绑定/);
  }
});
