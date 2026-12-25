---
name: wxcontacts-db-msg-qa
description: "万象 Link「存量客户激活」专用回归。目标名单与两种合成消息。仅在明确测试该业务时使用。"
---

# 存量客户激活回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wxcontacts-db-msg/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wechat-msg-sender，消息场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。微信素材 wx-people + wx-message，按实际传入的消息组推演。

- 准备目标名单与两种合成消息。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 逐人核对行消息、空行兜底和非空后追加；区分部分无消息跳过与待发送行全部无消息拒绝，接收端另验。可对照 message.sent_count，留意串发、重复发送。还需核对独立导出文件。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
