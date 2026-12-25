// 只在用户明确要求源码离线回归时读取本地技能提交和组参代码。
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { contract } from './contract.ts';
import type { Check } from '../_support/link-qa/report.ts';
export function offline(root: string, out: string, rev: string): Check & { version?: string } {
  const repo = resolve(root, '../worker3-app-skills');
  if (!existsSync(resolve(root, '../worker3-app/node_modules/tsx/package.json')))
    return { status: 'BLOCKED', reason: '缺少同级客户端仓的 tsx 依赖' };
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const sha = git('rev-parse', '--verify', rev + '^{commit}').trim();
  const m = JSON.parse(git('show', sha + ':skills/browser/xhs/xhs-keyword/skill.json'));
  const problems = contract(m);
  if (problems.length) return { status: 'BLOCKED', reason: problems.join('，') };
  const proc = spawnSync('python', ['-B', resolve(import.meta.dirname, 'snapshot.py'), sha, out], {
    cwd: root,
    timeout: 110000,
    windowsHide: true,
    stdio: 'ignore',
  });
  const file = resolve(out, 'offline.json');
  if (proc.error || !existsSync(file))
    return { status: 'BLOCKED', reason: '源码离线环境未生成完整报告' };
  const report = JSON.parse(readFileSync(file, 'utf8'));
  if (
    report.revision !== sha ||
    report.version !== m.version ||
    !Array.isArray(report.rows) ||
    !report.rows.length
  )
    return { status: 'UNVERIFIED', reason: '离线结果缺失或版本不一致' };
  const failed = report.rows.filter((r: any) => r.pass !== true).length;
  return {
    status: failed || proc.status !== 0 ? 'FAIL' : 'PASS',
    checks: report.rows.length,
    failed,
    version: m.version,
    reason: '源码离线检查，技能提交 ' + sha.slice(0, 10) + '，不代表真机执行',
  };
}
