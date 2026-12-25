// 只跟踪本轮回执中的任务，控制失败也不重新创建。
import type { ExecutionScheduleContract as Schedule } from '../../scenarios/types.ts';
import { setTimeout as delay } from 'node:timers/promises';
export type Observation = {
  status: string;
  taskUid: string;
  skillId: string;
  generation?: number;
  waitReason?: string;
  watchPhase?: string;
};
export type TaskDriver = {
  read: (id: string, signal: AbortSignal) => Promise<Observation>;
  control: (
    id: string,
    command: 'stop' | 'pause' | 'resume',
    signal: AbortSignal,
  ) => Promise<boolean>;
};
export async function observeTask(
  spec: Schedule,
  uid: string,
  driver: TaskDriver,
  timeoutMs: number,
  pollMs = 2000,
) {
  const history: string[] = [];
  let generation: number | undefined,
    terminal = '',
    reason = '',
    stopRequested = false,
    pauseRequested = false,
    resumed = false;
  const deadline = Date.now() + timeoutMs;
  const states = new Set([
    'completed',
    'failed',
    'stopped',
    'cancelled',
    'rejected',
    'needs_review',
  ]);
  // 视频号按宿主冷却次数确认完成轮次，不能按首次 running 提前收尾。
  const rounds = spec.slug==='sph-monitor' && spec.execution.mode==='bounded-multi-round'
    ? spec.execution.trigger.maxRounds : undefined;
  let working=false, completedRounds=0;
  const persistent = ['continuous-watch', 'continuous-monitor'].includes(
    spec.execution.mode,
  );
  const manual = ['explicit-stop-task', 'pause-then-stop'].includes(
    spec.cleanup.stopAction,
  );
  let stoppingUntil = 0;
  async function command(action: 'stop' | 'pause' | 'resume') {
    if (!(await driver.control(uid, action, AbortSignal.timeout(5000))))
      throw Error('控制回执不明');
  }
  try {
    for (;;) {
      const d = await driver.read(uid, AbortSignal.timeout(5000));
      if (
        d.taskUid !== uid ||
        d.skillId !== spec.skillId ||
        (generation !== undefined && d.generation !== generation)
      ) {
        reason = '任务身份或代次不匹配';
        break;
      }
      generation = d.generation;
      const label =
        d.waitReason === 'cooldown'
          ? 'queued(waitReason=cooldown)'
          : d.status === 'running' && d.watchPhase
            ? 'running(watchPhase=' + d.watchPhase + ')'
            : d.status;
      if (label==='running') working=true;
      if (working && label==='queued(waitReason=cooldown)') {
        completedRounds++;
        working=false;
      }
      if (history.at(-1) !== label) history.push(label);
      if (states.has(d.status)) {
        terminal = d.status;
        break;
      }
      if (d.waitReason === 'needs_review') {
        reason = '等待人工复核';
        break;
      }
      if (
        ![
          'queued',
          'running',
          'paused',
          'syncing',
          'waiting',
          'suspended',
        ].includes(d.status)
      ) {
        reason = '未知任务状态';
        break;
      }
      if (stopRequested) {
        if (Date.now() >= stoppingUntil) {
          reason = '停止未确认';
          break;
        }
      } else if (rounds && manual && completedRounds>=rounds) {
        stopRequested=true;
        await command('stop');
        stoppingUntil=Date.now()+10000;
      } else if (Date.now() >= deadline) {
        reason = '观察超时';
        if (!manual) break;
        stopRequested = true;
        await command('stop');
        stoppingUntil = Date.now() + 10000;
      } else if (
        spec.execution.mode === 'pause-resume' &&
        !pauseRequested &&
        d.status === 'running'
      ) {
        pauseRequested = true;
        await command('pause');
      } else if (pauseRequested && !resumed && d.status === 'paused') {
        resumed = true;
        await command('resume');
      } else if (
        persistent &&
        manual &&
        history.length > 1 &&
        spec.expectedTaskStatus.intermediateStates.every((s) =>
          history.includes(s),
        )
      ) {
        stopRequested = true;
        await command('stop');
        stoppingUntil = Date.now() + 10000;
      }
      await delay(
        Math.max(
          1,
          Math.min(
            pollMs,
            (stopRequested ? stoppingUntil : deadline) - Date.now(),
          ),
        ),
      );
    }
  } catch {
    reason = '查询或控制回执不明，未重发';
  }
  return { history, terminal, reason, stopRequested, resumed, generation, completedRounds };
}
