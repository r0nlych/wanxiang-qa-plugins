---
name: dy-author-qa
description: "万象 Link「抖音作者作品意向匹配」专用回归。有置顶与无置顶作者，比较月份、置顶开关、手动及导入来源。仅在明确测试该业务时使用。"
---

# 抖音作者作品意向匹配回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/dy/dy-author/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.dy-author，采集场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。使用私有作者池与 common/filters.adoc。离线格式参考 douyin/examples.adoc 的 authors。

- 准备有置顶与无置顶作者，比较月份、置顶开关、手动及导入来源。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 采集作品应来自指定作者，意向评论须能关联作品。可对照 comments.video_url，留意作者不符、孤立评论。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
