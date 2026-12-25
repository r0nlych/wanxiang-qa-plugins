---
name: dy-keyword-user-qa
description: "万象 Link「抖音行业词用户集」专用回归。不同粉丝量级及认证类型的用户，组合多词、均分与昵称屏蔽。仅在明确测试该业务时使用。"
---

# 抖音行业词用户集回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/dy/dy-keyword-user/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.dy-keyword-user，采集场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。引用 common/keywords.adoc 和 common/filters.adoc 的 name。区间边界取当前表单。

- 准备不同粉丝量级及认证类型的用户，组合多词、均分与昵称屏蔽。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 核对关键词、目标数与用户去重，指定筛选区间时区分空资料和零粉丝。可对照 users.uid，留意粉丝越界、用户类型不符。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
