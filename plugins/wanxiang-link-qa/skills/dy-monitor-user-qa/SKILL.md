---
name: dy-monitor-user-qa
description: "万象 Link「抖音作者新评速递」专用回归。受控作者、历史与新作，比较首次追溯和多轮增量，通知需单独授权。仅在明确测试该业务时使用。"
---

# 抖音作者新评速递回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/dy/dy-monitor-user/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.dy-monitor-user，监控场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。从私有作者池逐个选取，引用 common/filters.adoc。现场指定轮数，避免误启无限监控。

- 准备受控作者、历史与新作，比较首次追溯和多轮增量，通知需单独授权。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 区分历史作品和新作，跨轮不重复通知旧评论。可对照 monitor_comments.round，留意首轮范围错误、重复评论。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
