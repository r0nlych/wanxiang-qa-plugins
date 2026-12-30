// 只对分发仓源码注入内存回执。无启动器、账号、网络连接或文件写入。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Controlled } from '../plugins/wanxiang-link-qa/tests/e2e/_support/link-qa/controlled.ts';

const identifier = 'com.aicodespark.worker3-app.dev';
import { record } from '../plugins/wanxiang-link-qa/tests/e2e/_support/link-qa/report.ts';
import { assess } from '../plugins/wanxiang-link-qa/tests/e2e/_support/link-qa/session.ts';
import { ReadRefusal } from '../plugins/wanxiang-link-qa/tests/e2e/_support/link-qa/rpc.ts';

const host = 'fixture', backend = 'fixture.invalid', skillId = 'fixture.skill';
const taskUid = 'fixture-task', version = '1.0.0';
const profile = {
  platform: 'fixture', category: 'fixture', tests: [], name: '离线分页', slug: 'fixture',
  skillId, versions: [version], resource: 'local' as const, tables: ['first', 'empty'],
  prepare: (): never => { throw Error('不应备数'); },
  offline: (): never => { throw Error('不应调用业务脚本'); },
};

// 首表 101 行分两页，第二张表为空。保持总数不变，只改变代次。
for (const [name, terminal, pages, expected] of [
  ['零代次贯穿两表', 0, [0, 0, 0], 'RECORDED'],
  ['非零代次贯穿两表', 7, [7, 7, 7], 'RECORDED'],
  ['旧宿主终态和分页均无代次', undefined, [undefined, undefined, undefined], 'UNVERIFIED'],
  ['旧宿主拒绝预期代次后不降级重试', 7, [undefined], 'INVALID_ARGUMENTS'],
  ['首页代次缺失', 0, [undefined], 'mismatch'],
  ['首页切代', 0, [1], 'mismatch'],
  ['续页缺代次', 0, [0, undefined], 'mismatch'],
  ['续页同总数切代', 0, [0, 1], 'mismatch'],
  ['跨表切代', 0, [0, 0, 1], 'mismatch'],
  ['外层页摘要冲突', 0, [0], 'mismatch'],
] as const) {
  test(name, async () => {
    const reads: object[] = [];
    const rpc = {
      async request(method: string, input: object) {
        if (method === 'initialize') return { serverInfo: { version: 'fixture+controlled' } };
        if (method === 'notifications/initialized') return {};
        if (method === 'tools/list')
          return { tools: ['client_info', 'task_get', 'task_result'].map(k => ({ name: 'worker3_' + k })) };
        assert.equal(method, 'tools/call');
        const { name: tool, arguments: args } = input as {
          name: string; arguments: { kind: string; page: number };
        };
        const reply = (data: object, page?: object) => ({
          content: [{ text: JSON.stringify({ target: host, ok: true, outcome: 'completed', data, page }) }],
        });
        if (tool === 'worker3_client_info') return reply({ target: host, identifier, backend });
        if (tool === 'worker3_task_get')
          return reply({ taskUid, skillId, generation: terminal, status: 'completed',
            tables: profile.tables.map(kind => ({ kind })) });
        assert.equal(tool, 'worker3_task_result');
        const generation = pages[reads.length];
        reads.push(args);
        // 旧宿主不认识该字段。若错误地去掉它重试，读取次数和请求断言都会失败。
        if (expected === 'INVALID_ARGUMENTS' && 'expectedGeneration' in args)
          return { content: [{ text: JSON.stringify({
            target: host, ok: false, code: 'INVALID_ARGUMENTS', rejectedBy: 'mcp',
          }) }] };
        const { kind, page } = args;
        const total = kind === 'first' ? 101 : 0;
        const count = total === 0 ? 0 : page === 1 ? 100 : 1;
        const hasMore = count === 100;
        return reply(
          { generation, status: 'completed', page, total,
            rows: Array.from({ length: count }, (_, i) => ({ ordinal: (page - 1) * 100 + i + 1 })) },
          { taskUid, kind, page, total, count, hasMore, nextPage: hasMore ? 2 : null,
            generation: name === '外层页摘要冲突' ? 1 : generation },
        );
      },
    };
    const adapter = new Controlled(rpc, profile, {
      host, backend, version, source: 'simulation', intent: 'normal', resultFilter: 'duplicates',
    });
    const signal = new AbortController().signal;
    const end = await adapter.inspectTask(taskUid, signal);
    assert.equal(end.generation, terminal);
    const proof = assess(record(profile, 'simulation'), profile, { host, version, skillId },
      taskUid, end, adapter, signal, true);
    if (expected === 'mismatch') await assert.rejects(proof, /分页身份不一致/);
    else if (expected === 'INVALID_ARGUMENTS')
      await assert.rejects(proof, e => e instanceof ReadRefusal && e.code === expected && e.by === 'mcp');
    else {
      const result = await proof;
      assert.equal(result.status, expected);
      assert.equal(result.generation, terminal);
      // 同时核对汇总和实际行，特别是两页交界处及空表。
      assert.equal(result.counts['tableCounts.first'], 101);
      assert.equal(result.counts['tableCounts.empty'], 0);
      assert.deepEqual(result.evidence, {
        generationKnown: terminal !== undefined,
        rows: Object.assign(Object.create(null), {
          first: Array.from({ length: 101 }, (_, i) => ({ ordinal: i + 1 })), empty: [],
        }),
      });
    }
    assert.equal(reads.length, pages.length);
    for (const [i, args] of reads.entries()) {
      assert.deepEqual(args, {
        taskUid, expectedSkillId: skillId, kind: i === 2 ? 'empty' : 'first',
        ...(terminal === undefined ? {} : { expectedGeneration: terminal }),
        page: i === 1 ? 2 : 1, limit: 100, requireFinal: true, filter: 'duplicates',
        ...(i === 1 ? { expectedTotal: 101 } : {}),
      });
    }
  });
}
