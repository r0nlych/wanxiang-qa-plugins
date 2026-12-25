// 文件与路径安全、有效性校验：区分共享测试素材（只读）与运行时私有数据（唯一可写）。
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';

export type FileIssue = { code: string; message: string };

export function sha256Buffer(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(sep + '..'));
}

/** 禁止路径穿越、绝对路径、以及经符号链接逃逸到 root 之外。 */
export function safeResolveInside(root: string, relPath: string): { ok: true; path: string } | { ok: false; issue: FileIssue } {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    return { ok: false, issue: { code: 'INVALID_PATH', message: '路径为空' } };
  }
  if (isAbsolute(relPath)) {
    return { ok: false, issue: { code: 'ABSOLUTE_PATH_FORBIDDEN', message: '共享素材必须使用相对路径: ' + relPath } };
  }
  const norm = relPath.replace(/\\/g, '/');
  if (norm.split('/').some((p) => p === '..')) {
    return { ok: false, issue: { code: 'PATH_TRAVERSAL', message: '路径包含上级目录跳转: ' + relPath } };
  }
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, ...norm.split('/'));
  if (!isInside(rootAbs, target)) {
    return { ok: false, issue: { code: 'PATH_ESCAPE', message: '路径解析到根目录之外: ' + relPath } };
  }
  if (existsSync(target)) {
    try {
      const realRoot = existsSync(rootAbs) ? realpathSync(rootAbs) : rootAbs;
      const realTarget = realpathSync(target);
      if (!isInside(realRoot, realTarget)) {
        return { ok: false, issue: { code: 'SYMLINK_ESCAPE', message: '符号链接指向根目录之外: ' + relPath } };
      }
    } catch {
      return { ok: false, issue: { code: 'PATH_UNREADABLE', message: '无法解析路径: ' + relPath } };
    }
  }
  return { ok: true, path: target };
}

/** 生成文件只能写入运行时私有目录；共享素材目录永远只读。 */
export function assertPrivateOutput(privateRoot: string, target: string): string {
  const rootAbs = resolve(privateRoot);
  const targetAbs = resolve(target);
  if (!isInside(rootAbs, targetAbs) || targetAbs === rootAbs) {
    throw new Error('PRIVATE_OUTPUT_REQUIRED: 生成文件必须位于运行时私有目录');
  }
  if (existsSync(rootAbs)) {
    const realRoot = realpathSync(rootAbs);
    // 找到最近的已存在祖先，核对真实路径不逃逸。
    let probe = targetAbs;
    while (!existsSync(probe) && probe !== resolve(probe, '..')) probe = resolve(probe, '..');
    if (existsSync(probe)) {
      const realProbe = realpathSync(probe);
      if (!isInside(realRoot, realProbe)) {
        throw new Error('PRIVATE_OUTPUT_REQUIRED: 输出目录经由链接逃逸私有根');
      }
    }
  }
  return targetAbs;
}

export function assertNotSharedPath(sharedRoots: string[], target: string): void {
  for (const root of sharedRoots) {
    if (!root) continue;
    if (isInside(root, target)) {
      throw new Error('SHARED_ASSET_READONLY: 禁止写入共享测试素材目录');
    }
  }
}

export type MagicKind = 'png' | 'jpeg' | 'gif' | 'webp' | 'mp4' | 'zip' | 'pdf' | 'text' | 'empty' | 'unknown';

export function detectMagic(filePath: string): MagicKind {
  const buf = readFileSync(filePath);
  if (buf.length === 0) return 'empty';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07)) return 'zip';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') return 'pdf';
  // 文本：前 4KB 无 NUL 字节且可按 UTF-8 解码。
  const head = buf.subarray(0, Math.min(buf.length, 8192));
  if (!head.includes(0)) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(head);
    const bad = (decoded.match(/\uFFFD/g) || []).length;
    if (bad === 0 || (buf.length > head.length && bad === 1 && decoded.endsWith('\uFFFD'))) return 'text';
  }
  return 'unknown';
}

const EXT_FORMAT: Record<string, string[]> = {
  '.xlsx': ['zip'],
  '.png': ['png'],
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.gif': ['gif'],
  '.webp': ['webp'],
  '.mp4': ['mp4'],
  '.mov': ['mp4'],
  '.pdf': ['pdf'],
  '.csv': ['text'],
  '.txt': ['text'],
  '.md': ['text'],
  '.json': ['text'],
  '.adoc': ['text'],
  '.html': ['text'],
};

export type FileValidation = {
  ok: boolean;
  exists: boolean;
  size: number;
  sha256?: string;
  format: string;
  magic?: MagicKind;
  issues: FileIssue[];
};

/** 校验单个素材/生成文件：存在、非空、扩展名与内容魔数、可选摘要与最小体积。 */
export function validateFile(
  filePath: string,
  opts: { expectedSha256?: string; minBytes?: number; kind?: 'image' | 'video' | 'xlsx' | 'text' | 'file' } = {},
): FileValidation {
  const ext = extname(filePath).toLowerCase();
  const format = ext.replace(/^\./, '') || 'unknown';
  const issues: FileIssue[] = [];
  if (!existsSync(filePath)) {
    return { ok: false, exists: false, size: 0, format, issues: [{ code: 'FILE_NOT_FOUND', message: '文件不存在: ' + basename(filePath) }] };
  }
  let st;
  try {
    st = lstatSync(filePath);
  } catch {
    return { ok: false, exists: false, size: 0, format, issues: [{ code: 'FILE_UNREADABLE', message: '无法读取文件: ' + basename(filePath) }] };
  }
  if (st.isSymbolicLink()) issues.push({ code: 'SYMLINK_NOT_ALLOWED', message: '素材不能是符号链接: ' + basename(filePath) });
  if (!st.isFile()) issues.push({ code: 'NOT_A_FILE', message: '目标不是普通文件: ' + basename(filePath) });
  const size = st.isFile() ? st.size : 0;
  const minBytes = opts.minBytes ?? 1;
  if (st.isFile() && size < minBytes) issues.push({ code: 'FILE_EMPTY', message: '文件为空或小于最小体积: ' + basename(filePath) });
  let magic: MagicKind | undefined;
  let sha256: string | undefined;
  if (st.isFile() && size > 0) {
    try {
      magic = detectMagic(filePath);
      sha256 = sha256File(filePath);
    } catch {
      issues.push({ code: 'FILE_UNREADABLE', message: '读取文件内容失败: ' + basename(filePath) });
    }
    const allowed = EXT_FORMAT[ext];
    if (!allowed) {
      issues.push({ code: 'UNSUPPORTED_EXTENSION', message: '不支持的扩展名: ' + format });
    } else if (magic && magic !== 'empty' && !allowed.includes(magic)) {
      issues.push({ code: 'FORMAT_MISMATCH', message: '扩展名 ' + format + ' 与内容类型 ' + magic + ' 不一致' });
    }
    if (opts.kind === 'image' && magic && !['png', 'jpeg', 'gif', 'webp'].includes(magic)) {
      issues.push({ code: 'INVALID_IMAGE_FORMAT', message: '不是有效图片: ' + basename(filePath) });
    }
    if (opts.kind === 'video' && magic !== 'mp4') {
      issues.push({ code: 'INVALID_VIDEO_FORMAT', message: '不是有效 MP4 视频容器: ' + basename(filePath) });
    }
    if (opts.kind === 'xlsx' && magic !== 'zip') {
      issues.push({ code: 'INVALID_XLSX_FORMAT', message: '不是有效 xlsx（ZIP）容器: ' + basename(filePath) });
    }

    if (opts.expectedSha256 && sha256 && sha256.toLowerCase() !== opts.expectedSha256.toLowerCase()) {
      issues.push({ code: 'CHECKSUM_MISMATCH', message: '文件摘要与清单不一致: ' + basename(filePath) });
    }
  }
  return { ok: issues.length === 0, exists: true, size, sha256, format, magic, issues };
}

export function safeBasename(name: string): string {
  const base = basename(String(name || '').replace(/\\/g, '/'));
  const cleaned = base.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^\.+/, '');
  return cleaned || 'file';
}

/** 判断文本是否包含明显真实账号标识，用于阻止写入共享素材/公开报告。 */
export function containsPrivateIdentifier(text: string): boolean {
  if (/\bwxid_[a-zA-Z0-9_-]{6,}\b/.test(text)) return true;
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(text)) return true;
  return false;
}