---
name: wx-batch-contact-tags-qa
description: "万象 Link「批量客资标签标记」专用回归。标签工作簿与好友原标签快照。仅在明确测试该业务时使用。"
---

# 批量客资标签标记回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-batch-contact-tags/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wx-batch-contact-tags，修改场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。微信素材 wx-people + wx-tags，含已有标签但只申请未知标签的对照。

- 准备标签工作簿与好友原标签快照。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 用独立前后快照区分已有、新增、部分成功和跳过；跳过行空数组不证明原标签丢失，未选好友应不变。可对照 tags.final_tags，留意原标签误删、非目标修改。还需核对独立导出文件。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
