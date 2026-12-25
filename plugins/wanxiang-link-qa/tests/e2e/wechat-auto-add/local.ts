// 只复用本仓离线样本。绝不发送或上传名单。
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { inspectManifest, version } from './contract.ts';
import type { Check } from '../_support/link-qa/report.ts';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
export function dataset(root: string) {
  const d = spawnSync('python', ['-B', resolve(import.meta.dirname, 'datasets.py'), '--ensure'], {
    cwd: root,
    env: { ...process.env, WANXIANG_QA_ACTIVE_ROOT: root, PYTHONUTF8: '1' },
    timeout: 45000,
    encoding: 'utf8',
    windowsHide: true,
  });
  const id = d.stdout?.trim();
  if (d.status !== 0 || !id || !/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(id)) return;
  const data = read(resolve(root, 'data/private/wechat-auto-add-offline', id, 'cases.json'));
  if (data.offlineOnly !== true || data.formatVersion !== 2 || data.cases?.length !== 48) return;
  return {
    offlineOnly: true,
    dataset: id,
    files: data.cases.length,
    sequence: data.sequence,
    random: data.random,
  };
}

export function prepare(root?: string): { check: Check; data?: unknown } {
  const data = root ? dataset(root) : undefined;
  if (!data)
    return {
      check: { status: 'BLOCKED', reason: '缺少可信测试仓、Python、openpyxl 或离线文件不完整' },
    };
  return {
    data,
    check: { status: 'PASS', files: data.files, reason: '合成样本批次 ' + data.dataset },
  };
}
export function offline(root: string) {
  const m = read(resolve(root, '../worker3-app-skills/skills/python/wechat/wxauto-add/skill.json'));
  return {
    ...inspectManifest(m),
    ...(typeof m.version === 'string' ? { version: m.version } : {}),
  };
}
