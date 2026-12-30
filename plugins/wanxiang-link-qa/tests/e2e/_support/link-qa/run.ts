// 所有业务用同一入口和退出码。在线执行没有正式适配器时立即阻塞，绝不尝试其他通道。
import { readFileSync } from 'node:fs';

import { resolve } from 'node:path';
import {
  record,
  inspectEvidence,
  offlineCheck,
  project,
  folder,
  save,
  safeHost,
  safeId,
  validGeneration,
  type Check,
  type Mode,
  type Report,
} from './report.ts';
import { validVersion, timing } from './runtime.ts';
import { execute } from './session.ts';
import { dispatch } from './dispatch.ts';
import { reserve, runHosted } from './mcp.ts';
import { resolveBackend, isValidEnvironment, negativeSample } from './controlled.ts';
import { profiles } from './profiles.ts';
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
export async function start(name: string, [command, ...args]: string[]) {
  const profile = profiles[name];
  if (!Object.hasOwn(profiles, name)) throw Error('业务未注册');
  const modes = ['selftest', 'data', 'offline', 'verify', 'live', 'plan', 'preflight', 'negative'];
  const supported = modes.includes(command);
  const mode = (
    supported ? (['negative', 'preflight'].includes(command) ? 'live' : command) : 'invalid'
  ) as Mode;
  const run = record(profile, mode);
  let dest: string | undefined, output: unknown;
  function finish(report: Report) {
    if (dest)
      try {
        save(dest, report);
      } catch {
        console.error('报告未完整保存，保留已有文件，不重跑');
        process.exitCode = 2;
      }
    console.log(
      JSON.stringify(
        { ...report, ...(dest ? { directory: dest } : {}), ...(output ? { data: output } : {}) },
        null,
        2,
      ),
    );
    process.exitCode ??= ['PASS', 'RECORDED'].includes(report.status)
      ? 0
      : report.status === 'FAIL'
        ? 1
        : 2;
  }

  try {
    if (
      !supported ||
      !(mode === 'verify'
        ? args.length === 4 &&
          /^\d+$/.test(args[3]) &&
          validGeneration(Number(args[3])) &&
          safeId(args[1]) &&
          safeId(args[2])
        : mode === 'offline' && profile.revision
          ? args.length === 0 || (args.length === 1 && /^[a-f0-9]{8,40}$/.test(args[0]))
          : mode === 'live' || mode === 'plan'
            ? (command === 'live' && args.length === 0) || args.length === 1
            : !args.length)
    ) {
      run.step('命令检查', {
        status: 'BLOCKED',
        reason:
          '仅允许 selftest、data、offline、verify 报告 主机 任务号 代次、plan/preflight/live/negative 请求文件',
      });
      return finish(run.result());
    }
    if (mode === 'selftest') {
      run.step(
        '插件自检',
        profile.selfCheck?.() ?? {
          status: profile.skillId && profile.tables.length ? 'PASS' : 'BLOCKED',
          reason: '仅检查本地注册信息与结果表声明',
        },
      );
      return finish(run.result());
    }
    if (mode === 'data') {
      const prepared = profile.prepare(
        profile.workspaceData || profile.scenario ? project() : undefined,
      );
      output = prepared.data;
      run.step('备数', prepared.check);
      return finish(run.result());
    }
    const root = project();
    if (mode === 'live' || mode === 'plan') {
      // 单项未给请求文件时也只使用统一入口的私有预设或登记样本。
      if (root && command === 'live' && !args.length) {
        const r = await dispatch(root, {
          action: 'submit',
          target: 'test-pc',
          explicitTarget: false,
          scenario: 'normal',
          skills: [name],
          latest: false,
          failedOnly: false,
        });
        console.log(JSON.stringify(r, null, 2));
        process.exitCode = !Array.isArray(r) && r.accepted === 1 ? 0 : 2;
        return;
      }
      if (!root || !args[0]) return finish(await execute(profile, '', undefined));
      // 仅解析业务输入。没有开关可以从文件注入登录证明、授权、传输或证据提供器。
      const spec = read(args[0]);
      if (command !== 'preflight' && spec.offlineOnly) throw Error('离线数据不能提交');
      if (
        !isValidEnvironment(spec.environment) ||
        !safeHost(spec.host) ||
        (spec.version !== undefined && !validVersion(spec.version)) ||
        !['normal', 'negative'].includes(spec.mode) ||
        (spec.resourceId !== undefined &&
          (typeof spec.resourceId !== 'string' || !spec.resourceId.trim())) ||
        (command === 'negative' && spec.mode !== 'negative') ||
        (command === 'live' && spec.mode !== 'normal')
      )
        throw Error();
      if (spec.device !== undefined && !['local', 'test-pc'].includes(spec.device)) throw Error();
      const options = {
        device: spec.device ?? 'test-pc',
        scenarioName: command === 'preflight' ? undefined : spec.scenarioName,
        host: spec.host,
        version: spec.version ?? '',
        pollMs: spec.pollMs,
        backend: resolveBackend(String(spec.environment ?? 'auto')),
        resourceId: spec.resourceId,
        browserIds: spec.browserIds,
        intent: command === 'preflight' ? 'preflight' : spec.mode,
        operationId: spec.operationId,
      };
      const params =
        spec.mode === 'negative' && spec.params === undefined
          ? negativeSample(profile)
          : spec.params;
      if (mode === 'plan') {
        if (spec.mode === 'negative' && !spec.version) {
          run.step('请求准备', {
            status: 'BLOCKED',
            reason: '负向请求的离线摘要需要指定版本',
          });
          return finish(run.result());
        }
        const plan = reserve(root, profile, options, params);
        Object.assign(run.identity, {
          host: spec.host,
          version: spec.version,
          operationId: plan.args.operationId,
          intent: spec.mode,
        });
        output = { action: 'task_create', sha256: plan.digest };
        run.step('请求准备', { status: 'PASS', reason: '仅保存操作号与请求摘要，未授权、未提交' });
        return finish(run.result());
      }
      const report = await runHosted(
        root,
        profile,
        options,
        params,
        timing(spec.timeoutMs, 120000),
        spec.wait !== true,
      );
      if (root) dest = folder(root, profile, report.batch);
      return finish(report);
    }
    if (root) dest = folder(root, profile, run.result().batch);
    if (mode === 'verify') {
      const [file, host, id, g] = args,
        generation = Number(g);
      const evidence = inspectEvidence(profile, read(file), host, id, generation);
      return finish({ ...evidence, batch: run.result().batch });
    } else if (!root || !dest) {
      run.step('环境检查', { status: 'BLOCKED', reason: '离线检查或微信备数需要可信测试仓' });
    } else {
      if (profile.workspaceData) {
        const prepared = profile.prepare(root);
        run.step('离线备数', prepared.check);
        if (prepared.check.status !== 'PASS') return finish(run.result());
        output = prepared.data;
      }
      const check = offlineCheck(profile, root, dest, args[0] ?? 'HEAD');
      if (check.version) run.identity.version = check.version;
      run.step('离线检查', check);
    }
  } catch (e) {
    const detail = e instanceof Error && e.message.trim() ? e.message.trim().slice(0, 200) : '';
    run.step('本地检查', {
      status: mode === 'verify' ? 'UNVERIFIED' : 'BLOCKED',
      reason: detail || '输入文件、报告目录或离线依赖不可用，保留已有结果',
    });
  }
  finish(run.result());
}
