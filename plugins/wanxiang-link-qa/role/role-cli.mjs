// 独立零依赖 Role CLI，由目标设备上的脚本直连已登录客户端的命名管道 / Unix socket。
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE = `用法  node worker3-tests/role/role-cli.mjs <命令> [--device local|test-pc] [--mode app] [--root 目录] [--json]
  doctor | list | info [--role 专家] | create [--role 专家]
  run [--role 专家] [--session 会话] --message 文本 [--no-wait]
  answer --session 会话 --question 问题 --revision 版本 --text 文本 [--no-wait]
  status | history | trace | artifacts | run-result  --session 会话 [--turn 回合]
  stop --session 会话 --turn 回合
默认在 local 执行。--device test-pc 通过 SSH 自动同步并执行测试机上的脚本。
run 和 answer 可改用 --stdin，--timeout 接受毫秒整数或如 30s（上限 600s）。
--no-wait 只等受理。本脚本仅支持 app 模式直连已登录万象Link 客户端（不依赖 worker3-app 或 pnpm）。
离线 fixture / host 自检请在 worker3-app 内使用 pnpm --silent role。`;

const ALLOWED = {
  doctor: "",
  list: "",
  info: "role",
  create: "role",
  run: "role session message stdin no-wait",
  answer: "session question revision text stdin no-wait",
  status: "session turn",
  history: "session",
  stop: "session turn",
  trace: "session turn",
  artifacts: "session turn",
  "run-result": "session turn",
};

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const unavailable = (code) => ({ mode: "app", status: "unavailable", code });

function positive(value) {
  if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error("INVALID_ARGUMENT");
  return Number(value);
}

function exitCode(result, allowPending = false) {
  const { status, code } = result;
  if (code === "ROLE_BUSY") return 6;
  if (code === "INVALID_ARGUMENT") return 2;
  if (status === "waiting") return 3;
  if (status === "approval_required") return 4;
  if (status === "unavailable") return 5;
  if (status === "unknown") return 7;
  if (["accepted", "running", "queued"].includes(status)) return allowPending ? 0 : 7;
  return ["ok", "created", "empty", "completed", "resolved", "stopped"].includes(status) ? 0 : 1;
}

function validateGrant(data) {
  if (
    !isObj(data) ||
    data.version !== 1 ||
    typeof data.grant !== "string" ||
    !UUID_RE.test(data.grant) ||
    typeof data.secret !== "string" ||
    !UUID_RE.test(data.secret)
  ) {
    throw Error("UNSAFE_ENDPOINT");
  }
  return data;
}

function validateResponse(data) {
  if (!isObj(data) || data.mode !== "app" || typeof data.status !== "string" || !data.status) {
    throw Error("INVALID_RECEIPT");
  }
  if (data.code !== undefined && typeof data.code !== "string") throw Error("INVALID_RECEIPT");
  if (data.sessionId !== undefined && typeof data.sessionId !== "string") throw Error("INVALID_RECEIPT");
  if (data.turnId !== undefined && typeof data.turnId !== "string") throw Error("INVALID_RECEIPT");
  if (data.reply !== undefined && typeof data.reply !== "string") throw Error("INVALID_RECEIPT");
  if (data.question !== undefined) {
    const q = data.question;
    if (
      !isObj(q) ||
      typeof q.questionId !== "string" ||
      !Number.isSafeInteger(q.revision) ||
      q.revision <= 0 ||
      typeof q.text !== "string"
    ) {
      throw Error("INVALID_RECEIPT");
    }
  }
  return data;
}

async function resolveEndpoint(root) {
  const path = join(root, "active.json");
  const dir = await lstat(root);
  const file = await lstat(path);
  if (
    !dir.isDirectory() ||
    !file.isFile() ||
    file.size > 4096 ||
    (process.getuid &&
      (dir.uid !== process.getuid() || file.uid !== dir.uid || (dir.mode & 0o077) !== 0))
  ) {
    throw Error("UNSAFE_ENDPOINT");
  }
  const data = validateGrant(JSON.parse(await readFile(path, "utf8")));
  const socket =
    process.platform === "win32"
      ? "\\\\.\\pipe\\worker3-role-" + data.grant
      : join(root, data.grant + ".sock");
  if (process.getuid) {
    const info = await lstat(socket);
    if (!info.isSocket() || info.uid !== dir.uid) throw Error("UNSAFE_ENDPOINT");
  }
  return { ...data, socket };
}

function exchange(address, command, timeoutMs) {
  return new Promise((resolve) => {
    const socket = createConnection(address.socket);
    const wire =
      JSON.stringify({
        version: 1,
        secret: address.secret,
        command: { ...command, requestId: randomUUID() },
      }) + "\n";
    let sent = false;
    let settled = false;
    let size = 0;
    const chunks = [];
    const timer = setTimeout(() => fail("TIMEOUT"), timeoutMs);
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    }
    function fail(code) {
      finish(
        sent
          ? {
              mode: "app",
              status: "unknown",
              code,
              ...(command.sessionId ? { sessionId: command.sessionId } : {}),
              ...(command.turnId ? { turnId: command.turnId } : {}),
            }
          : unavailable("APP_NOT_CONNECTED"),
      );
    }
    socket.once("connect", () => {
      sent = true;
      socket.write(wire);
    });
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) return fail("RESPONSE_LIMIT");
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      try {
        const result = validateResponse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        const requireIds = !["unknown", "error", "unavailable"].includes(result.status);
        if (
          (command.sessionId &&
            (requireIds || result.sessionId) &&
            command.sessionId !== result.sessionId) ||
          (command.turnId && (requireIds || result.turnId) && command.turnId !== result.turnId)
        ) {
          return fail("INVALID_RECEIPT");
        }
        finish(result);
      } catch {
        fail("INVALID_RECEIPT");
      }
    });
    socket.once("error", () => fail("APP_DISCONNECTED"));
    socket.once("close", () => fail("APP_DISCONNECTED"));
  });
}

export function createAppDriver(root = join(homedir(), ".worker3-role")) {
  let bound;
  let closed = false;
  return {
    async request(input) {
      if (closed) return unavailable("DRIVER_CLOSED");
      const address = await resolveEndpoint(root).catch(() => null);
      if (!address) return unavailable("APP_NOT_PAIRED");
      bound ??= address.grant;
      if (address.grant !== bound) return unavailable("PAIRING_CHANGED");
      const deadline = Date.now() + (input.timeoutMs ?? 120_000);
      const send = (command) =>
        exchange(address, command, Math.max(1, Math.min(20_000, deadline - Date.now())));
      let sessionId = input.sessionId;
      if (input.action === "send" && !sessionId) {
        const created = await send({ action: "create", ...(input.role ? { role: input.role } : {}) });
        if (created.status !== "created") return created;
        if (!created.sessionId?.startsWith("chat-"))
          return { mode: "app", status: "unknown", code: "INVALID_RECEIPT" };
        sessionId = created.sessionId;
        if (closed || Date.now() >= deadline)
          return { mode: "app", status: "unknown", code: "TIMEOUT", sessionId };
      }
      const ack = await send({ ...input, ...(sessionId ? { sessionId } : {}) });
      if (ack.status !== "accepted" || input.wait === false)
        return sessionId ? { ...ack, sessionId } : ack;
      const turnId = ack.turnId;
      if (!turnId || !sessionId || ack.sessionId !== sessionId)
        return { mode: "app", status: "unknown", code: "INVALID_RECEIPT", ...(sessionId ? { sessionId } : {}) };
      while (!closed && Date.now() < deadline) {
        const state = await send({ action: "status", sessionId, turnId });
        if (!["running", "queued", "accepted"].includes(state.status))
          return { ...state, sessionId, turnId };
        await delay(Math.min(350, Math.max(1, deadline - Date.now())));
      }
      return {
        mode: "app",
        status: "unknown",
        code: closed ? "DRIVER_CLOSED" : "TIMEOUT",
        sessionId,
        turnId,
      };
    },
    async close() {
      closed = true;
    },
  };
}

function report(result, json = false, allowPending = false) {
  process.exitCode = exitCode(result, allowPending);
  if (json) return console.log(JSON.stringify(result));
  const { mode, status, code, sessionId, turnId, reply, question, ...details } = result;
  console.log([mode, status, code, sessionId, turnId].filter(Boolean).join("  "));
  if (reply) console.log(reply);
  if (question)
    console.log(question.text, "--question", question.questionId, "--revision", question.revision);
  if (code === "APP_NOT_PAIRED") console.log("请启动万象Link 并登录账号。");
  if (code === "PAIRING_CHANGED") console.log("配对已变更，请重新连接。");
  if (code === "ROLE_BUSY") console.log("请先处理这个专家正在进行的回合或确认请求。");
  if (status === "approval_required") console.log("请在万象Link 主窗口或通过 Tauri MCP 处理确认。");
  if (status === "unknown") console.log("执行结果未知，请用 status 查回，避免重复发送。");
  if (sessionId && (status === "approval_required" || status === "unknown"))
    console.log("node worker3-tests/role/role-cli.mjs status --session", sessionId);
  if (Object.keys(details).length) console.log(JSON.stringify(details, null, 2));
}

const REMOTE_CLI = "D:/LinkQA/role/role-cli.mjs";

function remoteArgs(name, tokens) {
  const args = [name];
  for (const t of tokens) {
    if (t.kind !== "option" || t.name === "device") continue;
    if (t.name === "message" || t.name === "text") args.push("--stdin");
    else if (t.inlineValue) args.push(`${t.rawName}=${t.value}`);
    else if (t.value !== undefined) args.push(t.rawName, t.value);
    else args.push(t.rawName);
  }
  return args;
}

// PowerShell 5.1 的 ProcessStartInfo 只接受一条 Windows 命令行。引号前和末尾的反斜线需加倍。
function quoteWindowsArg(arg) {
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

function cleanOutput(value = "") {
  return value.replace(/^\uFEFF/, "").replace(/^#< CLIXML[ \t]*\r?\n?(?:<Objs\b[\s\S]*?<\/Objs>\r?\n?)?/gm, "");
}

function runTestPc(args, command, runner) {
  const localCli = fileURLToPath(import.meta.url);
  const hash = createHash("sha256").update(readFileSync(localCli)).digest("hex");
  // SSH stdin 分两段传送参数和正文。命令行只含固定脚本和哈希，不受正文长度和 cmd 转义影响。
  const base64 = (s) => Buffer.from(s, "utf8").toString("base64");
  const input = base64(args.map(quoteWindowsArg).join(" ")) + "\n" + base64(command.text ?? "");
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$OutputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$cli = '${REMOTE_CLI}'
$argv = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
$body = [Convert]::FromBase64String([Console]::In.ReadToEnd())
if (!(Test-Path -LiteralPath $cli -PathType Leaf) -or (Get-FileHash -LiteralPath $cli -Algorithm SHA256).Hash -ne '${hash}') {
  [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cli))
  [Console]::Out.WriteLine('ROLE_CLI_SYNC')
  exit 42
}
$info = [Diagnostics.ProcessStartInfo]::new('node', "$cli $argv")
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$child = [Diagnostics.Process]::Start($info)
$stream = $child.StandardInput.BaseStream
if ($body.Length) {
  $stream.Write($body, 0, $body.Length)
  # 补一组 CRLF 供远端 --stdin 剥除，保留正文自身的末尾换行。
  $stream.WriteByte(13)
  $stream.WriteByte(10)
}
$stream.Close()
$child.WaitForExit()
exit $child.ExitCode`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const options = { windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
  const invoke = () => runner(
    "ssh",
    ["-T", "-oBatchMode=yes", "-oConnectTimeout=10", "test-pc", "powershell", "-NoProfile", "-EncodedCommand", encoded],
    { ...options, input, timeout: (command.timeoutMs ?? 120_000) + 30_000 },
  );
  let result = invoke();
  // 只有明确在启动 Node 之前发现版本不符时才上传，断连或业务失败均不重放。
  if (!result.error && result.status === 42 && cleanOutput(result.stdout).trim() === "ROLE_CLI_SYNC") {
    result = runner("scp", ["-B", "-q", "-oConnectTimeout=10", localCli, `test-pc:${REMOTE_CLI}`], {
      ...options, timeout: 30_000,
    });
    if (!result.error && result.status === 0) result = invoke();
  }
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  const stdout = cleanOutput(result.stdout);
  const stderr = cleanOutput(result.stderr);
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}

export async function runCli(argv = process.argv.slice(2), { runner = spawnSync, readStdin = () => readFileSync(0, "utf8") } = {}) {
  if (!argv.length || ["--help", "-h", "help"].includes(argv[0])) return console.log(USAGE);
  const arg = { type: "string" };
  const flag = { type: "boolean" };
  const options = {
    device: arg,
    mode: arg,
    root: arg,
    role: arg,
    session: arg,
    turn: arg,
    question: arg,
    revision: arg,
    message: arg,
    text: arg,
    stdin: flag,
    json: flag,
    timeout: arg,
    "no-wait": flag,
  };
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  } catch {
    throw Error("INVALID_ARGUMENT");
  }
  const { values: v, positionals, tokens } = parsed;
  if (tokens.filter((t) => t.kind === "option").length !== Object.keys(v).length)
    throw Error("INVALID_ARGUMENT");
  if (positionals.length !== 1) throw Error("INVALID_ARGUMENT");
  const [name] = positionals;
  const device = v.device ?? "local";
  if (device !== "local" && device !== "test-pc") throw Error("INVALID_ARGUMENT");
  if (v.mode !== undefined && v.mode !== "app") throw Error("INVALID_ARGUMENT");
  if (!Object.hasOwn(ALLOWED, name)) throw Error("INVALID_ARGUMENT");
  const keys = ["device", "mode", "root", "json", "timeout", ...ALLOWED[name].split(" ").filter(Boolean)];
  if (Object.keys(v).some((k) => !keys.includes(k))) throw Error("INVALID_ARGUMENT");
  if (v.root === "" || v.role === "" || v.session === "") throw Error("INVALID_ARGUMENT");
  const timeoutMs =
    v.timeout === undefined
      ? undefined
      : v.timeout.endsWith("s")
        ? positive(v.timeout.slice(0, -1)) * 1000
        : positive(v.timeout);
  if (timeoutMs && timeoutMs > 600_000) throw Error("INVALID_ARGUMENT");

  const action = name === "run" ? "send" : name === "run-result" ? "run_result" : name;
  const command = {
    action,
    ...(v.role ? { role: v.role } : {}),
    ...(v.session ? { sessionId: v.session } : {}),
    ...(v.turn ? { turnId: v.turn } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
  if (ALLOWED[name].includes("session") && name !== "run" && !v.session)
    throw Error("INVALID_ARGUMENT");
  if (name === "stop" && !v.turn) throw Error("INVALID_ARGUMENT");
  if (name === "answer") {
    if (!v.question) throw Error("INVALID_ARGUMENT");
    command.questionId = v.question;
    command.revision = positive(v.revision);
  }
  if (name === "run" || name === "answer") {
    const value = v.message ?? v.text;
    if (Boolean(v.stdin) === (value !== undefined)) throw Error("INVALID_ARGUMENT");
    command.text = v.stdin ? readStdin().replace(/\r?\n$/, "") : value;
    if (!command.text?.trim()) throw Error("INVALID_ARGUMENT");
    if (v["no-wait"]) command.wait = false;
  }

  if (device === "test-pc") return runTestPc(remoteArgs(name, tokens), command, runner);

  const driver = createAppDriver(v.root ?? join(homedir(), ".worker3-role"));
  try {
    const res = await driver.request(command);
    report(res, Boolean(v.json), name === "status" || Boolean(v["no-wait"]));
    return res;
  } finally {
    await driver.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli().catch((err) => {
    const code = err instanceof Error && err.message === "INVALID_ARGUMENT" ? "INVALID_ARGUMENT" : "ERROR";
    report({ mode: "app", status: "error", code }, process.argv.includes("--json"));
  });
}
