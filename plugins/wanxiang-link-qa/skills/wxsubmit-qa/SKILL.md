---
name: wxsubmit-qa
description: "万象 Link「微信聊天记录生成钉钉工单」专用回归。信息提取模式的合成销售、客户和会话。仅在明确测试该业务时使用。"
---

# 微信聊天记录生成钉钉工单回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wxsubmit/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wxsubmit，工单场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。微信素材 wx-order，查询分支只作离线推演。

- 准备信息提取模式的合成销售、客户和会话。相关资源为同机微信与数据访问权限。资源可用性由 MCP 和客户端判断。
- 区分模板不可用、主管查询异常和正常空字段，核对字段及文件，草稿阶段不得创建实际工单。可对照 results.mode，留意字段错配、非提交模式创建工单。还需核对独立导出文件。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
