---
name: xhs-keyword-comment-qa
description: "万象 Link「小红书笔记评论助手」专用回归。行业词和一条合成评论。仅在明确测试该业务时使用。"
---

# 小红书笔记评论助手回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/xhs/xhs-keyword-comment/business.adoc)和[公共规则](../../docs/qa-kb/common/social.adoc)。仅查参数或进度时跳过。

市场技能 com.worker3.xhs-keyword-comment，互动场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。按当前表单与指南选择素材，账号和现场数据只在目标环境核实。

- 准备行业词和一条合成评论。相关资源为同机浏览器档案及平台登录状态。档案占用和历史授权只用于候选排序，未证实的登录状态如实标注。
- 只对符合筛选条件的笔记评论，核对评论内容与实际状态。可对照 video.status，留意未命中却发送、文案不符。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
