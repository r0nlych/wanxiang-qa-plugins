// 全程使用合成数据，不打开浏览器，不执行网络采集。调用真实表单、解析器和 V2 适配器。
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { contract, fields, resultKinds } from './contract.ts';
import { sample, comments, filters } from './samples.ts';
const [root, revision, dir] = process.argv.slice(2);
const skill = resolve(root, 'skills/browser/xhs/xhs-keyword');
const mod = (p: string) => import(pathToFileURL(p).href);
const meta = JSON.parse(readFileSync(resolve(skill, 'skill.json'), 'utf8'));
const { parseParams } = await mod(resolve(skill, 'src/config.ts'));
const { buildParamsFromValues, defaultValuesFromSchema } = await mod(
  resolve('src/lib/skillParams.ts'),
);
const shared = await mod(resolve(root, 'packages/xhs-shared/src/index.ts'));
const adapter = await mod(resolve(skill, 'src/adapter.ts'));
const executor = (await mod(resolve(skill, 'src/executor.ts'))).default;
const input = meta.input_schema,
  all = fields(input);
const rows: any[] = [],
  observations: any[] = [];
const eq: typeof assert.deepEqual = assert.deepEqual;
async function check(group: string, name: string, fn: () => unknown) {
  try {
    await fn();
    rows.push({ group, name, pass: true });
  } catch (e) {
    rows.push({ group, name, pass: false, reason: String(e).slice(0, 240) });
  }
}
const base = { browser: ['qa-edge'], keywords: sample().keywords };
function build(extra: any = {}) {
  const built = buildParamsFromValues(input, {
    ...defaultValuesFromSchema(input),
    ...base,
    ...extra,
  });
  return { raw: built.params, browsers: built.browserIds, params: parseParams(built.params) };
}
await check('契约', '版本、输入字段和对应输出表', () => eq(contract(meta), []));
await check('契约', 'V2、浏览器、暂停、断点及客户进度', () => {
  const x = meta.execution;
  eq(
    [x.protocolVersion, x.driver, x.supportsPause, x.supportsCheckpoint],
    [2, 'browser', true, true],
  );
  // 特意让作品数和客户数不同，避免错用作品数时仍通过。
  const p = adapter.progress({ videos: 7, customers: 2 }, 20);
  eq(p.metrics, { videos: 7, customers: 2 });
  if (meta.progress?.type === 'ratio') eq([p.finished, p.total], [2, 20]);
});
await check('表单', '浏览器与默认值', () => {
  const { params: p, browsers } = build();
  eq(browsers, base.browser);
  eq(
    [p.keywords, p.targetCount, p.isAverage, p.isRepeat, p.platform, p.active, p.ipList],
    [base.keywords, 20, false, true, 2, 0, []],
  );
});
for (const [name, patch] of Object.entries({
  无浏览器: { browser: [] },
  无关键词: { keywords: [] },
  纯空白: { keywords: ['  '] },
  目标为零: { targetCount: 0 },
  超过目标: { targetCount: 5001 },
  非数字目标: { targetCount: 'x' },
})) {
  await check('表单', name, () => assert.throws(() => build(patch)));
}
for (const count of [1, 2, 20, 4999, 5000])
  await check('边界', '目标人数 ' + count, () =>
    eq(build({ targetCount: count }).params.targetCount, count),
  );
const terms = (n: number) => Array.from({ length: n }, (_, i) => '露营装备' + (i + 1));
for (const count of [1, 2, 299, 300])
  await check('边界', '关键词数量 ' + count, () =>
    eq(build({ keywords: terms(count) }).params.keywords, terms(count)),
  );
await check('边界', '301 个关键词不超过上限', () => {
  const p = parseParams({ keywords: terms(301) });
  eq(p.keywords, terms(300));
});
for (const delim of ['，', ',', '、', '；', ';', '\n', '\t'])
  await check('关键词', '分隔符 ' + JSON.stringify(delim), () => {
    eq(parseParams({ keywords: ['咖啡' + delim + '茶叶', ' 咖啡 '] }).keywords, ['咖啡', '茶叶']);
  });
for (const key of ['videoType', 'publishFilter', 'filterView', 'sortOrder', 'platform']) {
  for (const opt of all.find((f) => f.key === key).options)
    await check('高级设置', key + ' ' + opt.label, () =>
      eq(build({ [key]: opt.value }).params[key], Number(opt.value)),
    );
}
for (const yes of [true, false])
  for (const dedupe of [true, false])
    await check('高级设置', '平分 ' + yes + ' 去重 ' + dedupe, () => {
      const p = build({ is_average: yes, isRepeat: dedupe }).params;
      eq([p.isAverage, p.isRepeat], [yes, dedupe]);
    });
for (const [unit, value] of [
  [0, 0],
  [1, 12],
  [2, 7],
  [3, 30],
])
  await check('高级设置', '活跃单位 ' + unit, () => {
    const p = build({
      user_activity_time: { active: String(unit), active_num: String(value) },
    }).params;
    eq([p.active, p.activeNum], [unit, value]);
  });
for (const [key, minutes] of [
  [1, 60],
  [2, 1440],
  [3, 1],
]) {
  for (const [name, offset, expected] of [
    ['范围内', 0.5, true],
    ['过期', 1.5, false],
  ] as const)
    await check('过滤', '时效 ' + key + name, () =>
      eq(shared.isCommentTimestampAllowed(Date.now() - offset * minutes * 60000, key, 1), expected),
    );
}
const config = filters,
  triggers = config.triggerWords;
for (const mode of ['1', '2'])
  await check('表单', '屏蔽模式及非活动页剔除 ' + mode, () => {
    const { raw, params: p } = build({ ...config, kws_no_type: mode });
    eq([p.kwsNoType, p.ipList, p.triggerWords], [Number(mode), ['北京', '广东'], triggers]);
    if (mode === '1') {
      eq(p.kwsNo, config.kws_no);
      assert.ok(!('kws_no_comment' in raw) && !('kws_no_name' in raw));
    } else {
      eq([p.kwsNoComment, p.kwsNoName], [config.kws_no_comment, config.kws_no_name]);
      assert.ok(!('kws_no' in raw));
    }
  });
// 预期由人工指定，不用待测函数回填。昵称、评论和地区均为虚构。
for (const [i, [mode, nick, text, ip, expected]] of comments.entries())
  await check('过滤', '合成评论 ' + (i + 1), () => {
    const p = build({ ...config, kws_no_type: mode }).params;
    const hit = shared.matchTriggerWords(text, p.triggerWords);
    eq(
      hit.matched &&
        !shared.isBlockedByWords(text, nick, p).blocked &&
        shared.matchIpList(ip, p.ipList),
      expected,
    );
  });
await check('过滤', '触发词去重保序', () =>
  eq(
    shared.matchTriggerWords('求链接多少钱多少钱', [...triggers, '多少钱']).triggerText,
    '多少钱,求链接',
  ),
);
await check('过滤', '未设置触发词和地域', () => {
  assert.ok(shared.matchTriggerWords('你好', []).matched);
  assert.ok(shared.matchIpList('', []));
});
await check('过滤', '目标数平分余数', () =>
  eq(
    shared.allocateKeywordTargets(['甲', '乙', '丙'], 8, true).map((x: any) => x.targetCount),
    [3, 3, 2],
  ),
);
// 结果去重、历史恢复及脱敏。
const note = {
  video_id: 'qa-note',
  title: '手冲入门',
  video_type: 'normal',
  video_url: 'https://example.invalid/item?token=sample#top',
};
const lead = {
  video_id: note.video_id,
  sec_uid: 'qa-u',
  user_id: 'qa-user',
  nick_name: '访客',
  comment: '多少钱',
  trigger_text: '多少钱',
};
await check('结果', '作品唯一、评论归并、去重开关与恢复', async () => {
  const a = adapter.createResults();
  assert.ok(a.video.insert(note, '手冲'));
  assert.ok(!a.video.insert(note, '咖啡'));
  a.video.markScrolled(note.video_id);
  assert.ok(a.custom.saveCustom(lead, '手冲', true).isNew);
  assert.ok(!a.custom.saveCustom({ ...lead, comment: '忽略' }, '手冲', true).isNew);
  a.custom.saveCustom({ ...lead, comment: '求链接', trigger_text: '求链接' }, '手冲', false);
  a.custom.saveCustom(lead, '手冲', false);
  const b = adapter.createResults(),
    saved: any[] = [];
  await a.flush(async (k: string, row: any) => {
    saved.push(row);
    b.restore(k, row);
  });
  eq(saved.length, 2);
  eq(saved[0].comment_count, 2);
  eq(saved[0].comment, '多少钱\n求链接');
  eq(saved[1].video_url, 'https://example.invalid/item');
  b.restore('skip', { note_count: 1, match_count: 1 });
  eq(adapter.counts(b), { videos: 1, customers: 1 });
  assert.ok(b.video.isVisited(note.video_id));
});
await check('结果', '断点负值拦截', () =>
  assert.throws(() => adapter.resumeKeyword({ keyword: -1 })),
);
await check('结果', '无档案拒绝执行', () =>
  assert.rejects(executor({ profile: null, params: {} }), /档案/),
);
await check('模拟执行器', '已达标时恢复，按版本核对汇总，禁止重新采集', async () => {
  const progress: any[] = [],
    summary: any[] = [],
    checkpoints: any[] = [];
  await executor({
    profile: 'qa',
    browser: { page: { addInitScript: async () => {} } },
    params: { keywords: ['手冲'], targetCount: 1 },
    taskUid: 'fixture',
    checkpoint: null,
    call: async (method: string, data: any) => {
      if (method === 'results.list')
        return {
          rows: [
            { key: 'a', payload: note },
            { key: 'b', payload: { ...lead, kw_text: '手冲', comment_count: 1 } },
            { key: 'c', payload: { note_count: 1, match_count: 1 } },
          ],
          nextCursor: null,
        };
      if (method === 'results.put') throw Error('重复写明细');
      if (method === 'items.get') return { state: 'pending' };
      if (method === 'items.begin') return { attemptId: 'qa' };
      if (method === 'items.finish') summary.push(data.payload);
      if (method === 'progress') progress.push(data);
      if (method === 'checkpoint') checkpoints.push(data);
      return {};
    },
  });
  eq(summary, resultKinds(meta.version).includes('summary') ? [{ note_count: 1, match_count: 1 }] : []);
  eq(progress.at(-1).metrics, { videos: 1, customers: 1 });
  eq(progress.at(-1).done, true);
  eq(checkpoints.length, 1);
  if (meta.progress?.type === 'ratio') {
    assert.ok(progress.length >= 2);
    for (const p of progress) eq([p.finished, p.total], [1, 1]);
  }
});
for (const patch of [
  { targetCount: 1.5 },
  { keywords: terms(301) },
  { user_activity_time: { active: '1', active_num: '0' } },
]) {
  try {
    const p = build(patch).params;
    observations.push({
      field: Object.keys(patch)[0],
      keywords: p.keywords.length,
      count: p.targetCount,
      active: p.activeNum,
    });
  } catch {
    observations.push({ field: Object.keys(patch)[0], rejected: true });
  }
}
writeFileSync(
  resolve(dir, 'offline.json'),
  JSON.stringify(
    {
      revision,
      version: meta.version,
      app: execFileSync('git', ['--no-optional-locks', 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      rows,
      observations,
    },
    null,
    2,
  ),
);
const failed = rows.filter((r) => !r.pass);
console.log(JSON.stringify({ checks: rows.length, failures: failed, observations }).slice(0, 1600));
if (failed.length) process.exitCode = 1;
