// 任务状态和业务证据分开验收。缺少真实对照时不能判通过。
import type { ResultAcceptanceContract as Contract } from '../../scenarios/types.ts';
type Row = Record<string, unknown>;
export type Evidence = {
  skillId: string;
  scenarioId: string;
  taskUid: string;
  terminal: string;
  history: string[];
  counts?: Record<string, number>;
  tables?: Record<string, Row[]>;
  layers?: Record<string, boolean>;
  assertions?: Record<string, boolean>;
  before?: Row[];
  after?: Row[];
  expected?: Row[];
  key?: string;
  document?: { columnsMatch: boolean; rowsMatch: boolean; sameOrder: boolean };
};
export function compareRows(expected: Row[], actual: Row[], key: string) {
  const index = (rows: Row[]) => new Map(rows.map((x) => [x[key], x]));
  const byId = index(actual);
  if (
    index(expected).size !== expected.length ||
    byId.size !== actual.length ||
    !expected.length ||
    [...expected, ...actual].some((x) => !x[key])
  )
    return undefined;
  return (
    actual.length === expected.length &&
    expected.every((x) => {
      const y = byId.get(x[key]);
      return (
        y &&
        Object.keys(x).every(
          (k) =>
            Object.hasOwn(y, k) &&
            JSON.stringify(x[k]) === JSON.stringify(y[k]),
        )
      );
    })
  );
}
export function assess(c: Contract, uid: string, e: Evidence) {
  const failures: string[] = [],
    missing: string[] = [];
  const check = (label: string, result?: boolean) => {
    if (result !== true) (result === false ? failures : missing).push(label);
  };
  if (
    !uid ||
    e.taskUid !== uid ||
    e.skillId !== c.skillId ||
    e.scenarioId !== c.scenarioId
  )
    return { status: 'UNVERIFIED', failures, missing: ['证据不属于当前任务'] };
  const a = c.acceptance,
    t = c.expectedTaskStatus;
  if (
    ![
      'completed',
      'failed',
      'stopped',
      'cancelled',
      'rejected',
      'needs_review',
      'scheduled-active',
    ].includes(e.terminal)
  )
    missing.push('未确认终态');
  else
    check(
      '终态 ' + e.terminal,
      !t.forbiddenStates.some((s) => s === e.terminal) &&
        t.terminalStates.some((s) => s === e.terminal),
    );
  if (t.intermediateStates.includes('paused')) {
    const paused = e.history.indexOf('paused');
    if (paused < 0 || !e.history.slice(paused + 1).some(x => x === 'running' || x === 'queued'))
      missing.push('缺少暂停后恢复运行的证据');
  }
  for (const k of a.violationCounters)
    check(k, e.counts?.[k] === undefined ? undefined : e.counts[k] === 0);
  for (const table of a.outputTables) {
    const rows = e.tables?.[table.table];
    if (!rows) missing.push('结果明细 ' + table.table);
    else if (rows.length)
      for (const col of table.requiredColumns)
        check(
          table.table + '.' + col,
          rows.every((r) => Object.hasOwn(r, col)),
        );
    check(table.checkRule, e.assertions?.[table.checkRule]);
  }
  if (a.exportedDocuments)
    check(
      '导出文件',
      e.document &&
        e.document.columnsMatch &&
        e.document.rowsMatch &&
        e.document.sameOrder,
    );
  if (e.expected && e.after && e.key) {
    const key = e.key,
      ids = new Set(e.expected.map((x) => x[key]));
    check(
      '目标数据',
      compareRows(
        e.expected,
        e.after.filter((x) => ids.has(x[key])),
        key,
      ),
    );
  }
  if (c.slug === 'wx-kefu' && c.scenarioId.endsWith('observe-only-zero-send'))
    check(
      '只观察禁止发送',
      e.counts?.['tableCounts.reply'] === undefined
        ? undefined
        : e.counts['tableCounts.reply'] === 0,
    );
  if (
    c.expectedTaskStatus.intermediateStates.includes(
      'running(watchPhase=probe)',
    )
  ) {
    let cursor = 0;
    for (const state of e.history)
      if (
        state ===
        [
          'running(watchPhase=probe)',
          'queued(waitReason=cooldown)',
          'running(watchPhase=probe)',
          'running(watchPhase=run)',
        ][cursor]
      )
        cursor++;
    if (cursor < 4) missing.push('缺少完整值守状态转换');
  }
  if (e.before && e.after && e.expected && e.key) {
    const key = e.key,
      targets = new Set(e.expected.map((x) => x[key]));
    const controls = e.before.filter((x) => !targets.has(x[key]));
    if (controls.length)
      check(
        '未选对象保持原样',
        compareRows(
          controls,
          e.after.filter((x) => !targets.has(x[key])),
          key,
        ),
      );
  }
  for (const l of a.evidenceLayers)
    if (l.required) check(l.assertion, e.layers?.[l.layer]);
  for (const rule of [...a.passCriteria, ...c.cleanupChecks])
    check(rule, e.assertions?.[rule]);
  if (!a.passCriteria.length) missing.push('未定义业务通过条件');
  return {
    status: failures.length ? 'FAIL' : missing.length ? 'UNVERIFIED' : 'PASS',
    failures,
    missing,
  };
}
