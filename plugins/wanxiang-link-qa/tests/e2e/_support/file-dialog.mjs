// Windows 原生对话框：串行选文件，或选一个目录。
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const DEFAULT_PROCESS_NAME = "worker3-app";
const DEFAULT_DIALOG_TITLE = "选择图片或视频";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 3_000;
const exec = promisify(execFile);
const encodePayload = (payload) => Buffer.from(JSON.stringify(payload), "utf8").toString("base64");

/**
 * 校验并规范化待填入的文件路径列表。
 * 铁律：只接受单张完整绝对路径，拒绝带引号的多选拼接串与缺失文件。
 */
export function validateFilePaths(files, { checkExists = true, existsFn = existsSync } = {}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("INVALID_ARGUMENT: files 必须是非空数组");
  }
  const normalized = [];
  for (let i = 0; i < files.length; i += 1) {
    const raw = files[i];
    if (typeof raw !== "string" || !raw.trim()) {
      throw new Error(`INVALID_ARGUMENT: 第 ${i + 1} 个文件路径为空`);
    }
    const value = raw.trim();
    if (value.includes('"') || value.includes("\r") || value.includes("\n")) {
      throw new Error(`INVALID_ARGUMENT: 第 ${i + 1} 个路径包含非法字符或引号多选串: ${value}`);
    }
    if (!path.win32.isAbsolute(value) && !path.isAbsolute(value)) {
      throw new Error(`INVALID_ARGUMENT: 第 ${i + 1} 个路径必须是绝对路径: ${value}`);
    }
    if (checkExists && !existsFn(value)) {
      throw new Error(`FILE_NOT_FOUND: 第 ${i + 1} 个文件不存在: ${value}`);
    }
    normalized.push(value);
  }
  return normalized;
}

function validateFolder(files, remote) {
  if (!Array.isArray(files) || files.length !== 1) {
    throw new Error("INVALID_ARGUMENT: folder 模式只接受一个目录");
  }
  const [dir] = validateFilePaths(files, { checkExists: false });
  if (/[\0<>|*?]/.test(dir) || ((remote || process.platform === "win32") && path.win32.parse(dir).root.length < 3)) {
    throw new Error("INVALID_ARGUMENT: 请提供一个完整的目录绝对路径");
  }
  if (!remote && !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`DIRECTORY_NOT_FOUND: 目录不存在或路径不是目录: ${dir}`);
  }
  return [dir];
}

// SSH 所在的 Session 0 只负责调度。同一份脚本带 -Desktop 参数时在交互用户桌面执行。
const REMOTE_LAUNCHER = String.raw`
$resultPath = [IO.Path]::ChangeExtension($PSCommandPath, '.json')
if (-not $Desktop) {
  $taskName = [IO.Path]::GetFileNameWithoutExtension($PSCommandPath)
  $registered = $false
  try {
    $user = $payload.user
    if (-not $user) {
      foreach ($line in (query.exe session)) {
        if ($line -match '^\s*>?\s*console\s+(.+?)\s+\d+\s+') {
          $user = $Matches[1].Trim()
          break
        }
      }
      if (-not $user) { throw '找不到已登录的 console 用户，请用 --user 指定交互用户' }
    }
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Desktop' -f $PSCommandPath
    $action = New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument $arguments
    $limit = [TimeSpan]::FromMilliseconds($payload.taskTimeoutMs)
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit $limit -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -Principal $principal -Action $action -Settings $settings | Out-Null
    $registered = $true
    Start-ScheduledTask -TaskName $taskName
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $resultPath)) {
      if ($timer.Elapsed -ge $limit) { throw '等待交互桌面执行结果超时' }
      Start-Sleep -Milliseconds 150
    }
    $json = [IO.File]::ReadAllText($resultPath)
  } catch {
    $json = @{ ok = $false; code = 'REMOTE_TASK_ERROR'; message = $_.Exception.Message } | ConvertTo-Json -Compress
  } finally {
    if ($registered) {
      if (-not (Test-Path -LiteralPath $resultPath)) {
        Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
      }
      Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $PSCommandPath, $resultPath, "$resultPath.tmp" -Force -ErrorAction SilentlyContinue
  }
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  Write-Output $json
  return
}
`;

// 计划任务不继承 SSH 的环境变量，远端脚本随附同样的 Base64 JSON 数据。
export function buildPowerShellScript(remotePayload) {
  const source = remotePayload ? `'${encodePayload(remotePayload)}'` : "$env:WX_FILE_DIALOG_PAYLOAD";
  return String.raw`${remotePayload ? "param([switch]$Desktop)" : ""}
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${source})) | ConvertFrom-Json
${remotePayload ? REMOTE_LAUNCHER : "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)"}

function Invoke-FileDialog {
$folder = $payload.mode -eq 'folder'
if ($payload.validateRemote) {
  $kind = if ($folder) { 'Container' } else { 'Leaf' }
  foreach ($file in $payload.files) {
    if (-not (Test-Path -LiteralPath $file -PathType $kind)) {
      $code = if ($folder) { 'DIRECTORY_NOT_FOUND' } else { 'FILE_NOT_FOUND' }
      return @{ ok = $false; code = $code; message = "测试机路径不存在或类型不符: $file"; items = @() }
    }
  }
}
if ($payload.pid -and [uint32]$payload.pid -gt 0) {
  $wpid = [uint32]$payload.pid
} else {
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  $proc = Get-Process -Name $payload.processName -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $session } | Sort-Object StartTime -Descending | Select-Object -First 1
  if (-not $proc) {
    return @{ ok = $false; code = 'PROCESS_NOT_FOUND'; message = "未找到进程: $($payload.processName)"; items = @() }
  }
  $wpid = [uint32]$proc.Id
}

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

public class GenericFileDialogRelay {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  const uint WM_SETTEXT = 0x000C;
  const uint BM_CLICK = 0x00F5;
  const uint WM_COMMAND = 0x0111;
  const int IDOK = 1;

  public static string Title(IntPtr h) {
    var text = new StringBuilder(512);
    GetWindowText(h, text, text.Capacity);
    return text.ToString();
  }

  public static IntPtr FindDialog(uint wpid, string title, bool folder, int timeoutMs) {
    var timer = System.Diagnostics.Stopwatch.StartNew();
    while (timer.ElapsedMilliseconds < timeoutMs) {
      IntPtr found = IntPtr.Zero;
      EnumWindows((h, l) => {
        uint p;
        GetWindowThreadProcessId(h, out p);
        if (p == wpid && IsWindowVisible(h)) {
          var cls = new StringBuilder(64);
          GetClassName(h, cls, 64);
          if (cls.ToString() == "#32770") {
            var actual = Title(h);
            if (string.IsNullOrEmpty(title) || actual == title || (folder && actual.Contains(title))) {
              found = h;
              return false;
            }
          }
        }
        return true;
      }, IntPtr.Zero);
      if (found != IntPtr.Zero) return found;
      Thread.Sleep(50);
    }
    return IntPtr.Zero;
  }

  static IntPtr FindChild(IntPtr dlg, string clsName, int id, bool visibleOnly = false) {
    IntPtr res = IntPtr.Zero;
    EnumChildWindows(dlg, (h, l) => {
      var cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      if (cls.ToString() == clsName && (id < 0 || GetDlgCtrlID(h) == id) && (!visibleOnly || IsWindowVisible(h))) {
        res = h;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return res;
  }

  public static bool Visible(IntPtr dlg) {
    return IsWindow(dlg) && IsWindowVisible(dlg);
  }

  static bool ConfirmFolder(IntPtr dlg) {
    IntPtr btn = FindChild(dlg, "Button", IDOK, true);
    return btn != IntPtr.Zero
      ? PostMessage(btn, BM_CLICK, IntPtr.Zero, IntPtr.Zero)
      : PostMessage(dlg, WM_COMMAND, (IntPtr)IDOK, IntPtr.Zero);
  }

  public static string FillOne(IntPtr dlg, string fullPath, bool folder, int closeTimeoutMs) {
    IntPtr edit = folder ? FindChild(dlg, "Edit", 1152, true) : IntPtr.Zero;
    if (edit == IntPtr.Zero) edit = FindChild(dlg, "Edit", 1148, folder);
    if (folder && edit == IntPtr.Zero) edit = FindChild(dlg, "Edit", -1, true);
    IntPtr btn = folder ? IntPtr.Zero : FindChild(dlg, "Button", IDOK);
    if (edit == IntPtr.Zero || (!folder && btn == IntPtr.Zero)) return "CONTROL_NOT_FOUND";
    IntPtr written = SendMessage(edit, WM_SETTEXT, IntPtr.Zero, fullPath);
    if (folder && written == IntPtr.Zero) return "SET_TEXT_FAILED";
    Thread.Sleep(40);
    if (folder) {
      if (!ConfirmFolder(dlg)) return "CONFIRM_FAILED";
      // 首次确认可能只导航到目录。只对仍可见的原窗口补点一次。
      Thread.Sleep(600);
      if (Visible(dlg) && !ConfirmFolder(dlg)) return "CONFIRM_FAILED";
    } else {
      SendMessage(btn, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
    }
    var timer = System.Diagnostics.Stopwatch.StartNew();
    while (timer.ElapsedMilliseconds < closeTimeoutMs) {
      if (!Visible(dlg)) return "OK";
      Thread.Sleep(40);
    }
    return "CLOSE_TIMEOUT";
  }
}
"@

if ($folder) {
  $dir = [string]$payload.files[0]
  $dlg = [GenericFileDialogRelay]::FindDialog($wpid, [string]$payload.title, $true, [int]$payload.timeoutMs)
  if ($dlg -eq [IntPtr]::Zero) {
    return @{ ok = $false; code = 'WAIT_DIALOG_TIMEOUT' }
  }
  $title = [GenericFileDialogRelay]::Title($dlg)
  $code = [GenericFileDialogRelay]::FillOne($dlg, $dir, $true, [int]$payload.closeTimeoutMs)
  return @{
    ok = $code -eq 'OK'
    code = $code
    title = $title
    path = $dir
    stillVisible = [GenericFileDialogRelay]::Visible($dlg)
  }
}

$items = @()
$allOk = $true
$idx = 0
foreach ($file in $payload.files) {
  $idx++
  $dlg = [GenericFileDialogRelay]::FindDialog($wpid, [string]$payload.title, $false, [int]$payload.timeoutMs)
  if ($dlg -eq [IntPtr]::Zero) {
    $items += @{ index = $idx; path = $file; status = 'timeout'; detail = 'WAIT_DIALOG_TIMEOUT' }
    $allOk = $false
    break
  }
  $res = [GenericFileDialogRelay]::FillOne($dlg, [string]$file, $false, [int]$payload.closeTimeoutMs)
  if ($res -eq 'OK') {
    $items += @{ index = $idx; path = $file; status = 'ok' }
  } else {
    $items += @{ index = $idx; path = $file; status = 'failed'; detail = $res }
    $allOk = $false
    break
  }
}

$code = if ($allOk) { 'OK' } else { 'INCOMPLETE' }
@{
  ok = $allOk
  code = $code
  pid = $wpid
  title = [string]$payload.title
  total = $payload.files.Count
  succeeded = @($items | Where-Object { $_.status -eq 'ok' }).Count
  items = $items
}
}

try {
  $result = Invoke-FileDialog
} catch {
  $result = @{ ok = $false; code = 'SCRIPT_ERROR'; message = $_.Exception.Message }
}
${remotePayload ? "$result.sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId" : ""}
$json = $result | ConvertTo-Json -Depth 5 -Compress
${remotePayload ? String.raw`
[IO.File]::WriteAllText("$resultPath.tmp", $json, [Text.UTF8Encoding]::new($false))
[IO.File]::Move("$resultPath.tmp", $resultPath)
` : "Write-Output $json"}
`;
}

const PS_FLAGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
const encodedCommand = (script) => ["-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];

async function runRemote(payload, execute) {
  const name = `file-dialog-${randomUUID()}`;
  const local = path.join(tmpdir(), `${name}.ps1`);
  const remote = `D:/LinkQA/tmp/${name}.ps1`;
  const ssh = (args, timeout = 20_000) => execute(
    "ssh", ["-T", "-oBatchMode=yes", "-oConnectTimeout=10", "test-pc", "powershell.exe", ...PS_FLAGS, ...args],
    { windowsHide: true, timeout },
  );

  // 每个文件分别等待弹窗和关闭，另给计划任务启动、编译和目录二次确认留出时间。
  const taskTimeoutMs = 15_000 + payload.files.length * (payload.timeoutMs + payload.closeTimeoutMs + 1_000);
  const script = buildPowerShellScript({ ...payload, taskTimeoutMs });
  await writeFile(local, "\uFEFF" + script, { flag: "wx" }); // Windows PowerShell 5.1 按 BOM 识别 UTF-8
  try {
    await ssh(encodedCommand("[IO.Directory]::CreateDirectory('D:/LinkQA/tmp') | Out-Null"));
    try {
      await execute("scp", ["-B", "-q", "-oConnectTimeout=10", local, `test-pc:${remote}`], {
        windowsHide: true, timeout: 30_000,
      });
      return await ssh(["-File", remote], taskTimeoutMs + 20_000);
    } catch (error) {
      // 上传中断或 SSH 未能执行到脚本的 finally 时，只回收本次调用的资源。
      await ssh(encodedCommand(String.raw`
        Stop-ScheduledTask -TaskName '${name}' -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName '${name}' -Confirm:$false -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath '${remote}', 'D:/LinkQA/tmp/${name}.json', 'D:/LinkQA/tmp/${name}.json.tmp' -Force -ErrorAction SilentlyContinue
      `)).catch(() => {});
      throw error;
    }
  } finally {
    await rm(local, { force: true });
  }
}

export async function fillNativeFileDialogs({
  mode = "file",
  device = "local",
  user = "",
  files,
  path: folderPath,
  processName = DEFAULT_PROCESS_NAME,
  pid = 0,
  title = mode === "folder" ? "" : DEFAULT_DIALOG_TITLE,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  closeTimeoutMs = DEFAULT_CLOSE_TIMEOUT_MS,
  checkExists = true,
  runner,
  execute = exec,
} = {}) {
  if (!["file", "folder"].includes(mode)) throw new Error("INVALID_ARGUMENT: --mode 仅支持 file 或 folder");
  if (!["local", "test-pc"].includes(device)) throw new Error("INVALID_ARGUMENT: --device 仅支持 local 或 test-pc");
  const remote = device === "test-pc";
  const folder = mode === "folder";
  if (folderPath !== undefined) {
    if (!folder || files !== undefined) throw new Error("INVALID_ARGUMENT: --path 仅用于指定单个目录");
    files = [folderPath];
  }
  if (folder) files = validateFolder(files, remote);
  const fallback = folder
    ? { title: "", path: files[0], stillVisible: false }
    : { total: Array.isArray(files) ? files.length : 0, succeeded: 0, items: [] };
  if (!remote && process.platform !== "win32" && !runner && execute === exec) {
    return { ...fallback, ok: false, code: "UNSUPPORTED_PLATFORM", message: "仅支持 Windows 原生文件对话框接力" };
  }
  const payload = {
    mode,
    files: folder ? files : validateFilePaths(files, { checkExists: checkExists && !remote }),
    processName,
    pid: Number(pid) || 0,
    title: String(title ?? ""),
    timeoutMs: Math.max(500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS),
    closeTimeoutMs: Math.max(500, Number(closeTimeoutMs) || DEFAULT_CLOSE_TIMEOUT_MS),
    ...(remote && { user: user.trim(), validateRemote: folder || checkExists }),
  };
  if (runner) return runner(payload);

  try {
    const { stdout, stderr } = remote
      ? await runRemote(payload, execute)
      : await execute("powershell.exe", [...PS_FLAGS, ...encodedCommand(buildPowerShellScript())], {
          env: { ...process.env, WX_FILE_DIALOG_PAYLOAD: encodePayload(payload) },
          windowsHide: true,
        });
    if (!stdout.trim()) throw new Error(stderr?.trim() || "PowerShell 执行无回执");
    const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    return folder ? { ...fallback, ...result } : result;
  } catch (error) {
    return {
      ...fallback,
      ok: false,
      code: remote ? "REMOTE_ERROR" : "SCRIPT_ERROR",
      exitCode: error.code,
      message: error.stderr?.trim() || error.message,
    };
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

const USAGE = `用法：node file-dialog.mjs [--mode file] (--files <值> | --stdin) [选项]
      node file-dialog.mjs --mode folder (--path <目录> | --stdin) [选项]
选项：
  --device <设备>      local（默认）或 test-pc，路径属于目标设备
  --user <用户名>      测试机交互用户，默认取 query session 的 console 用户
  --files <值>         文件绝对路径数组（JSON）或用 | 分隔的路径列表
  --path <目录>        单个目录绝对路径
  --stdin              从标准输入读取 JSON 数组或每行一个路径，目录模式只接受一个路径
  --process <名称>     目标进程名（默认 worker3-app）
  --pid <数字>         直接指定目标 PID（优先于 --process）
  --title <标题>       文件默认精确匹配「选择图片或视频」，目录默认不限，指定时按子串匹配
  --timeout <毫秒>     单次等待对话框超时（默认 15000）
  --close-timeout <ms> 等待对话框关闭超时（默认 3000）
  --skip-exists-check  跳过文件存在性检查`;

export async function parseDialogArgs(args, readInput = readStdin) {
  const { values } = parseArgs({
    args,
    options: {
      mode: { type: "string", default: "file" },
      device: { type: "string", default: "local" },
      user: { type: "string" },
      path: { type: "string", multiple: true },
      files: { type: "string" },
      stdin: { type: "boolean" },
      process: { type: "string" },
      pid: { type: "string" },
      title: { type: "string" },
      timeout: { type: "string" },
      "close-timeout": { type: "string" },
      "skip-exists-check": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true };

  const folder = values.mode === "folder";
  if (folder && (values.files !== undefined || (values.path && values.stdin))) {
    throw new Error("INVALID_ARGUMENT: folder 模式请单独使用 --path 或 --stdin");
  }
  if (!folder && values.path) throw new Error("INVALID_ARGUMENT: --path 仅用于 --mode folder");

  let files = values.path;
  if (!files) {
    const raw = (values.stdin ? await readInput() : values.files ?? "").trim();
    if (!raw && values.mode === "file") return { missingInput: true };
    if (raw.startsWith("[")) {
      files = JSON.parse(raw);
    } else if (folder && raw.startsWith('"')) {
      files = [JSON.parse(raw)];
    } else {
      files = raw.split(values.stdin ? /\r?\n/ : "|").map((s) => s.trim()).filter(Boolean);
    }
  }
  return {
    mode: values.mode,
    device: values.device,
    user: values.user,
    files,
    processName: values.process,
    pid: values.pid,
    title: values.title,
    timeoutMs: values.timeout,
    closeTimeoutMs: values["close-timeout"],
    checkExists: !values["skip-exists-check"],
  };
}

async function main() {
  const options = await parseDialogArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (options.missingInput) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  const result = await fillNativeFileDialogs(options);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err) => {
    process.stdout.write(
      `${JSON.stringify({ ok: false, code: "INVALID_ARGUMENT", message: err instanceof Error ? err.message : String(err) })}\n`,
    );
    process.exitCode = 2;
  });
}
