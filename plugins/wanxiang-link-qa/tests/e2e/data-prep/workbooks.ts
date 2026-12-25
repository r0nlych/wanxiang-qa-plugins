// 业务工作簿/CSV 生成与回读校验：独占创建、文本列防前导零丢失、按实际模板表头校验。
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { sha256File, validateFile } from './files.ts';
import type { MissingReason } from './types.ts';

export type PythonInfo = { bin: string; args: string[]; version?: string };

let cachedPython: PythonInfo | null = null;
const pythonChecked = new Map<string, PythonInfo | null>();

function run(bin: string, args: string[], env: NodeJS.ProcessEnv | undefined, input: Buffer | string | undefined, timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const proc = execFile(bin, args, { env: { ...process.env, ...env }, windowsHide: true, timeout, encoding: 'utf8' }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : err ? 1 : 0;
      resolvePromise({ code, stdout: stdout || '', stderr: stderr || (err ? String(err.message || err) : '') });
    });
    proc.stdin?.on('error', () => {});
    if (input !== undefined) proc.stdin?.end(input);
    else proc.stdin?.end();
  });
}

export async function resolvePython(preferred?: string): Promise<{ ok: true; python: PythonInfo } | { ok: false; missing: MissingReason }> {
  if (cachedPython && !preferred) return { ok: true, python: cachedPython };
  const candidates: PythonInfo[] = [];
  const push = (bin: string, args: string[] = []) => {
    if (bin) candidates.push({ bin, args });
  };
  if (preferred) push(preferred);
  if (process.env.QA_LOCAL_PYTHON) push(process.env.QA_LOCAL_PYTHON);
  push('python');
  push('py', ['-3']);
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = c.bin + '|' + c.args.join(' ');
    if (seen.has(key)) continue;
    seen.add(key);
    if (pythonChecked.has(key)) {
      const hit = pythonChecked.get(key);
      if (hit) return { ok: true, python: hit };
      continue;
    }
    const r = await run(c.bin, [...c.args, '-X', 'utf8', '-c', 'import openpyxl; print(openpyxl.__version__)'], undefined, undefined, 8000);
    if (r.code === 0) {
      const info: PythonInfo = { bin: c.bin, args: c.args, version: r.stdout.trim() };
      pythonChecked.set(key, info);
      cachedPython = info;
      return { ok: true, python: info };
    }
    pythonChecked.set(key, null);
  }
  return {
    ok: false,
    missing: {
      code: 'PYTHON_OPENPYXL_UNAVAILABLE',
      message: '本机未找到安装 openpyxl 的 Python（可设 QA_LOCAL_PYTHON）；无法生成或回读 XLSX',
      required: true,
      blocking: true,
    },
  };
}

const TOOL_SCRIPT = resolve(import.meta.dirname, 'workbook_tool.py');

async function invokeTool(python: PythonInfo, mode: 'read' | 'write', payload: unknown): Promise<{ ok: boolean; data?: any; code?: string; message?: string }> {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const r = await run(python.bin, [...python.args, '-X', 'utf8', TOOL_SCRIPT, mode], { QA_WORKBOOK_INPUT_B64: encoded, PYTHONUTF8: '1' }, undefined, 30000);
  try {
    const parsed = JSON.parse((r.stdout || '').trim());
    if (!parsed.ok) return { ok: false, code: parsed.code, message: parsed.message };
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, code: 'WORKBOOK_TOOL_FAILED', message: (r.stderr || r.stdout || '工作簿工具无输出').trim().slice(0, 300) };
  }
}

export type WorkbookSheet = { name: string; rows: Array<Array<string | number | boolean | null>>; formulaCells?: number };

export async function readWorkbook(python: PythonInfo, filePath: string): Promise<{ ok: true; sheets: WorkbookSheet[] } | { ok: false; code: string; message: string }> {
  if (!existsSync(filePath)) return { ok: false, code: 'FILE_NOT_FOUND', message: '工作簿不存在: ' + filePath };
  const r = await invokeTool(python, 'read', { path: resolve(filePath) });
  if (!r.ok) return { ok: false, code: r.code || 'WORKBOOK_READ_FAILED', message: r.message || '' };
  return { ok: true, sheets: r.data.sheets };
}

function trimTrailing<T>(row: T[], empty: (v: T) => boolean): T[] {
  const out = [...row];
  while (out.length && empty(out[out.length - 1])) out.pop();
  return out;
}

/** 校验模板表头：普通模板要求完全一致；link-import 允许模板表头包含“链接”装饰符。 */
export function validateTemplateHeader(
  actual: Array<string | number | boolean | null>,
  expected: string[],
  opts: { templateId?: string } = {},
): { ok: boolean; header: string[]; message?: string } {
  const header = trimTrailing(actual.map((v) => (v === null || v === undefined ? '' : String(v))), (v) => v.trim() === '');
  const exp = trimTrailing(expected.map(String), (v) => v.trim() === '');
  const exact = header.length === exp.length && header.every((h, i) => h === exp[i]);
  if (exact) return { ok: true, header };
  if (opts.templateId === 'link-import' && header.length === 1 && header[0].includes('链接')) {
    return { ok: true, header };
  }
  return { ok: false, header, message: '模板表头不匹配: 期望 ' + JSON.stringify(exp) + '，实际 ' + JSON.stringify(header) };
}

export type WriteWorkbookOptions = {
  outPath: string;
  templatePath?: string;
  templateId?: string;
  expectedHeaders: string[];
  rows: Array<Array<string | number | null>>;
  textColumns?: string[];
  sheetName?: string;
};

export type WriteWorkbookResult = {
  ok: boolean;
  outPath?: string;
  rows?: number;
  columns?: string[];
  size?: number;
  sha256?: string;
  templateHeaderUsed?: string[];
  missing?: MissingReason;
};

export async function writeWorkbook(python: PythonInfo, opts: WriteWorkbookOptions): Promise<WriteWorkbookResult> {
  let headers = opts.expectedHeaders;
  let templatePath: string | undefined;
  if (opts.templatePath) {
    if (!existsSync(opts.templatePath)) {
      return { ok: false, missing: { code: 'TEMPLATE_NOT_FOUND', message: '业务模板不存在: ' + opts.templatePath, required: true, blocking: true } };
    }
    const read = await readWorkbook(python, opts.templatePath);
    if (!read.ok) {
      return { ok: false, missing: { code: 'TEMPLATE_INVALID', message: '模板无法读取: ' + read.message, required: true, blocking: true } };
    }
    if (read.sheets.length !== 1) {
      return { ok: false, missing: { code: 'TEMPLATE_INVALID', message: '业务模板应仅包含一张工作表，实际 ' + read.sheets.length + ' 张', required: true, blocking: true } };
    }
    const sheet = read.sheets[0];
    const headerRow = sheet.rows[0] || [];
    const check = validateTemplateHeader(headerRow, opts.expectedHeaders, { templateId: opts.templateId });
    if (!check.ok) {
      return { ok: false, missing: { code: 'TEMPLATE_HEADER_MISMATCH', message: check.message || '模板表头不匹配', required: true, blocking: true, detail: { actual: check.header, expected: opts.expectedHeaders, templateId: opts.templateId } } };
    }
    const extraRows = sheet.rows.slice(1).filter((r) => r.some((v) => v !== null && v !== '' && v !== undefined));
    if (extraRows.length) {
      return { ok: false, missing: { code: 'TEMPLATE_NOT_BLANK', message: '业务模板表头下存在非空数据行，不能作为空白模板', required: true, blocking: true } };
    }
    headers = check.header;
    templatePath = opts.templatePath;
  }
  const r = await invokeTool(python, 'write', {
    outPath: resolve(opts.outPath),
    templatePath,
    headers,
    rows: opts.rows,
    textColumns: opts.textColumns || [],
    sheetName: opts.sheetName,
  });
  if (!r.ok) {
    const code = r.code || 'WORKBOOK_WRITE_FAILED';
    return {
      ok: false,
      missing: {
        code,
        message: '生成工作簿失败(' + code + '): ' + (r.message || ''),
        required: true,
        blocking: true,
        detail: { outPath: opts.outPath, templateId: opts.templateId },
      },
    };
  }
  return { ok: true, outPath: r.data.outPath, rows: r.data.rows, columns: r.data.columns, size: r.data.size, sha256: r.data.sha256, templateHeaderUsed: headers };
}

// ============ CSV ============

export function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function formatCsv(headers: string[], rows: Array<Array<string | number | null>>): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  return lines.join('\n') + '\n';
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else if (ch === '\r') {
      // 忽略 CR，兼容 CRLF
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ''));
}

export type WriteCsvOptions = {
  outPath: string;
  headers: string[];
  rows: Array<Array<string | number | null>>;
};

export function writeCsv(opts: WriteCsvOptions): { ok: boolean; outPath?: string; rows?: number; columns?: string[]; size?: number; sha256?: string; missing?: MissingReason } {
  const text = formatCsv(opts.headers, opts.rows);
  const outPath = resolve(opts.outPath);
  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    const code = (err as { code?: string }).code === 'EEXIST' ? 'FILE_EXISTS' : 'CSV_WRITE_FAILED';
    return { ok: false, missing: { code, message: '生成 CSV 失败(' + code + ')', required: true, blocking: true } };
  }
  const back = readFileSync(outPath, 'utf8');
  const parsed = parseCsv(back);
  const expected = [[...opts.headers.map(String)], ...opts.rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v))))];
  const normalize = (rows: string[][]) => rows.map((r) => trimTrailing(r, (v) => v === ''));
  if (JSON.stringify(normalize(parsed)) !== JSON.stringify(normalize(expected))) {
    return { ok: false, missing: { code: 'CSV_READBACK_MISMATCH', message: 'CSV 回读内容与写入不一致', required: true, blocking: true } };
  }
  const v = validateFile(outPath);
  return { ok: v.ok, outPath, rows: opts.rows.length, columns: opts.headers, size: v.size, sha256: v.sha256, missing: v.ok ? undefined : { code: v.issues[0].code, message: v.issues[0].message, required: true, blocking: true } };
}
