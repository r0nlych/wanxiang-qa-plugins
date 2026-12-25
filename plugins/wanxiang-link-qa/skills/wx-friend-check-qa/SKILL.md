---
name: wx-friend-check-qa
description: "万象 Link「导出异常好友」专用回归。已删除、拉黑和正常好友样本表。仅在明确测试该业务时使用。"
---

# 导出异常好友回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-friend-check/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wechat-friend-check，核查场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。只导出时使用素材库 wechat/export，参看 cases.json 与素材指南中的 check-export。

- 准备已删除、拉黑和正常好友样本表。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 仅导出明确指定 action=export。分开核对历史状态和实际文件，按列比对同一人的备注。可对照 friend.friend_status，留意同名误合并、表头不兼容、未授权修改。还需核对独立导出文件。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
