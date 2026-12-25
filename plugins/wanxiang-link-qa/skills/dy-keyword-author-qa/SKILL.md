---
name: dy-keyword-author-qa
description: "万象 Link「抖音行业词作者集」专用回归。同一作者跨多个行业词命中的对照，比较均分、排序、去重与配额结转。仅在明确测试该业务时使用。"
---

# 抖音行业词作者集回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/dy/dy-keyword-author/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.dy-keyword-author，采集场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。引用 common/keywords.adoc 和 common/filters.adoc 的 name。

- 准备同一作者跨多个行业词命中的对照，比较均分、排序、去重与配额结转。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 核对作品与作者关联，按作者去重后核对目标数量。可对照 authors.author_url，留意无对应作品、重复作者。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
