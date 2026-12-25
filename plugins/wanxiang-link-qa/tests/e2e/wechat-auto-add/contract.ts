import { validVersion } from '../_support/link-qa/runtime.ts';
// 仅核对市场技能的 V2 清单和脱敏报告。填写的微信名称不能证明实际唤醒的是该账号。
import type { Check } from '../_support/link-qa/report.ts';
export const skillId = 'com.wanfan.wxauto-add';
export const version = '4.6.3';
export const versions = ['4.6.1', version];
export const fields = [
  'sourceFile',
  'wechat',
  'remark',
  'targets',
  'hello',
  'wakeupHotkey',
  'mode',
  'intervalSec',
  'idleGate',
];
export function inspectManifest(m: any): Check {
  if (
    m?.id !== skillId ||
    !validVersion(m?.version) ||
    m?.execution?.protocolVersion !== 2 ||
    m.execution.driver !== 'desktop'
  )
    return { status: 'BLOCKED', reason: '微信市场技能来源、版本或执行协议未匹配' };
  const flatten = (rows: any[]): any[] =>
    rows.flatMap((row) => [...(row.key ? [row] : []), ...flatten(row.children ?? [])]);
  const inputs = flatten(m.input_schema ?? []),
    get = (key: string) => inputs.find((f) => f.key === key);
  const ok =
    !inputs.some((f) => f.required && !fields.includes(f.key)) &&
    fields.every(get) &&
    get('sourceFile').extensions?.includes('xlsx') &&
    get('wakeupHotkey').required === true &&
    get('wakeupHotkey').maxItems === 1 &&
    get('hello').required === true &&
    get('hello').maxLength === 100 &&
    get('mode').defaultValue === 'friend' &&
    get('intervalSec').min === 30 &&
    get('intervalSec').max === 1800 &&
    get('idleGate').min === 0 &&
    get('idleGate').max === 60 &&
    m.requiresConfirmation === true &&
    ['application', 'summary', 'results'].every((k) =>
      m.output_schema?.some((t: any) => t.key === k),
    );
  return ok
    ? { status: 'PASS', reason: '微信 V2 输入、确认要求与结果表声明一致，仅核对清单' }
    : { status: 'FAIL', reason: '微信 V2 清单与已核对的约束不一致' };
}
