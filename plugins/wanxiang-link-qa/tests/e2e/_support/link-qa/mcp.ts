import { schema, validVersion } from './runtime.ts';
// 仅通过部署环境或维护工作区选择受控启动器。业务请求和素材不能决定执行路径。
import { spawn, spawnSync } from 'node:child_process';
import { assetRepo } from './assets.ts';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { hostname } from 'node:os';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Controlled, backends, isValidIdentifier, isValidEnvironment, resolveBackend, prepareCall, type Options, type Args } from './controlled.ts';
import { ReadRefusal, Client, stdio } from './rpc.ts';
import { execute, assess } from './session.ts';
import { isWorkspace, record, safeId, validGeneration, type Profile } from './report.ts';

type Live = Omit<Options, 'source'>;
function canonical(v: any): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v);
}
// 只作请求一致性校验，不能代替可信启动器的授权决策。
export function fingerprint(args: Args) {
  return createHash('sha256')
    .update(canonical({ action: 'task_create', args }))
    .digest('hex');
}
export function reserve(root: string, profile: Profile, options: Live, params: unknown) {
  const args = prepareCall(profile, { ...options, source: 'live' }, params);
  let dir = realpathSync(root);
  for (const part of ['data', 'private', 'mcp-requests']) {
    dir = resolve(dir, part);
    if (!existsSync(dir)) mkdirSync(dir);
    if (realpathSync(dir) !== dir) throw Error('授权预览目录异常');
  }
  const file = resolve(dir, args.operationId + '.json');
  const digest = fingerprint(args);
  const stamp = JSON.stringify({
    host: options.host,
    backend: options.backend,
    operationId: args.operationId,
    sha256: digest,
  });
  if (existsSync(file)) {
    if (readFileSync(file, 'utf8') !== stamp || existsSync(file + '.used'))
      throw Error('请求内容变化或编号已使用');
  } else writeFileSync(file, stamp, { flag: 'wx', mode: 0o600 });
  return {
    args,
    digest,
    claim: (actual: Args) => {
      if (fingerprint(actual) !== digest || readFileSync(file, 'utf8') !== stamp)
        throw Error('请求变化');
      writeFileSync(file + '.used', 'claimed', { flag: 'wx', mode: 0o600 });
    },
  };
}
// 只信测试仓绑定的设备。不得把测试机映射到本机，不能从自然语言或业务请求指定 SSH 参数。
export type Device = 'test-pc' | 'local';
export function targetHost(root: string, device: Device) {
  if (device === 'local') return hostname();
  const path = resolve(root, 'config/local/test-pc.local.json');
  if (device !== 'test-pc' || !existsSync(path)) return;
  const cfg = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const h = cfg.expectedHostname;
  if (
    cfg.sshHost !== 'test-pc' ||
    typeof h !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/.test(h) ||
    ['localhost', '127.0.0.1', 'test-pc', hostname().toLowerCase()].includes(h.toLowerCase())
  )
    return;
  return h as string;
}
// 私有仓 qa-runtime 独立提交。只取发布时配套的两个文件，素材分支更新不影响执行代码。
const runtimeCommit = '711d4999aaffcd599d7e33707a39ae6a18fa7795';
function launcher(root: string) {
  if (process.env.WANXIANG_QA_HOST) return process.env.WANXIANG_QA_HOST;
  if (isWorkspace(root)) {
    const standalone = resolve(root, 'mcp/dist/qa-host.mjs');
    if (existsSync(standalone) || existsSync(resolve(root, 'mcp/build.mjs'))) return standalone;
    return resolve(root, '../worker3-app/packages/worker3-harness/mcp/dist/controlled/qa-host.mjs');
  }
  const manual = resolve(root, 'bin/qa-host.mjs');
  return existsSync(manual) ? manual : resolve(root, 'bin', runtimeCommit, 'qa-host.mjs');
}

export function setupHost(root: string) {
  const entry = launcher(root);
  if (existsSync(entry)) return { entry, installed: false };
  if (process.env.WANXIANG_QA_HOST || isWorkspace(root)) throw Error('未找到已配置的启动器 ' + entry);
  const bin = resolve(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const tmp = mkdtempSync(resolve(bin, '.qa-'));
  try {
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, {
        cwd: tmp, windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      });
      if (r.error) throw r.error;
      if (r.status !== 0) throw Error('获取 MCP 启动器失败，请检查 Git 网络和 wanxiang-qa-assets 私有仓读取权限');
      return r.stdout;
    };
    git('init', '--bare', '--quiet');
    git('fetch', '--quiet', '--no-tags', '--depth=1', assetRepo, runtimeCommit);
    const stage = resolve(tmp, 'runtime');
    mkdirSync(stage);
    for (const name of ['qa-host.mjs', 'qa-channel'])
      writeFileSync(resolve(stage, name), git('cat-file', 'blob', runtimeCommit + ':' + name));
    try {
      renameSync(stage, resolve(bin, runtimeCommit));
    } catch (err) {
      if (!existsSync(entry)) throw err;
    }
    return { entry, installed: true };
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function remoteQaHost(root: string, device: Device) {
  if (device !== 'test-pc') return undefined;
  const path = resolve(root, 'config/local/test-pc.local.json');
  if (!existsSync(path)) return undefined;
  try {
    const cfg = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return typeof cfg.remoteQaHost === 'string' && cfg.remoteQaHost.trim()
      ? cfg.remoteQaHost.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

export function launchArgs(root: string, device: Device, host: string, backend: string) {
  const channel =
    Object.entries(backends).find(([, hostVal]) => hostVal === backend)?.[0] ??
    (isValidEnvironment(backend) ? backend : undefined);
  if (!channel || !host || targetHost(root, device) !== host) throw Error('目标或环境不匹配');
  const entry = launcher(root);
  if (!isAbsolute(entry) || !/[/\\]qa-host\.mjs$/i.test(entry))
    throw Error('请指定公司提供的 qa-host.mjs 绝对路径');
  const remoteEntry = remoteQaHost(root, device);
  return [
    entry,
    ...(device === 'test-pc' ? ['--ssh', 'test-pc'] : ['--local']),
    host,
    channel,
    ...(remoteEntry ? [remoteEntry] : []),
  ];
}
// 客户端会话核验和写授权由目标机 MCP 处理。插件不持有 SSH 凭据或签发票据。
export async function runHosted(
  root: string,
  profile: Profile,
  options: Live,
  params: unknown,
  timeoutMs = 120000,
  submitOnly = false,
  shared?: Connection,
) {
  const { host, intent } = options,
    device = options.device ?? 'test-pc';
  if (
    !host ||
    targetHost(root, device) !== host ||
    !['preflight', 'normal', 'negative'].includes(intent)
  )
    return execute(profile, host, params);
  const session = shared ?? openConnection(root, device, host, options.backend);
  if (session.host !== host || session.backend !== options.backend || session.device !== device)
    throw Error('批次连接错配');
  try {
    const adapter = new Controlled(session.client, profile, {
      ...options,
      device,
      source: 'live',
      // 仅本地记录操作号、防止重复请求。真正的授权由目标机 MCP 执行。
      recordAttempt: (args) =>
        reserve(
          root,
          profile,
          {
            ...options,
            version: args.version ?? '',
            resourceId: args.browserId,
            browserIds: args.browserIds,
            operationId: args.operationId,
          },
          args.params,
        ).claim(args),
    });
    const previousRetries = session.client.readRetries;
    const report = await execute(profile, host, params, adapter, timeoutMs, submitOnly);
    const retries = session.client.readRetries - previousRetries;
    if (retries) report.counts.mcpReadRetries = retries;
    if (session.client.accountContext) report.accountContext = session.client.accountContext;
    const lastStep = report.steps.at(-1);
    if (lastStep && lastStep.status === 'BLOCKED' && lastStep.reason === '前置检查异常或超时，未提交') {
      const stderrHint = (await session.readStderr?.()) || session.stderrSummary?.();
      if (stderrHint) lastStep.reason = `前置检查异常或超时，未提交（${stderrHint}）`;
    }
    return report;
  } finally {
    if (!shared) await session.close();
  }
}
export type Connection = {
  host: string;
  backend: string;
  device: Device;
  client: Client;
  stderrSummary?: () => string;
  readStderr?: () => Promise<string>;
  close: () => void | Promise<void>;
};
// 借用的连接由批次关闭，仍按每次查询的设备绑定和环境核对目标。
export function readConnection(root: string, device: Device, host: string, env: string, shared?: Connection) {
  const backend = resolveBackend(env);
  if (!shared) return openConnection(root, device, host, backend);
  if (shared.device !== device || shared.host !== host || shared.backend !== backend)
    throw Error('批次连接错配');
  return shared;
}
export type LiveSkill = {
  skillId: string;
  name?: string;
  version?: string;
  platform?: string;
  category?: string;
  tags?: string[];
  description?: string;
  installed?: boolean;
  source?: string;
};
export type BrowserInfo = {
  browserId: string;
  name?: string;
  engine?: string;
  platform?: string;
  busy?: boolean;
  status?: string;
  authorizedAccounts?: Array<Record<string, unknown>>;
};
export async function listBrowsers(
  client: Pick<Client, 'read' | 'has'>,
  signal: AbortSignal,
): Promise<BrowserInfo[]> {
  const items: BrowserInfo[] = [];
  for (let after = 0; ; ) {
    const page = await client.read('browser_list', { after, limit: 100 }, signal);
    if (
      !Array.isArray(page.items) ||
      !Number.isSafeInteger(page.total) ||
      page.items.length > 100 ||
      after + page.items.length > page.total
    )
      throw Error('档案列表不完整');
    for (const b of page.items) {
      if (typeof b?.browserId !== 'string' || !b.browserId) continue;
      const d = client.has('browser_status')
        ? await client.read('browser_status', { browserId: b.browserId }, signal)
        : b;
      if (d.browserId !== b.browserId) throw Error('档案身份不符');
      items.push({
        browserId: b.browserId,
        name: typeof d.name === 'string' ? d.name : typeof b.name === 'string' ? b.name : undefined,
        engine: typeof d.engine === 'string' ? d.engine : typeof b.engine === 'string' ? b.engine : undefined,
        platform: typeof d.platform === 'string' ? d.platform : typeof b.platform === 'string' ? b.platform : undefined,
        busy: typeof d.busy === 'boolean' ? d.busy : typeof b.busy === 'boolean' ? b.busy : undefined,
        status: typeof d.status === 'string' ? d.status : typeof b.status === 'string' ? b.status : undefined,
        authorizedAccounts: Array.isArray(d.authorizedAccounts) ? d.authorizedAccounts : undefined,
      });
    }
    after += page.items.length;
    if (after === page.total) break;
    if (!page.items.length || page.next !== after) throw Error('档案分页异常');
  }
  return items;
}
export function pickBestBrowser(
  browsers: BrowserInfo[],
  platform: string,
  engines: string[] = [],
): BrowserInfo | undefined {
  const normalize = (v: unknown) =>
    String(v ?? '')
      .toLowerCase()
      .replace(/[\s_-]/g, '');
  const aliases =
    platform === '抖音'
      ? ['抖音', 'dy', 'douyin', 'douyin.com', 'www.douyin.com']
      : platform === '小红书'
        ? ['小红书', 'xhs', 'xiaohongshu', 'xiaohongshu.com', 'www.xiaohongshu.com', 'rednote']
        : platform === '视频号'
          ? ['视频号', 'sph', 'shipinhao', 'channels', 'channels.weixin.qq.com']
          : [normalize(platform)];
  const matches = (v: string) => aliases.includes(v);
  const candidates: Array<{ browser: BrowserInfo; score: number; matched: boolean }> = [];
  for (const b of browsers) {
    const platformTags = [b.platform].map(normalize).filter(Boolean);
    if (platformTags.length && !platformTags.some(matches)) continue;
    const history = Array.isArray(b.authorizedAccounts)
      ? b.authorizedAccounts.map((r: any) => normalize(r?.platform)).filter(Boolean)
      : [];
    const matched = platformTags.some(matches) || history.some(matches);
    if (!matched && history.length) continue;
    const score =
      Number(Boolean(b.engine && engines.includes(b.engine))) * 2 +
      Number(b.busy === false || b.status === 'idle');
    candidates.push({ browser: b, score, matched });
  }
  const ranked = candidates.filter((c) => c.matched).sort((a, b) => b.score - a.score);
  return ranked[0]?.browser ?? (candidates.length === 1 ? candidates[0].browser : undefined);
}
export async function inspectBrowsers(
  root: string,
  target: Device,
  env: string,
  shared?: Connection,
) {
  const host = targetHost(root, target) ?? (target === 'local' ? hostname() : undefined);
  if (!host) throw Error('未找到目标主机绑定');
  const conn = readConnection(root, target, host, env, shared);
  try {
    await checkReadTarget(conn, AbortSignal.timeout(60000));
    const items = await listBrowsers(conn.client, AbortSignal.timeout(60000));
    return { host, environment: env, ok: true as const, items };
  } finally {
    if (!shared) await conn.close();
  }
}
export async function searchSkills(
  client: Pick<Client, 'read'>, signal: AbortSignal,
  filters: { query?: string; category?: string; source?: string } = {},
) {
  const skills: LiveSkill[] = [];
  for (let after = 0; ; ) {
    const page = await client.read('skill_search', { ...filters, after, limit: 100 }, signal);
    if (!Array.isArray(page.items)) throw Error('客户端未返回技能列表');
    skills.push(...page.items);
    if (page.next == null) return skills;
    if (!Number.isSafeInteger(page.next) || page.next <= after) throw Error('技能列表分页游标异常');
    after = page.next;
  }
}
export async function getSkill(
  client: Pick<Client, 'read'>, skillId: string, signal: AbortSignal, version?: string,
) {
  const query = { skillId, ...(version ? { version } : {}) };
  return schema({ skillId }, await client.read('skill_get', query, signal), version);
}
export type TaskCommand = 'task_logs' | 'task_history' | 'task_get' | 'task_result' | 'task_list'
  | 'task_list_by_skill' | 'task_history_skills' | 'task_control'
  | 'task_lookup' | 'task_retry_info' | 'task_retry' | 'task_sources' | 'task_source_targets'
  | 'schedule_create';
export async function taskCommand(
  client: Pick<Client, 'call' | 'controlRequiresVersion'>, action: TaskCommand,
  args: Record<string, unknown>, signal: AbortSignal,
) {
  // 有些宿主按任务版本控制，有些只要任务号。仅在协议要求且调用方未给版本时读一次快照。
  if (action === 'task_control' && client.controlRequiresVersion && args.version === undefined) {
    const snapshot = await client.call('task_get', { taskUid: args.taskUid }, signal);
    if (!snapshot.ok) return snapshot;
    if (snapshot.data?.taskUid !== args.taskUid || !validGeneration(snapshot.data?.version))
      throw Error('任务快照与任务号不符或缺少任务版本，未发送控制命令');
    args = { ...args, version: snapshot.data.version };
  }
  if (action === 'task_retry' && args.operationId === undefined) {
    args = { ...args, operationId: randomUUID() };
  }
  return client.call(action, args, signal);
}
// 只转述经过白名单匹配的启动失败，不把本地路径、账号或其他 stderr 当成对外错误信息。
export async function checkReadTarget(conn: Connection, signal: AbortSignal) {
  try {
    await conn.client.init(signal);
    const info = await conn.client.probe(signal);
    if (
      info.target !== conn.host ||
      !isValidIdentifier(info.identifier) ||
      (conn.backend !== 'auto' && info.backend !== conn.backend)
    )
      throw Error('请求目标环境不匹配，请核对设备、客户端和后端，未切换目标');
  } catch (err) {
    const hint = (await conn.readStderr?.()) || '';
    if (hint.startsWith('QA 启动失败：当前打开的客户端环境为'))
      throw Error(hint.replace(/^QA 启动失败：/, ''));
    const mismatch = /^QA 启动失败：QA 项目后端环境不匹配（预期 ([^，]+)，实际 ([^）]+)）。未切换目标。$/.exec(hint);
    if (mismatch)
      throw Error('请求目标后端不匹配（预期 ' + mismatch[1] + '，实际 ' + mismatch[2] + '），未切换目标。请核对 --env 与项目配置');
    if (hint.startsWith('QA 启动失败：QA 目标主机不匹配'))
      throw Error('请求目标主机不匹配，未切换机器，请核对设备绑定');
    if (hint.startsWith('QA 启动失败：QA 启动协议版本不兼容'))
      throw Error('请求目标与本机 MCP 启动协议不兼容，请核对两端构建版本');
    if (signal.aborted) throw Error('请求目标的 MCP 连接超时，未开始查询');
    throw err;
  }
}
export function sanitizeStderr(raw: string) {
  const lines = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  const picked =
    lines.find(
      (line) =>
        !/^\(node:\d+\)\s+/.test(line) &&
        !/^\(Use `node --trace-/.test(line) &&
        !/^(?:file:\/\/\/|at\s+)/.test(line),
    ) ?? lines[0];
  return picked.slice(0, 160);
}
export function openConnection(
  root: string,
  device: Device,
  host: string,
  backend: string,
): Connection {
  const args = launchArgs(root, device, host, backend);
  if (!existsSync(args[0])) args[0] = setupHost(root).entry;
  const proc = spawn(process.execPath, args, {
    cwd: root,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrBuf = '';
  let notifyStderr: (() => void) | undefined;
  proc.stderr?.on('data', (chunk: Buffer | string) => {
    if (stderrBuf.length < 1024) stderrBuf += String(chunk);
    if (stderrBuf.trim()) {
      notifyStderr?.();
      notifyStderr = undefined;
    }
  });
  const rpc = stdio(proc.stdout, proc.stdin);
  proc.once('error', () => rpc.close?.());
  // 等待本批次的启动器释放管道与工作目录，不影响已受理的业务。
  const closed = new Promise<void>((done) => proc.once('close', () => done()));
  return {
    host,
    backend,
    device,
    client: new Client(rpc, host),
    stderrSummary: () => sanitizeStderr(stderrBuf),
    readStderr: async () => {
      if (!stderrBuf.trim()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            closed,
            new Promise<void>((done) => {
              notifyStderr = done;
              timer = setTimeout(done, 150);
            }),
          ]);
        } finally {
          clearTimeout(timer);
          notifyStderr = undefined;
        }
      }
      return sanitizeStderr(stderrBuf);
    },
    close: async () => {
      rpc.close?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((done) => {
            timer = setTimeout(() => {
              proc.kill();
              done();
            }, 1500);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
export async function queryHosted(
  connection: Connection,
  profile: Profile,
  options: Live,
  taskUid: string,
  mode: 'progress' | 'results' | 'wait',
  timeoutMs = 120000,
) {
  const run = record(profile, 'live');
  const { host, version } = options;
  if (
    connection.host !== host ||
    connection.backend !== options.backend ||
    connection.device !== (options.device ?? 'test-pc') ||
    !safeId(taskUid) ||
    (version !== '' && !validVersion(version))
  ) {
    run.step('历史查询', { status: 'BLOCKED', reason: '目标、版本或任务号不匹配' });
    return run.result();
  }
  Object.assign(run.identity, { host, taskUid, version: version || undefined, operationId: options.operationId });
  const adapter = new Controlled(connection.client, profile, { ...options, source: 'live' });
  const signal = AbortSignal.timeout(timeoutMs);
  const previousRetries = connection.client.readRetries;
  try {
    const final = await adapter.inspectTask(taskUid, signal, mode === 'wait');
    return await assess(
      run,
      profile,
      { host, version, skillId: profile.skillId },
      taskUid,
      final,
      adapter,
      signal,
      mode !== 'progress',
      options.collectFailedFinal,
    );
  } catch (error) {
    if (error instanceof ReadRefusal) {
      run.identity.raw = { ...run.identity.raw, queryError: error.raw };
      run.identity.code = error.code;
      run.identity.rejectedBy = error.by;
    }
    const stderrHint = !(error instanceof ReadRefusal) ? connection.stderrSummary?.() : '';
    const reason = connection.client.readRetries > previousRetries
      ? '已补读终态结果页，仍未取得完整的同机证据'
      : '未取得该任务的同机证据，未重试';
    run.step('历史查询', {
      status: 'UNVERIFIED',
      reason: stderrHint ? `${reason}（${stderrHint}）` : reason,
    });
    return run.result();
  } finally {
    const retries = connection.client.readRetries - previousRetries;
    if (retries) run.counts.mcpReadRetries = retries;
  }
}
