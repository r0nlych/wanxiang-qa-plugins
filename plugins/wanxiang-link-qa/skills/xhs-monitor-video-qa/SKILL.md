---
name: xhs-monitor-video-qa
description: "万象 Link「小红书新评速递」专用回归。笔记链接、历史和新增评论。仅在明确测试该业务时使用。"
---

# 小红书新评速递回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/xhs/xhs-monitor-video/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.worker3.xhs-monitor-video，监控场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。按当前表单与指南选择素材，账号和现场数据只在目标环境核实。

- 准备笔记链接、历史和新增评论。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 核对历史时间边界、评论增量与轮次，通知单独取证。可对照 custom.round，留意历史评论误收、重复提醒。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
