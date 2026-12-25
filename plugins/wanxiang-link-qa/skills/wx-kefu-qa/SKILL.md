---
name: wx-kefu-qa
description: "万象 Link「AI客服助手」专用回归。测试会话和固定问答规则。仅在明确测试该业务时使用。"
---

# AI客服助手回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-kefu/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wx-kefu，消息场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。微信素材 wx-dialog，按普通来信、问候事件和指定候选分别选材。

- 准备测试会话和固定问答规则。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 普通自动回复、问候和指定 reply 分开核对。两开关均关且无 reply 时要求零外发，按动作归因；多条问候分开核对回复记录数、展开条数和接收顺序。可对照 session.message_ref，留意跨会话回复、关闭后仍发送。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
