---
name: xhs-keyword-qa
description: 万象 Link 小红书行业作品意向匹配回归。准备关键词、触发和屏蔽样本，按版本检查进度、作品、意向客户及可用汇总。排除作者作品采集及互动任务。
---

# 小红书行业作品意向匹配回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/xhs/xhs-keyword/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

Agent 负责选场景、分析证据、判断业务是否通过和生成最终报告。插件只提供预期与执行事实，预期报错不作强制匹配。

市场技能 com.worker3.xhs-keyword。先读 [公共执行规范](../../tests/e2e/_support/link-qa/execution.md)，只运行本技能 scripts/run.mjs 的一个模式。异常只记录并结束，不排查、不重发、不切机。

- data 返回 data.params 和 data.splitParams。统一屏蔽与分别屏蔽二选一。默认手冲咖啡、目标 1 人、去重开启。data.offlineOnly 内的合成昵称、评论及边界样本只供离线。命中「请问」只说明匹配规则生效，不证明购买意愿。
- offline 在维护仓使用当前客户端组参函数和技能仓快照，允许追加本地提交哈希。2.0.0/2.0.1 为三表，2.0.6 为两表。需要 Git、Python 3.10+、同级客户端仓 tsx 和技能仓已有依赖。独立安装只检查分发样本，不能替代源码核对。
- verify 只核对指定报告。参阅 [指定任务证据](references/evidence.md)。核对作品和客户，仅三表版核对汇总。目标人数与完成状态分别解释。
- selftest 使用合成数据，preflight 只验参数，live 正常下发，negative 可显式传异常参数，默认样本目标人数为 0。平台登录、档案可用性及受理按 MCP 回执记录，不自行调用客户端或改走浏览器采集。
