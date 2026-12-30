---
name: wanxiang-link-qa
description: 万象 Link 自动化测试统一入口。提到万象 Link 测试、抖音/小红书/视频号/微信回归、加好友、查表单、查微信账号或查批次报告时使用。
---

# 万象 Link 自动化测试

备数、选场景或判定效果时，按需读[业务专项索引](../../docs/qa-kb/index.md)。仅查参数或进度时跳过。

本工作区与测试池均为预授权隔离测试资产，明确要执行独立业务技能测试时直接调用统一入口端到端执行，不重复确认、不要以风险/重复/历史占用/offline 拒跑；优先让代码自动从活水池取数与验收，汇报只说人话，不甩代码行号和内部字段名。

## 数据来源（先看这个）

- **实时数据**（浏览器档案、微信账号/好友/群、技能表单、上游任务结果）：一律调 MCP 现场读，不读静态账号表。
- **共享公共素材**（图/视频/文案/模板/负向样本）：先跑 `node $run --assets`，用它返回的 `dir`（查找顺序：`WANXIANG_QA_ASSETS` → `config/local/qa-assets.local.json` → `~/.wanxiang-link-qa/data/private/wanxiang-qa-assets`）。
- **个人私有数据**（自己的微信目标、批次产物、活水池）：放 `--assets` 返回的 `workspace/data/private/link-qa/`，升级插件不覆盖。
- **缺料处理**：找不到就如实报缺哪一项并提示配置 `WANXIANG_QA_ASSETS`，禁止瞎猜或拿别人账号顶替。

## 统一入口命令

先定位入口脚本（以本 `SKILL.md` 所在目录为 `$skillDir`）：

```powershell
$run = Join-Path $skillDir 'scripts/run.mjs'
```

| 场景 | 命令 |
| :--- | :--- |
| 安装或更新插件时配置本机 MCP | `node $run --setup`，已有启动器直接复用，首次连接也会自动配置 |
| 查数据目录与共享素材目录 | `node $run --assets`，返回 `workspace` 与素材 `dir`（首次会浅克隆私有资产仓） |
| 自动跑（推荐） | `node $run --auto <local\|test-pc> <dev\|test> <技能名\|平台\|逗号列表> [--plan\|--check\|--run] [--wait\|--no-wait] [--exclude a,b] [--full] [--actions like,comment\|all] [--source-mode search\|manual\|import\|task] [--target-file <路径>] [--spec <拼料串>] [--shuffle] [--hide-tags a,b] [--remind-tags a,b] [--neg-case empty\|img10\|video2\|mix\|missing-file] [--browser <档案ID>] [--targets a,b] [--account <账号1,账号2\|auto>] [--account-count N] [--count N] [--negative]` |
| 查浏览器档案 | `node $run --browsers <local\|test-pc> <dev\|test>` |
| 安全续跑 | `node $run --resume <批次号> [--apply]` |
| 微信加好友直跑 | `node $run --wx-add <local\|test-pc> <dev\|test> <账号\|auto> <数量> <--check\|--send> [Excel或逗号目标]` |
| 微信主链路串行编排 | `node $run --wx-chain <local\|test-pc> <dev\|test> <customer\|activate\|service\|moments\|multi\|all> <--check\|--run> [--wait] [--account <账号\|auto>] [--targets a,b] [--count 1..10] [--group 群名] [--tag 标签名] [--add-count 1..10] [--skip add,remark,tag,invite] [--no-restore]`；查结果：`--wx-chain <local\|test-pc> <dev\|test> --verify <报告路径>` |
| 查实时表单 | `node $run '<范围>' --forms [--env dev\|test]` |
| 查实时技能 | `node $run --skills <local\|test-pc> <dev\|test> [--query 关键词] [--category 分类] [--source installed\|purchased]` |
| 查任务/明细/重跑/来源/控制 | `node $run --task <local\|test-pc> <dev\|test> <logs\|history\|get\|result\|list\|list-by-skill\|control\|lookup\|retry-info\|retry\|sources\|targets> [参数]` |
| 创建定时任务 | `node $run --schedule <local\|test-pc> <dev\|test> <skillId> (--at <unixMs> \| --interval <sec>) [--name <名>] [--version <版>] [--browser <ID>] [--params <JSON> \| --requests <文件>]` |
| 查微信账号/好友/群 | `node $run '<local\|test-pc>' --wechat [--status\|--contacts\|--chatrooms <账号>]` |
| 查批次/报告 | `node $run '查询进度' --batch <批次号>` |
| 取原批次明细并核对 | `node $run '查询结果' --batch <批次号>`，小红书首轮完成后查看各任务的 `socialReview`，进度查询只查状态 |
| 视频号快捷入口 | `node $run --sph <local\|test-pc> <dev\|test> <all\|keyword\|post\|user\|author\|video\|monitor\|action> <--check\|--run>` |

说明：

- `local` 指主力机，`test-pc` 指测试机；`dev` / `test` 为后端环境。
- 默认让代码自动从活水池取数与验收；显式传目标、账号或数量时按原值透传。
- `--auto` 支持逗号分隔多平台（如 `小红书,抖音` 串行各自生成批次）和多技能（如 `dy-author,dy-monitor`），也支持 `--exclude a,b` 排除技能。
- 日常测试直接下发，单技能加 `--no-wait`。按当次范围选择技能，例如 `--auto test-pc test xhs-keyword-author,xhs-keyword,xhs-video,xhs-author,xhs-monitor-user --run`。用户另查结果时按原批次取证，缺少回执先核对任务号和实际客户端环境，不重复提交。
- `--auto <设备> <环境> <平台> --run` 和无附加参数的 `--sph <设备> <环境> all --run` 一次提交所有已备好参数的任务，返回同一个批次号；单技能或指定列表也可加 `--no-wait` 仅提交不等待。缺料项单列，不自动补发。已受理不代表通过，查进度只读原批次号。
- 平台互动默认值：抖音互动默认四项动作（点赞、关注、评论、私信）全开；视频号互动默认仅点赞；监控类技能起跑后即返回。
- 禁用技能：当前已按要求全部开放（`DISABLED_SKILLS` 为空）；详细微信 5 条主链路见 `docs/qa-kb/cards/wechat.md`。
- 需要逐项验收和使用本轮上游结果时用 `--auto ... --run --wait`。单技能（不加 `--no-wait`）、全分支和负向测试保留原验收流程。`--check` 仅预检并显示实际解析的浏览器档案。
- 受控 QA MCP 已独立位于 `worker3-tests/mcp/`，不再依赖 `worker3-app` 构建或发版。
- 业务要点优先看 `../../docs/qa-kb/cards/`，字段定义以实时 `--forms` 为准。

## 收尾口径

- 只说结论、影响、任务号/批次号、未核实项。
- 异常与缺证如实汇报，不自行编造证据。
- 批次产物位于 `reports/e2e/batches`。
