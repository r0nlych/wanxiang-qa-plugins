// 仅显式读取资产时首次获取，已有缓存绝不自动拉取或重置。
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, readFileSync, statSync, mkdirSync, lstatSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
export const assetRepo = 'https://github.com/r0nlych/wanxiang-qa-assets.git';

export function assets(root: string, acquire = false) {
  const config = resolve(root, 'config/local/qa-assets.local.json');
  const configured = process.env.WANXIANG_QA_ASSETS ?? (existsSync(config)
    ? JSON.parse(readFileSync(config, 'utf8').replace(/^\uFEFF/, '')).root : undefined);
  const path = configured ?? resolve(root, 'data/private/wanxiang-qa-assets');
  if (acquire && configured === undefined && !existsSync(path)) {
    let parent = root;
    for (const part of ['data', 'private']) {
      parent = resolve(parent, part);
      if (!existsSync(parent)) mkdirSync(parent, { mode: 0o700 });
      if (realpathSync(parent) !== parent) throw Error('未找到测试资产，缓存目录存在重定向');
    }
    if (lstatSync(path, { throwIfNoEntry: false })) throw Error('未找到测试资产，目标路径已占用');
    const result = spawnSync('git', ['clone','--quiet','--depth=1','--single-branch','--branch','main','--',
      assetRepo, path], {
      cwd: parent, timeout: 180000, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    if (result.status !== 0) throw Error('未找到测试资产，请检查 Git、私有仓读取权限或配置 WANXIANG_QA_ASSETS');
  }
  if (typeof path !== 'string' || !isAbsolute(path) || !existsSync(path))
    throw Error('未找到测试资产，请配置 WANXIANG_QA_ASSETS 或本地资产目录');
  const dir = realpathSync(path);
  const index = resolve(dir, 'index.adoc');
  if (!existsSync(index) || realpathSync(index) !== index || !statSync(index).isFile())
    throw Error('未找到测试资产入口 index.adoc');
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      { cwd: dir, encoding: 'utf8', timeout: 10000, windowsHide: true });
    if (r.status !== 0) throw Error('未找到测试资产 Git 版本');
    return r.stdout.trim();
  };
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== dir)
    throw Error('未找到测试资产独立仓库');
  return { workspace: root, dir, index, commit: git('rev-parse', '--verify', 'HEAD'),
    dirty: !!git('status', '--porcelain', '--untracked-files=normal') };
}
