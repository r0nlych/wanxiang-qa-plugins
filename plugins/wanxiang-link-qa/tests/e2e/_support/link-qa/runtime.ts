// 版本只来自目标机的授权清单或已保存的历史回执。测试基线只描述判据。
import type { Profile } from './report.ts';

// 传输层只区分技能版本字符串和数字任务版本。离线证据另行排除占位值。
export const validVersion = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
export const evidenceVersion = (v: unknown): v is string =>
  validVersion(v) && !/^(?:\d+|unknown|undefined|null|latest)$/i.test(v.trim());
export class SchemaError extends Error {}
export function timing(value: number | undefined, fallback: number) {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    throw new SchemaError('等待时间或轮询间隔不合法');
  return n;
}
export function schema(profile: Profile, m: any, pin?: string) {
  if (m?.skillId !== profile.skillId || !validVersion(m.version))
    throw new SchemaError('目标机技能身份或实际版本不可确认');
  if (pin !== undefined && pin !== m.version) throw new SchemaError('指定版本与目标机版本不一致');
  const form = m.form_schema ?? m.input_schema;

  const outputs =
    Array.isArray(m.output_schema) && m.output_schema.length ? m.output_schema : m.tables;

  const tables = [
    ...new Set<string>(
      (Array.isArray(outputs) ? outputs : [])
        .filter((t: any) => t?.type !== 'DOC')
        .map((t: any) => (typeof t === 'string' ? t : (t?.key ?? t?.table)))
        .filter((k: any) => typeof k === 'string' && /^[a-zA-Z0-9_.-]+$/.test(k)),
    ),
  ];
  // 结果声明决定实际读取范围；业务判据缺少必要数据时在复核阶段标记未验证。
  return { version: m.version as string, tables, form: Array.isArray(form) ? form : [] };
}

// 只翻译结构化错误，不推断平台登录或任务完成。
// 只有已知前置拒绝才可从 request_failed 归为未受理。断线或已带任务号仍按未知处理。
const refusalCodes = new Set([
  'PROFILE_REQUIRED',
  'VERSION_MISMATCH',
  'NOT_PURCHASED',
  'LOGIN_REQUIRED',
  'SKILL_NOT_READY',
  'ACCOUNT_CHANGED',
  'OPERATION_USED',
]);
export const explicitRefusal = (code: string) => refusalCodes.has(code);
export function explain(code: string) {
  const messages: Record<string, string> = {
    PROFILE_REQUIRED: '需要已登录的浏览器档案，未确认平台登录',
    VERSION_MISMATCH: '客户端报告技能版本或身份不匹配',
    MAIN_UNAVAILABLE: '客户端主窗口不可用',
    CLIENT_NETWORK_ERROR: '客户端读取业务服务失败',
    NOT_PURCHASED: '当前账号未领取技能',
    OPERATION_USED: '操作号已被使用，禁止重发',
    LOGIN_REQUIRED: '客户端要求登录',
    SKILL_NOT_READY: '技能未就绪',
    ACCOUNT_CHANGED: '账号上下文已变化',
    FORBIDDEN: '当前会话无此操作权限',
  };
  return Object.hasOwn(messages, code) ? messages[code] : '未取得有效客户端回执';
}
