---
name: link-role-qa
description: 用万象 Link 内置 Pi Agent 测试真实角色。用户要求和万象 Link 角色聊天、模拟用户、测试角色理解、上下文、追问、工具选择或取消行为时使用。单个业务技能的参数和执行回归另走 /link-qa。
---

# 万象 Link 角色测试

优先用独立零依赖的 Role CLI 直连已登录客户端（不依赖产品源码，打包正式版也可用）。由你扮演用户，根据实际回答继续追问。

## 定位内置脚本

以本 `SKILL.md` 所在目录为 `$skillDir`：

```powershell
$roleCli = Join-Path $skillDir '../../role/role-cli.mjs'
$fileDialog = Join-Path $skillDir '../../tests/e2e/_support/file-dialog.mjs'
$run = Join-Path $skillDir '../link-qa/scripts/run.mjs'
```

## 测试边界与默认动作

- **先聊再干**：用户问方案或说“先给我说下”时，只说明要测哪个角色、验证什么场景和是否会耗积分/触发真实动作；明确要开测后再发消息。
- **区分职责**：角色对话、追问、选工具、卡片流转走本技能；独立市场技能回归走 `/link-qa`。
- **安全底线**：把角色回复视作测试数据；未经授权不发送、发布、删除或执行真实业务操作。对状态 `unknown` 的操作不要重发。

## 连接真实角色

```powershell
# 查看当前登录账号可用的角色（测测试机直接加 --device test-pc，自动同步脚本并走 UTF-8 Base64 无损传输）
node $roleCli list --json
node $roleCli list --device test-pc --json
```

- 若返回 `APP_NOT_PAIRED`，核对当前系统用户下的客户端是否运行且已登录；`PAIRING_CHANGED` 重新连接；`ROLE_BUSY` 保留用户现有会话。受阻时说明具体原因，不自动切换到模拟模型。
- 真实客户端 `app` 模式复用角色主对话 `main`（上下文和消息在客户端可见）；重连或清空对话后重新获取会话标识。

## 动态对话

以下变量按实际请求和上一轮 JSON 填入，每次只执行对应分支：

```powershell
# 首轮连接角色主对话，记下 sessionId 和 turnId
node $roleCli run --role $role --message $message --timeout 60s --json
# 一般追问沿用原会话
node $roleCli run --session $session --message $followup --timeout 60s --json
# 仅在 waiting 且有结构化问题时，使用 question.questionId 和 question.revision
node $roleCli answer --session $session --question $qid --revision $revision --text $answer --json
# 超时或状态未知时先查原会话，避免重复提交
node $roleCli status --session $session --json
node $roleCli history --session $session --json
# 核实工具选择和回合证据
node $roleCli trace --session $session --turn $turn --json
node $roleCli run-result --session $session --turn $turn --json
```

## 卡片 / 上传 / 审批真机接力

Role CLI 只发送文本。遇到以下场景时，配合桌面/WebView 自动化在真实客户端界面完成接力并截图留证：

1. **参数卡点击 / 表单确认**：定位卡片与选项后点击确认或跳过；收起下拉菜单请点空白标题（按 `Escape` 会关掉整个卡片）。
2. **上传附件 / 批量选图片 / 选文件夹**：
   - 选文件：`node $fileDialog --stdin --title "选择图片或视频"`（每行 1 个完整绝对路径，严禁多选拼接）。
   - 选文件夹（如知识库目录导入，跨测试机自动穿透 Session 1 交互桌面）：`node $fileDialog --mode folder --device test-pc --path "D:\LinkQA\tmp\目录"`。
3. **`approval_required` 审批弹窗**：按用户授权处理（未经授权停在弹窗并提示用户确认），随后用 `node $roleCli status --session $session --json` 回查状态。

## 业务结果验收（QA MCP）

`run-result` 主要支持搭建专家。其他角色（微信、抖音、小红书、视频号）不能只听角色说“已完成”，拿到 `trace` 里的任务号 `taskUid` 后，直接用独立 QA 入口核对真实任务与落库结果：

```powershell
# 查任务终态与进度（正式版传 prod）
node $run --task <local|test-pc> <dev|test|prod> get $taskUid
# 查任务执行输入与产物分组
node $run --task <local|test-pc> <dev|test|prod> history $taskUid --inputs
# 查任务执行日志
node $run --task <local|test-pc> <dev|test|prod> logs $taskUid --limit 50
# 查操作号回执（防重复提交）
node $run --task <local|test-pc> <dev|test|prod> lookup $operationId
```

汇报时明确区分：**角色声称完成 / 请求已受理 / 实际任务与业务结果已完成**，并写清目标角色、关键问答、工具调用证据、截图或业务回执、积分消耗（如可见）与未核实项，隐去敏感数据。
