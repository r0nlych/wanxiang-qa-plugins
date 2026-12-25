---
name: sph-video-qa
description: "万象 Link「视频号精准作品意向匹配」专用回归。视频号作品链接与触发词。仅在明确测试该业务时使用。"
---

# 视频号精准作品意向匹配回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/sph/sph-video/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.sph-video，采集场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。按当前表单与指南选择素材，账号和现场数据只在目标环境核实。

- 准备视频号作品链接与触发词。相关资源为视频号设备及会话。资源可用性由 MCP 和客户端判断。
- 检查指定作品范围和命中评论，逐项核对结果去重。可对照 custom.video_url，留意视频链接不符、误收评论。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
