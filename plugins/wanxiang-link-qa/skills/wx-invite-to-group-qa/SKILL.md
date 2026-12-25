---
name: wx-invite-to-group-qa
description: "万象 Link「客群批量拉新助手」专用回归。目标群与邀请名单、批次边界。仅在明确测试该业务时使用。"
---

# 客群批量拉新助手回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-invite-to-group/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wx-invite-to-group，邀请场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。微信素材 wx-people + wx-invite，分别对照换账号、换群与同任务续跑。

- 准备目标群与邀请名单、批次边界。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 提交前按操作账号、群、目标好友三项查重；同任务续跑另核历史和待处理项，分开判断选人、提交及入群。可对照 invitation.batch_index，留意重复邀请、超批次上限。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
