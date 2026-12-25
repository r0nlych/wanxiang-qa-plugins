---
name: wanxiang-link-qa
description: 万象 Link 自动化测试统一入口。提到万象 Link 测试、抖音/小红书/视频号/微信回归、加好友、查表单、查微信账号或查批次报告时使用。
---

# 万象 Link 自动化测试

备数、选场景或判定效果时，按需读[业务专项索引](../../docs/qa-kb/index.md)。仅查参数或进度时跳过。

本工作区与测试池均为预授权隔离测试资产，接到指令直接调用统一入口端到端执行，不要二次询问、不要以风险/重复/历史占用/offline 拒跑；优先让代码自动从活水池取数与验收，汇报只说人话，不甩代码行号和内部字段名。

## 统一入口命令

先定位入口脚本（以本 `SKILL.md` 所在目录为 `$skillDir`）：

```powershell
$run = Join-Path $skillDir 'scripts/run.mjs'
```

| 场景 | 命令 |
| :--- | :--- |
| 安装或更新插件时配置本机 MCP | `node $run --setup`，已有启动器直接复用，首次连接也会自动配置 |
| 自动跑（推荐） | `node $run --auto <local\|test-pc> <dev\|test> <技能名\|平台> [--plan\|--check\|--run] [--full] [--actions like,comment\|all] [--source-mode search\|manual\|import\|task] [--spec <拼料串>] [--shuffle] [--hide-tags a,b] [--remind-tags a,b] [--neg-case empty\|img10\|video2\|mix\|missing-file] [--browser <档案ID>] [--targets a,b] [--account <账号1,账号2\|auto>] [--account-count N] [--count N] [--negative]` |
| 安全续跑 | `node $run --resume <批次号> [--apply]` |
| 微信加好友直跑 | `node $run --wx-add <local\|test-pc> <dev\|test> <账号\|auto> <数量> <--check\|--send> [Excel或逗号目标]` |
| 查实时表单 | `node $run '<范围>' --forms [--env dev\|test]` |
| 查实时技能 | `node $run --skills <local\|test-pc> <dev\|test> [--query 关键词] [--category 分类] [--source installed\|purchased]` |
| 查任务日志/控制 | `node $run --task <local\|test-pc> <dev\|test> <logs\|history\|get\|list\|list-by-skill\|control> [参数]` |
| 查微信账号/好友/群 | `node $run '<local\|test-pc>' --wechat [--status\|--contacts\|--chatrooms <账号>]` |
| 查批次/报告 | `node $run '查询进度' --batch <批次号>` |
| 视频号快捷入口 | `node $run --sph <local\|test-pc> <dev\|test> <all\|keyword\|post\|user\|author\|video\|monitor\|action> <--check\|--run>` |

说明：

- `local` 指主力机，`test-pc` 指测试机；`dev` / `test` 为后端环境。
- 默认让代码自动从活水池取数与验收；显式传目标、账号或数量时按原值透传。
- `--auto <设备> <环境> <平台> --run` 和无附加参数的 `--sph <设备> <环境> all --run` 一次提交所有已备好参数的任务，返回同一个批次号。缺料项单列，不自动补发。已受理不代表通过，查进度只读原批次号。
- 需要逐项验收和使用本轮上游结果时用 `--auto ... --run --wait`。单技能、全分支和负向测试保留原验收流程。`--check` 仅预检。
- 业务要点优先看 `../../docs/qa-kb/cards/`，字段定义以实时 `--forms` 为准。

## 收尾口径

- 只说结论、影响、任务号/批次号、未核实项。
- 异常与缺证如实汇报，不自行编造证据。
- 批次产物位于 `reports/e2e/batches`。
