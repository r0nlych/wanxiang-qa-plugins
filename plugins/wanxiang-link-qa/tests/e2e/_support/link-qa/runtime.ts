// 版本只来自目标机的授权清单或已保存的历史回执。测试基线只描述判据。
import type { Profile } from './report.ts';

// 传输层只区分技能版本字符串和数字任务版本。离线证据另行排除占位值。
export const validVersion = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
export const evidenceVersion = (v: unknown): v is string =>
  validVersion(v) && !/^(?:\d+|unknown|undefined|null|latest)$/i.test(v.trim());
export class SchemaError extends Error {}
// 预检不解析本地 Excel。以下只提醒 Agent 复核，不改请求、MCP 回执或业务结论。
export function preflightNote(skillId: string, params: unknown, ignored: string[]) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return;
  const p = params as Record<string, unknown>;
  const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  if (skillId === 'com.wanfan.wechat-friend-check' && ignored.includes('text') &&
      (p.action ?? 'remark') === 'remark' && filled(p.text))
    return 'text 虽被预检标记为忽略，客户端仍可能保存统一备注。核对备注名列和任务实际参数。';
  if (skillId === 'com.wanfan.wechat-msg-sender' && ignored.includes('custom_messages') &&
      ![true, 'true'].includes(p.single_mode as boolean | string) &&
      Array.isArray(p.custom_messages) && p.custom_messages.some(row =>
        filled(row) || filled(row?.text) || filled(row?.file)))
    return 'custom_messages 虽被预检标记为忽略，客户端仍可能保留兜底消息。核对表格消息列和任务实际参数。';
  if (skillId === 'com.wanfan.wx-invite-to-group' && filled(p.rosterFile) === (p.plan != null))
    return '名单 rosterFile 与邀请计划 plan 需二选一。即使表单未拒绝，也先核实实际选择范围。';
}
export function timing(value: number | undefined, fallback: number) {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    throw new SchemaError('等待时间或轮询间隔不合法');
  return n;
}
export function schema(profile: Pick<Profile, 'skillId'>, m: any, pin?: string) {
  if (m?.skillId !== profile.skillId || !validVersion(m.version))
    throw new SchemaError('目标机技能身份或实际版本不可确认');
  if (pin !== undefined && pin !== m.version) throw new SchemaError('指定版本与目标机版本不一致');
  const form = m.form_schema ?? m.input_schema;

  const outputs =
    Array.isArray(m.output_schema) && m.output_schema.length ? m.output_schema : m.tables;

  const tables = [
    ...new Set<string>(
      (Array.isArray(outputs) ? outputs : [])
        .filter((t: any) => String(t?.type).toUpperCase() !== 'DOC')
        .map((t: any) => (typeof t === 'string' ? t : (t?.kind ?? t?.key ?? t?.table)))
        .filter((k: any) => typeof k === 'string' && /^[a-zA-Z0-9_.-]+$/.test(k)),
    ),
  ];
  // tables 沿用取证所需的表名列表，另保留原始列、文档和执行声明供调用方读取。
  return {
    skillId: profile.skillId, version: m.version as string,
    name: m.name, platform: m.platform, category: m.category, tags: m.tags, description: m.description,
    form: Array.isArray(form) ? form : [], form_schema: m.form_schema, input_schema: m.input_schema,
    tables, tableDefinitions: m.tables, output_schema: m.output_schema, documents: m.documents,
    execution: m.execution, supportsPause: m.supportsPause, requiresExecutor: m.requiresExecutor,
    requiresConfiguration: m.requiresConfiguration, requiresConfirmation: m.requiresConfirmation,
  };
}

// 只翻译结构化错误，不推断平台登录或任务完成。
// 只有已知前置拒绝才可从 request_failed 归为未受理。断线或已带任务号仍按未知处理。
const refusalCodes = new Set([
  'PROFILE_REQUIRED',
  'PROFILE_NOT_FOUND',
  'STATE_CONFLICT',
  'CLIENT_REJECTED',
  'VERSION_MISMATCH',
  'NOT_PURCHASED',
  'LOGIN_REQUIRED',
  'SKILL_NOT_READY',
  'ACCOUNT_CHANGED',
  'OPERATION_USED',
  'INSUFFICIENT_CREDITS',
]);
export const explicitRefusal = (code: string) => refusalCodes.has(code);
export function explain(code: string) {
  const messages: Record<string, string> = {
    PROFILE_REQUIRED: '需要已登录的浏览器档案，未确认平台登录',
    PROFILE_NOT_FOUND: '指定的浏览器档案在当前客户端中不存在',
    STATE_CONFLICT: '任务状态已变化，请刷新后重试',
    CLIENT_REJECTED: '客户端拒绝了本次请求',
    VERSION_MISMATCH: '客户端报告技能版本或身份不匹配',
    MAIN_UNAVAILABLE: '客户端主窗口不可用',
    CLIENT_NETWORK_ERROR: '客户端读取业务服务失败',
    NOT_PURCHASED: '当前账号未领取技能',
    OPERATION_USED: '操作号已被使用，禁止重发',
    LOGIN_REQUIRED: '客户端要求登录',
    SKILL_NOT_READY: '技能未就绪',
    ACCOUNT_CHANGED: '账号上下文已变化',
    FORBIDDEN: '当前会话无此操作权限',
    INSUFFICIENT_CREDITS: '当前账号可用积分不足',
    INVALID_ARGUMENTS: '提交参数未通过客户端校验',
  };
  return Object.hasOwn(messages, code) ? messages[code] : '未取得有效客户端回执';
}
