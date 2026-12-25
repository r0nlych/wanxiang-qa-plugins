import { validVersion } from './runtime.ts';
// 仅通过部署环境或维护工作区选择受控启动器。业务请求和素材不能决定执行路径。
import { spawn } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { hostname } from 'node:os';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Controlled, backends, prepareCall, type Options, type Args } from './controlled.ts';
import { ReadRefusal, Client, stdio } from './rpc.ts';
import { execute, assess } from './session.ts';
import { isWorkspace, record, safeId, type Profile } from './report.ts';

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
export function launchArgs(root: string, device: Device, host: string, backend: string) {
  const channel = backend === backends.dev ? 'dev' : backend === backends.test ? 'test' : undefined;
  if (!channel || !host || targetHost(root, device) !== host) throw Error('目标或环境不匹配');
  const entry = process.env.WANXIANG_QA_HOST || (isWorkspace(root)
    ? resolve(root, '../worker3-app/packages/worker3-harness/mcp/dist/controlled/qa-host.mjs')
    : resolve(root, 'bin/qa-host.mjs'));
  if (!isAbsolute(entry) || !/[/\\]qa-host\.mjs$/i.test(entry))
    throw Error('请指定公司提供的 qa-host.mjs 绝对路径');
  return [entry, ...(device === 'test-pc' ? ['--ssh', 'test-pc'] : ['--local']), host, channel];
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
    const report = await execute(profile, host, params, adapter, timeoutMs, submitOnly);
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
  return picked
    .replace(/(bearer\s+|(?:password|token|secret|cookie|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi, '$1***')
    .replace(/https?:\/\/[^\s]+|[\w.+-]+@[\w.-]+\.\w+|wxid_[\w-]+|(?<!\d)1[3-9]\d{9}(?!\d)/gi, '[已脱敏]')
    .slice(0, 160);
}
export function openConnection(
  root: string,
  device: Device,
  host: string,
  backend: string,
): Connection {
  const args = launchArgs(root, device, host, backend);
  if (!existsSync(args[0])) throw Error('缺少受控 MCP 启动器，请配置 WANXIANG_QA_HOST 指向公司提供的 qa-host.mjs');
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
    );
  } catch (error) {
    if (error instanceof ReadRefusal) {
      run.identity.raw = { ...run.identity.raw, queryError: error.raw };
      run.identity.code = error.code;
      run.identity.rejectedBy = error.by;
    }
    const stderrHint = !(error instanceof ReadRefusal) ? connection.stderrSummary?.() : '';
    run.step('历史查询', {
      status: 'UNVERIFIED',
      reason: stderrHint
        ? `未取得该任务的同机证据，未重试（${stderrHint}）`
        : '未取得该任务的同机证据，未重试',
    });
    return run.result();
  }
}
