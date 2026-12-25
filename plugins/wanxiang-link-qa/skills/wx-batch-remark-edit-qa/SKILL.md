---
name: wx-batch-remark-edit-qa
description: "万象 Link「批量客资备注修改」专用回归。备注工作簿、原备注与新增前缀。仅在明确测试该业务时使用。"
---

# 批量客资备注修改回归

备数、选场景或判定效果时，按需读[本技能业务档案](../../docs/qa-kb/wechat/wx-batch-remark-edit/business.adoc)和[公共规则](../../docs/qa-kb/wechat/common.adoc)。仅查参数或进度时跳过。

市场技能 com.wanfan.wx-batch-remark-edit，修改场景。版本和可用输入以目标 MCP 为准。Agent 选择数据并判断业务结果，插件导出执行事实。

先读[公共执行规范](../../tests/e2e/_support/link-qa/execution.md)和[素材指南](../../tests/e2e/_support/link-qa/materials.md)。从外部资产 index.adoc 选取适用分组。普通名单用 wx-remark。只导出时明确设置 action=export，使用素材库 wechat/export 中的对照。

- 准备备注工作簿、原备注与新增前缀。相关资源为微信账号、快捷键和目标桌面。资源可用性由 MCP 和客户端判断。
- 覆盖、前缀、后缀和明确 clear 分开核对，区分单行缺内容失败和整批缺内容拒绝，未选好友保持不变。可对照 remark_details.remark，留意错误覆盖、前后缀重复。还需核对独立导出文件。
- 多组测试用统一入口的 --requests。单组用本目录 scripts/run.mjs，按意图选择 live、preflight、negative、data、offline、selftest 或 verify。
- 按 [备数与报告字段](../../tests/e2e/market-v2/evidence.md) 核对本轮证据。异常参数用 negative 提交明确指定的异常样本，不套用正常任务或离线占位数据。登录、权限和业务校验以 MCP 回执为准。
